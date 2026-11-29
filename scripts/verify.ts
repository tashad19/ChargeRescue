/**
 * Live end-to-end check: listens to the pipeline's OUTPUT topics on Condense-managed Kafka and
 * verifies that the scripted scenario produces the expected decisions. It never publishes anything.
 *   npm run verify               (waits up to 450 s, about two scenario loops)
 *   npm run verify -- --timeout=300
 */
import { Kafka, logLevel } from "kafkajs";
import { envFirst, kafkaConfigFromEnv, topicsFromEnv } from "../packages/kafka/src/index.ts";

const env = process.env;
const topics = topicsFromEnv(env);
const incidentsTopic = envFirst(env, "INCIDENTS_TOPIC") ?? `${topics.prefix}_fleet_incidents`;
const timeoutArg = process.argv.find((a) => a.startsWith("--timeout="));
const timeoutMs = Number(timeoutArg?.split("=")[1] ?? 450) * 1000;

// Output events are JSON from Kafka; fields are checked defensively below.
type Msg = Record<string, any>;
interface Check {
  name: string;
  optional?: boolean;
  passed: boolean;
  detail?: string;
}

const checks: Record<string, Check> = {
  dlq: { name: "Malformed telemetry is rejected to the DLQ", passed: false },
  lowSoc: { name: "Low SOC with a short route stays feasible (EV-01 < 20% SOC)", passed: false },
  opened: { name: "Rising consumption opens an incident with a recommended charger", passed: false },
  replan: { name: "A charger outage re-plans to a different charger", passed: false },
  noOption: { name: "Losing every option is reported as NO_FEASIBLE_OPTION", passed: false },
  resolved: { name: "The incident resolves once the vehicle charges", passed: false },
  stale: { name: "Lost telemetry is flagged STALE, not assumed safe", passed: false },
  routed: { name: "Router copies incidents (and only incidents) to the incidents topic", passed: false },
  window: { name: "Decision window is computed for at-risk vehicles (engine v2)", passed: false, optional: true },
  why: { name: "Re-plans explain why they changed (engine v2)", passed: false, optional: true },
};

const pass = (key: string, detail: string) => {
  const c = checks[key];
  if (c.passed) return;
  c.passed = true;
  c.detail = detail;
  console.log(`  ✔ ${c.name}  (${detail})`);
};

const lastRec = new Map<string, string | null>();
const latencies: number[] = [];
let routedOk = 0;
let routedWrong = 0;

function onDecision(m: Msg) {
  if (m.kind === "vehicle_state") {
    if (typeof m.processedAt === "number" && typeof m.evaluatedAt === "number" && String(m.sourceEventId).startsWith(m.vehicleId)) {
      latencies.push(m.processedAt - m.evaluatedAt);
    }
    if (m.vehicleId === "EV-01" && m.status === "OK" && m.socPct < 20 && m.remainingRouteKm > 0) {
      pass("lowSoc", `${m.socPct}% SOC, ${m.remainingRouteKm} km left, margin +${m.marginKwh} kWh`);
    }
    if (m.status === "STALE") pass("stale", `${m.vehicleId}: ${m.summary}`);
    if (m.status === "AT_RISK" && m.decisionWindow) {
      pass("window", `${m.vehicleId}: ${m.decisionWindow.bufferKm} km buffer, ~${m.decisionWindow.minutes} min`);
    }
  } else if (m.kind === "incident") {
    const rec = m.recommendation?.stationId ?? null;
    const previous = lastRec.get(m.incidentId);
    if (m.action === "opened" && rec) pass("opened", `${m.vehicleId} -> ${m.recommendation.name}`);
    if (m.action === "updated" && rec && previous && previous !== rec) pass("replan", `${previous} -> ${rec}`);
    if (m.status === "NO_FEASIBLE_OPTION") pass("noOption", `${m.vehicleId}`);
    if (m.action === "resolved") pass("resolved", `${m.vehicleId} ${m.status}`);
    if (m.action === "updated" && typeof m.reason === "string") pass("why", m.reason);
    lastRec.set(m.incidentId, rec);
  }
}

function onRouted(m: Msg) {
  if (m.kind === "incident") routedOk++;
  else routedWrong++;
  if (routedOk > 0 && routedWrong === 0) pass("routed", `${routedOk} incident(s), 0 other`);
  if (routedWrong > 0) checks.routed.detail = `${routedWrong} non-incident message(s) on ${incidentsTopic}`;
}

const kafka = new Kafka({ ...kafkaConfigFromEnv(env, "chargerescue-verify"), logLevel: logLevel.NOTHING });
const consumer = kafka.consumer({ groupId: `${topics.prefix}_verify_${Date.now()}` });

console.log("ChargeRescue live verification (read-only)");
console.log(`  listening to ${topics.decisions}, ${topics.dlq}, ${incidentsTopic} for up to ${timeoutMs / 1000} s\n`);

await consumer.connect();
await consumer.subscribe({ topics: [topics.decisions, topics.dlq, incidentsTopic], fromBeginning: false });

await new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, timeoutMs);
  void consumer.run({
    eachMessage: async ({ topic, message }) => {
      if (!message.value) return;
      let m: Msg;
      try {
        m = JSON.parse(message.value.toString("utf8"));
      } catch {
        return;
      }
      if (topic === topics.dlq) pass("dlq", String(m.reason));
      else if (topic === incidentsTopic) onRouted(m);
      else onDecision(m);
      if (Object.values(checks).every((c) => c.passed)) {
        clearTimeout(timer);
        resolve();
      }
    },
  });
});

await consumer.disconnect();

const sorted = [...latencies].sort((a, b) => a - b);
const p50 = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
console.log("\nResults");
for (const c of Object.values(checks)) {
  const mark = c.passed ? "PASS" : c.optional ? "SKIP" : "FAIL";
  console.log(`  ${mark.padEnd(4)}  ${c.name}${!c.passed && c.detail ? `  (${c.detail})` : ""}`);
}
if (p50 !== null) console.log(`\n  Source event -> decision on Condense (median of ${sorted.length}): ${p50} ms`);

const failed = Object.values(checks).filter((c) => !c.passed && !c.optional);
console.log(failed.length ? `\n${failed.length} required check(s) failed.` : "\nAll required checks passed.");
process.exit(failed.length ? 1 : 0);
