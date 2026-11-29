import assert from "node:assert/strict";
import { test } from "node:test";
import { createEngine } from "../src/engine.ts";
import type { ChargerStatusEvent, IncidentEvent, OutputEvent, TelemetryEvent, VehicleState } from "../src/types.ts";

const T0 = 1_800_000_000_000;
const ORIGIN = { lat: 12.95, lon: 77.55 };
let seq = 0;

function telemetry(overrides: Partial<TelemetryEvent> = {}): TelemetryEvent {
  return {
    kind: "telemetry",
    eventId: `t-${seq++}`,
    vehicleId: "EV-02",
    ts: T0,
    socPct: 45,
    usableKwh: 60,
    odometerKm: 1_000,
    remainingRouteKm: 100,
    speedKmh: 36,
    ...ORIGIN,
    connector: "CCS2",
    charging: false,
    ...overrides,
  };
}

function charger(overrides: Partial<ChargerStatusEvent> = {}): ChargerStatusEvent {
  return {
    kind: "charger",
    eventId: `c-${seq++}`,
    stationId: "CS-A",
    name: "Station A",
    ts: T0,
    available: true,
    connectors: ["CCS2"],
    powerKw: 60,
    lat: ORIGIN.lat + 0.03,
    lon: ORIGIN.lon,
    ...overrides,
  };
}

const states = (out: OutputEvent[]) => out.filter((e): e is VehicleState => e.kind === "vehicle_state");
const incidents = (out: OutputEvent[]) => out.filter((e): e is IncidentEvent => e.kind === "incident");
const lastState = (out: OutputEvent[]) => states(out).at(-1)!;

test("feasibility depends on the route, not on SOC alone", () => {
  const engine = createEngine();
  engine.process(charger());
  const lowSocShortRoute = lastState(
    engine.process(telemetry({ vehicleId: "EV-01", socPct: 18, usableKwh: 40, remainingRouteKm: 8 })),
  );
  const highSocLongRoute = lastState(engine.process(telemetry({ socPct: 45, remainingRouteKm: 140 })));
  assert.equal(lowSocShortRoute.status, "OK");
  assert.equal(highSocLongRoute.status, "AT_RISK");
  assert.equal(highSocLongRoute.recommendation?.stationId, "CS-A");
});

test("rising observed consumption turns a feasible mission into an incident", () => {
  const engine = createEngine();
  let energy = 27;
  let odo = 1_000;
  let route = 100;
  let out: OutputEvent[] = [];
  for (let i = 0; i < 40; i++) {
    if (i % 10 === 0) engine.process(charger({ ts: T0 + i * 1000 }));
    const kwhPerKm = i < 10 ? 0.18 : 0.3;
    odo += 0.2;
    route -= 0.2;
    energy -= 0.2 * kwhPerKm;
    out = engine.process(telemetry({ ts: T0 + i * 1000, odometerKm: odo, remainingRouteKm: route, socPct: (energy / 60) * 100 }));
    if (i === 9) assert.equal(lastState(out).status, "OK");
  }
  const state = engine.snapshot()[0];
  assert.equal(state.status, "AT_RISK");
  assert.equal(state.consumptionSource, "observed");
  assert.ok(state.consumptionKwhPerKm > 0.28);
  assert.ok(state.incidentId);
});

