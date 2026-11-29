import { createScenario } from "./scenario.ts";
import { httpSink, kafkaSink, stdoutSink, type Sink } from "./sinks.ts";

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, "").split("=");
    return [k, v ?? "true"];
  }),
);
const env = process.env;
const sinkName = args.sink ?? env.SIM_SINK ?? "kafka";
const timeScale = Number(args.timeScale ?? env.TIME_SCALE ?? 20);
const maxTicks = Number(args.ticks ?? Infinity);
// When set, the scenario restarts after this many ticks so a deployed connector keeps demonstrating it.
const loopTicks = Number(args.loopTicks ?? env.SIM_LOOP_TICKS ?? 0);

async function makeSink(): Promise<Sink> {
  if (sinkName === "stdout") return stdoutSink();
  if (sinkName === "http") return httpSink(env);
  if (sinkName === "kafka") return kafkaSink(env);
  throw new Error(`Unknown sink "${sinkName}" (use kafka | http | stdout)`);
}

const sink = await makeSink();
let scenario = createScenario({ timeScale });
let tick = 0;
let totalTicks = 0;
let busy = false;
console.error(`[sim] ${scenario.vehicles.length} vehicles, ${scenario.stations.length} chargers, time scale x${timeScale}, sink=${sinkName}`);

const timer = setInterval(async () => {
  // Skip a beat rather than queue up if the broker is slow (shared cluster, fair use).
  if (busy) return;
  busy = true;
  try {
    const { events, notes } = scenario.step(tick, Date.now());
    for (const n of notes) console.error(`[sim t=${tick}s] ${n}`);
    await sink.send(events);
    tick++;
    totalTicks++;
    if (loopTicks > 0 && tick >= loopTicks) {
      scenario = createScenario({ timeScale });
      tick = 0;
      console.error("[sim] scenario restarted");
    }
    if (totalTicks >= maxTicks) await stop();
  } catch (err) {
    console.error(`[sim t=${tick}s] send failed, will retry next tick:`, (err as Error).message);
  } finally {
    busy = false;
  }
}, 1_000);

async function stop() {
  clearInterval(timer);
  await sink.close();
  process.exit(0);
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
