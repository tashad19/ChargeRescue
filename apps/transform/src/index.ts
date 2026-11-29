import { createServer } from "node:http";
import { Kafka, logLevel, type Message } from "kafkajs";
import { createEngine, type OutputEvent } from "../../../packages/engine/src/index.ts";
import { envFirst, envNumber, kafkaConfigFromEnv, topicsFromEnv } from "../../../packages/kafka/src/index.ts";

const env = process.env;
const topics = topicsFromEnv(env);
const inputTopics = (envFirst(env, "INPUT_TOPICS") ?? `${topics.telemetry},${topics.charger}`)
  .split(",")
  .map((t) => t.trim())
  .filter(Boolean);
const groupId = envFirst(env, "CONSUMER_GROUP") ?? `${topics.prefix}.chargerescue-engine`;

const engine = createEngine({
  reservePct: envNumber(env, "RESERVE_PCT", 10),
  telemetryStaleMs: envNumber(env, "TELEMETRY_STALE_MS", 15_000),
  chargerStaleMs: envNumber(env, "CHARGER_STALE_MS", 20_000),
});

const kafka = new Kafka({ ...kafkaConfigFromEnv(env, "chargerescue-engine"), logLevel: logLevel.WARN });
const producer = kafka.producer({ allowAutoTopicCreation: false });
const consumer = kafka.consumer({ groupId, sessionTimeout: 30_000 });

const stats = { consumed: 0, decisions: 0, incidents: 0, rejected: 0, startedAt: Date.now(), lastMessageAt: 0 };

async function publish(outputs: OutputEvent[]) {
  if (outputs.length === 0) return;
  const processedAt = Date.now();
  const decisions: Message[] = [];
  const dlq: Message[] = [];
  for (const out of outputs) {
    const value = JSON.stringify({ ...out, processedAt });
    if (out.kind === "rejected") {
      stats.rejected++;
      dlq.push({ value, headers: { kind: out.kind } });
    } else {
      if (out.kind === "incident") stats.incidents++;
      stats.decisions++;
      decisions.push({ key: out.vehicleId, value, headers: { kind: out.kind } });
    }
  }
  const topicMessages = [
    ...(decisions.length ? [{ topic: topics.decisions, messages: decisions }] : []),
    ...(dlq.length ? [{ topic: topics.dlq, messages: dlq }] : []),
  ];
  await producer.sendBatch({ topicMessages, acks: -1 });
}

function parse(raw: Buffer | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    return { invalidJson: raw.toString("utf8").slice(0, 500) };
  }
}

async function main() {
  await producer.connect();
  await consumer.connect();
  await consumer.subscribe({ topics: inputTopics, fromBeginning: false });
  console.log(`[engine] consuming ${inputTopics.join(", ")} as ${groupId}`);
  console.log(`[engine] producing ${topics.decisions} (dlq: ${topics.dlq})`);

  await consumer.run({
    eachMessage: async ({ message }) => {
      stats.consumed++;
      stats.lastMessageAt = Date.now();
      await publish(engine.process(parse(message.value)));
    },
  });

  // Staleness is a function of wall-clock time, so it must be checked even when no events arrive.
  setInterval(() => {
    publish(engine.tick(Date.now())).catch((err) => console.error("[engine] tick publish failed", err));
  }, 2_000);
}

const port = Number(env.PORT ?? 8080);
createServer((req, res) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ ok: true, ...stats, vehicles: engine.snapshot().map((s) => [s.vehicleId, s.status]) }));
}).listen(port, () => console.log(`[engine] health on :${port}`));

async function shutdown(signal: string) {
  console.log(`[engine] ${signal}, shutting down`);
  await Promise.allSettled([consumer.disconnect(), producer.disconnect()]);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

main().catch((err) => {
  console.error("[engine] fatal", err);
  // Exit non-zero so the platform restarts the container.
  process.exit(1);
});
