/**
 * LOCAL PREVIEW ONLY: runs the scripted scenario through the engine in-process, instantly,
 * to check the demo storyline. The real demo runs the engine as a Condense transform.
 */
import { createEngine } from "../../../packages/engine/src/index.ts";
import type { OutputEvent } from "../../../packages/engine/src/types.ts";
import { createScenario } from "./scenario.ts";

const T0 = Date.UTC(2026, 10, 29, 12, 0, 0);
const ticks = Number(process.argv[2] ?? 190);
const engine = createEngine();
const scenario = createScenario({ timeScale: 20 });
const lastStatus = new Map<string, string>();

function report(tick: number, outputs: OutputEvent[]) {
  for (const o of outputs) {
    if (o.kind === "rejected") console.log(`t=${tick}s  DLQ        ${o.reason}`);
    if (o.kind === "incident") console.log(`t=${tick}s  INCIDENT   ${o.action.padEnd(8)} ${o.vehicleId} ${o.status}: ${o.summary}`);
    if (o.kind === "vehicle_state" && lastStatus.get(o.vehicleId) !== o.status) {
      lastStatus.set(o.vehicleId, o.status);
      console.log(`t=${tick}s  STATUS     ${o.vehicleId} -> ${o.status}  (margin ${o.marginKwh} kWh, ${o.consumptionKwhPerKm} kWh/km ${o.consumptionSource})`);
    }
  }
}

for (let tick = 0; tick < ticks; tick++) {
  const ts = T0 + tick * 1000;
  const { events, notes } = scenario.step(tick, ts);
  for (const n of notes) console.log(`t=${tick}s  SCENARIO   ${n}`);
  for (const e of events) report(tick, engine.process(e, ts));
  if (tick % 2 === 0) report(tick, engine.tick(ts));
}
