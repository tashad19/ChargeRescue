import { createServer } from "node:http";
import { Kafka, logLevel } from "kafkajs";
import { envFirst, kafkaConfigFromEnv, topicsFromEnv } from "../../../packages/kafka/src/index.ts";

/**
 * Routing stage: copies incident events from the decisions topic to a dedicated incidents topic.
 * The decisions topic is left untouched, so the dashboard still sees every decision.
 */
const env = process.env;
const topics = topicsFromEnv(env);
const sourceTopic = topics.decisions;
const incidentsTopic = envFirst(env, "INCIDENTS_TOPIC") ?? `${topics.prefix}_fleet_incidents`;
const groupId = envFirst(env, "ROUTER_CONSUMER_GROUP") ?? `${topics.prefix}_chargerescue_router`;

const kafka = new Kafka({ ...kafkaConfigFromEnv(env, "chargerescue-router"), logLevel: logLevel.WARN });
const producer = kafka.producer({ allowAutoTopicCreation: false });
const consumer = kafka.consumer({ groupId, sessionTimeout: 30_000 });

const stats = { consumed: 0, routed: 0, startedAt: Date.now(), lastRoutedAt: 0 };

async function main() {
  await producer.connect();
  await consumer.connect();
  await consumer.subscribe({ topics: [sourceTopic], fromBeginning: false });
  console.log(`[router] ${sourceTopic} -> ${incidentsTopic} (kind == incident) as ${groupId}`);

  await consumer.run({
    eachMessage: async ({ message }) => {
      stats.consumed++;
      if (!message.value) return;
      let kind: unknown;
      try {
        kind = JSON.parse(message.value.toString("utf8"))?.kind;
      } catch {
        return;
      }
      if (kind !== "incident") return;
      await producer.send({
        topic: incidentsTopic,
        messages: [{ key: message.key, value: message.value }],
        acks: -1,
      });
      stats.routed++;
      stats.lastRoutedAt = Date.now();
    },
  });
}

const port = Number(env.PORT ?? 8080);
createServer((_req, res) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ ok: true, ...stats }));
}).listen(port, () => console.log(`[router] health on :${port}`));

async function shutdown(signal: string) {
  console.log(`[router] ${signal}, shutting down`);
  await Promise.allSettled([consumer.disconnect(), producer.disconnect()]);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

main().catch((err) => {
  console.error("[router] fatal", err);
  process.exit(1);
});
