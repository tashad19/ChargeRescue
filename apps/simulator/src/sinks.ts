import { Kafka, logLevel, type Producer } from "kafkajs";
import { envFirst, kafkaConfigFromEnv, topicsFromEnv } from "../../../packages/kafka/src/index.ts";

export interface Sink {
  send(events: unknown[]): Promise<void>;
  close(): Promise<void>;
}

type Env = Record<string, string | undefined>;

const kindOf = (e: unknown) => (e as { kind?: string }).kind;
const keyOf = (e: unknown) => {
  const r = e as { vehicleId?: string; stationId?: string };
  return r.vehicleId ?? r.stationId ?? null;
};

export function stdoutSink(): Sink {
  return {
    async send(events) {
      for (const e of events) console.log(JSON.stringify(e));
    },
    async close() {},
  };
}

export async function kafkaSink(env: Env): Promise<Sink> {
  const topics = topicsFromEnv(env);
  const kafka = new Kafka({ ...kafkaConfigFromEnv(env, "chargerescue-simulator"), logLevel: logLevel.WARN });
  const producer: Producer = kafka.producer({ allowAutoTopicCreation: false });
  await producer.connect();
  console.error(`[sim] kafka -> ${topics.telemetry}, ${topics.charger}`);
  return {
    async send(events) {
      const byTopic = new Map<string, { key: string | null; value: string }[]>();
      for (const e of events) {
        const topic = kindOf(e) === "charger" ? topics.charger : topics.telemetry;
        const list = byTopic.get(topic) ?? [];
        list.push({ key: keyOf(e), value: JSON.stringify(e) });
        byTopic.set(topic, list);
      }
      await producer.sendBatch({ topicMessages: [...byTopic].map(([topic, messages]) => ({ topic, messages })), acks: -1 });
    },
    close: () => producer.disconnect(),
  };
}

/** Posts events to Condense HTTP Input (webhook) connectors, one URL per input topic. */
export function httpSink(env: Env): Sink {
  const telemetryUrl = envFirst(env, "TELEMETRY_INGEST_URL");
  const chargerUrl = envFirst(env, "CHARGER_INGEST_URL") ?? telemetryUrl;
  if (!telemetryUrl) throw new Error("Set TELEMETRY_INGEST_URL (and optionally CHARGER_INGEST_URL).");
  const auth = envFirst(env, "INGEST_AUTH_HEADER");
  console.error(`[sim] http -> ${telemetryUrl}${chargerUrl !== telemetryUrl ? `, ${chargerUrl}` : ""}`);
  return {
    async send(events) {
      await Promise.all(
        events.map(async (e) => {
          const url = kindOf(e) === "charger" ? chargerUrl! : telemetryUrl;
          const res = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
            body: JSON.stringify(e),
          });
          if (!res.ok) throw new Error(`POST ${url} -> ${res.status}`);
        }),
      );
    },
    async close() {},
  };
}