test("charger outages re-plan the open incident, then report no feasible option", () => {
  const engine = createEngine();
  engine.process(charger({ stationId: "CS-A", name: "A" }));
  engine.process(charger({ stationId: "CS-B", name: "B", lat: ORIGIN.lat - 0.05 }));
  const opened = engine.process(telemetry({ remainingRouteKm: 140 }));
  assert.deepEqual(incidents(opened).map((i) => i.action), ["opened"]);
  assert.equal(lastState(opened).recommendation?.stationId, "CS-A");

  const afterA = engine.process(charger({ stationId: "CS-A", name: "A", available: false, ts: T0 + 1000 }));
  assert.equal(lastState(afterA).recommendation?.stationId, "CS-B");
  assert.equal(incidents(afterA)[0].action, "updated");
  assert.equal(incidents(afterA)[0].reason, "A: reported unavailable. Switched to B.");
  assert.ok(lastState(afterA).decisionWindow!.bufferKm > 0);

  const afterB = engine.process(
    charger({ stationId: "CS-B", name: "B", lat: ORIGIN.lat - 0.05, available: false, ts: T0 + 2000 }),
  );
  assert.equal(lastState(afterB).status, "NO_FEASIBLE_OPTION");
  assert.equal(lastState(afterB).recommendation, null);
  assert.equal(lastState(afterB).decisionWindow, null);
  assert.equal(incidents(afterB)[0].reason, "B: reported unavailable. No other verified charger is reachable.");
});

test("incompatible, stale and unreachable chargers are excluded with reasons", () => {
  const engine = createEngine({ chargerStaleMs: 20_000 });
  engine.process(charger({ stationId: "CS-T2", name: "T2", connectors: ["TYPE2"], ts: T0 + 30_000 }));
  engine.process(charger({ stationId: "CS-OLD", name: "Old", ts: T0 }));
  engine.process(charger({ stationId: "CS-FAR", name: "Far", lat: ORIGIN.lat + 1.5, ts: T0 + 30_000 }));
  const state = lastState(engine.process(telemetry({ ts: T0 + 30_000, remainingRouteKm: 140, socPct: 20 })));
  const reasons = Object.fromEntries(state.stations.map((s) => [s.stationId, s.reasons]));
  assert.equal(state.status, "NO_FEASIBLE_OPTION");
  assert.deepEqual(reasons["CS-T2"], ["no CCS2 connector"]);
  assert.match(reasons["CS-OLD"][0], /status unverified/);
  assert.deepEqual(reasons["CS-FAR"], ["not reachable with reserve"]);
});

test("missing telemetry becomes STALE instead of staying OK, and recovers", () => {
  const engine = createEngine({ telemetryStaleMs: 15_000 });
  engine.process(telemetry({ vehicleId: "EV-04", remainingRouteKm: 10 }));
  assert.deepEqual(engine.tick(T0 + 10_000), []);
  assert.equal(lastState(engine.tick(T0 + 16_000)).status, "STALE");
  assert.deepEqual(engine.tick(T0 + 20_000), [], "stale is reported once");
  const resumed = engine.process(telemetry({ vehicleId: "EV-04", remainingRouteKm: 10, ts: T0 + 21_000 }));
  assert.equal(lastState(resumed).status, "OK");
});

test("an incident resolves only past the hysteresis margin or when charging", () => {
  const engine = createEngine({ resolveHysteresisKwh: 0.5 });
  engine.process(charger());
  engine.process(telemetry({ remainingRouteKm: 120, ts: T0 })); // margin = 27 - 21.6 - 6 = -0.6
  const barely = engine.process(telemetry({ remainingRouteKm: 115, ts: T0 + 1000 })); // margin = +0.3
  assert.equal(lastState(barely).status, "AT_RISK");
  const charging = engine.process(telemetry({ remainingRouteKm: 115, ts: T0 + 2000, charging: true }));
  assert.equal(lastState(charging).status, "CHARGING");
  assert.equal(incidents(charging)[0].action, "resolved");
});

test("invalid, duplicate and out-of-order events never change state", () => {
  const engine = createEngine();
  const first = telemetry({ ts: T0 + 5000 });
  assert.equal(engine.process(first).length, 1);
  assert.deepEqual(engine.process(first), [], "duplicate delivery is ignored");
  const [late] = engine.process(telemetry({ ts: T0 }));
  assert.equal(late.kind, "rejected");
  const [bad] = engine.process({ kind: "telemetry", vehicleId: "EV-02", socPct: 140 });
  assert.equal(bad.kind, "rejected");
  assert.equal(engine.snapshot()[0].telemetryTs, T0 + 5000);
});
