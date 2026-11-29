import { Kafka, logLevel } from "kafkajs";
import { hostname } from "node:os";
import type { ChargerStatusEvent, IncidentEvent, RejectedEvent, VehicleState } from "../../../packages/engine/src/types.ts";
import { kafkaConfigFromEnv, topicsFromEnv } from "../../../packages/kafka/src/index.ts";

type Processed<T> = T & { processedAt: number };
export type Decision = Processed<VehicleState> & { receivedAt: number };
export type Incident = Processed<IncidentEvent> & { receivedAt: number };
export type Rejected = Processed<RejectedEvent> & { receivedAt: number };

export interface FeedStatus {
  connected: boolean;
  error: string | null;
  lastMessageAt: number;
  topics: string[];
}

export type Charger = ChargerStatusEvent & { receivedAt: number };

export type FeedEvent =
  | { type: "vehicle"; data: Decision }
  | { type: "incident"; data: Incident }
  | { type: "rejected"; data: Rejected }
  | { type: "charger"; data: Charger }
  | { type: "status"; status: FeedStatus };

export interface FeedSnapshot {
  vehicles: Decision[];
  incidents: Incident[];
  rejected: Rejected[];
  chargers: Charger[];
  status: FeedStatus;
}

interface Feed {
  snapshot(): FeedSnapshot;
  subscribe(listener: (e: FeedEvent) => void): () => void;
}

const MAX_HISTORY = 50;

function createFeed(): Feed {
  const vehicles = new Map<string, Decision>();
  const chargers = new Map<string, Charger>();
  const incidents: Incident[] = [];
  const rejected: Rejected[] = [];
  const listeners = new Set<(e: FeedEvent) => void>();
  const status: FeedStatus = { connected: false, error: null, lastMessageAt: 0, topics: [] };
  const emit = (e: FeedEvent) => listeners.forEach((l) => l(e));
  const setStatus = (patch: Partial<FeedStatus>) => {
    Object.assign(status, patch);
    emit({ type: "status", status: { ...status } });
  };

  async function start() {
    const env = process.env;
    const topics = topicsFromEnv(env);
    status.topics = [topics.decisions, topics.dlq];
    const kafka = new Kafka({ ...kafkaConfigFromEnv(env, "chargerescue-web"), logLevel: logLevel.WARN });
    // Every dashboard instance needs the full stream, so it gets its own group (still under the team prefix).
    const consumer = kafka.consumer({ groupId: `${topics.prefix}_web_${hostname()}_${process.pid}` });
    consumer.on(consumer.events.CONNECT, () => setStatus({ connected: true, error: null }));
    consumer.on(consumer.events.DISCONNECT, () => setStatus({ connected: false }));
    consumer.on(consumer.events.CRASH, (e) => setStatus({ connected: false, error: String(e.payload.error) }));
    await consumer.connect();
    // The charger topic is read only to draw charger locations and availability on the map.
    await consumer.subscribe({ topics: [...status.topics, topics.charger], fromBeginning: false });
    await consumer.run({
      eachMessage: async ({ topic, message }) => {
        if (!message.value) return;
        let parsed: { kind?: string };
        try {
          parsed = JSON.parse(message.value.toString("utf8"));
        } catch {
          return;
        }
        const receivedAt = Date.now();
        if (topic === topics.charger) {
          if (parsed.kind !== "charger") return;
          const data = { ...(parsed as ChargerStatusEvent), receivedAt };
          chargers.set(data.stationId, data);
          emit({ type: "charger", data });
          return;
        }
        status.lastMessageAt = receivedAt;
        if (topic === topics.dlq || parsed.kind === "rejected") {
          const data = { ...(parsed as Rejected), receivedAt };
          rejected.unshift(data);
          rejected.length = Math.min(rejected.length, MAX_HISTORY);
          emit({ type: "rejected", data });
        } else if (parsed.kind === "incident") {
          const data = { ...(parsed as Incident), receivedAt };
          incidents.unshift(data);
          incidents.length = Math.min(incidents.length, MAX_HISTORY);
          emit({ type: "incident", data });
        } else if (parsed.kind === "vehicle_state") {
          const data = { ...(parsed as Decision), receivedAt };
          vehicles.set(data.vehicleId, data);
          emit({ type: "vehicle", data });
        }
      },
    });
  }

  start().catch((err: Error) => setStatus({ connected: false, error: err.message }));

  return {
    snapshot: () => ({
      vehicles: [...vehicles.values()],
      incidents: [...incidents],
      rejected: [...rejected],
      chargers: [...chargers.values()],
      status: { ...status },
    }),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

const globalForFeed = globalThis as unknown as { chargeRescueFeed?: Feed };

/** One Kafka consumer per server process, shared by all browser connections. */
export function getFeed(): Feed {
  globalForFeed.chargeRescueFeed ??= createFeed();
  return globalForFeed.chargeRescueFeed;
}
