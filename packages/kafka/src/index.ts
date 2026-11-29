import type { KafkaConfig, SASLOptions } from "kafkajs";

type Env = Record<string, string | undefined>;

/** First non-empty value among several env names (Condense-injected names vary). */
export function envFirst(env: Env, ...names: string[]): string | undefined {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

export function envNumber(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number, got "${raw}"`);
  return value;
}

export interface Topics {
  prefix: string;
  telemetry: string;
  charger: string;
  decisions: string;
  dlq: string;
}

export function topicsFromEnv(env: Env): Topics {
  const prefix = envFirst(env, "TOPIC_PREFIX");
  if (!prefix) throw new Error("Set TOPIC_PREFIX to your team's Kafka prefix.");
  return {
    prefix,
    // The shared cluster's ACL matches "<team>_…" names; a "." separator is rejected for groups.
    telemetry: envFirst(env, "TELEMETRY_TOPIC") ?? `${prefix}_ev_telemetry`,
    charger: envFirst(env, "CHARGER_TOPIC") ?? `${prefix}_charger_status`,
    decisions: envFirst(env, "DECISIONS_TOPIC") ?? `${prefix}_fleet_decisions`,
    dlq: envFirst(env, "DLQ_TOPIC") ?? `${prefix}_ev_dlq`,
  };
}

export function kafkaConfigFromEnv(env: Env, clientId: string): KafkaConfig {
  const brokers = envFirst(env, "KAFKA_BROKERS", "KAFKA_BOOTSTRAP_SERVERS", "KAFKA_BOOTSTRAP_SERVER");
  if (!brokers) throw new Error("Set KAFKA_BROKERS (comma-separated bootstrap servers).");
  const username = envFirst(env, "KAFKA_USERNAME", "KAFKA_SASL_USERNAME");
  const password = envFirst(env, "KAFKA_PASSWORD", "KAFKA_SASL_PASSWORD");
  if (Boolean(username) !== Boolean(password)) throw new Error("Set both KAFKA_USERNAME and KAFKA_PASSWORD.");

  let sasl: SASLOptions | undefined;
  if (username && password) {
    const mechanism = (envFirst(env, "KAFKA_SASL_MECHANISM") ?? "scram-sha-512").toLowerCase();
    if (mechanism === "plain") sasl = { mechanism, username, password };
    else if (mechanism === "scram-sha-256") sasl = { mechanism, username, password };
    else if (mechanism === "scram-sha-512") sasl = { mechanism, username, password };
    else throw new Error(`Unsupported KAFKA_SASL_MECHANISM "${mechanism}".`);
  }

  return {
    clientId,
    brokers: brokers.split(",").map((b) => b.trim()).filter(Boolean),
    ssl: (envFirst(env, "KAFKA_SSL") ?? "true").toLowerCase() !== "false",
    sasl,
    connectionTimeout: 10_000,
    // The shared cluster has no availability guarantee: retry generously.
    retry: { initialRetryTime: 500, maxRetryTime: 30_000, retries: 20 },
  };
}
