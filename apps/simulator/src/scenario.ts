import { haversineKm, offsetKm } from "../../../packages/engine/src/geo.ts";
import type { ChargerStatusEvent, ConnectorType, TelemetryEvent } from "../../../packages/engine/src/types.ts";

/**
 * Deterministic synthetic fleet. Timeline is in ticks (1 tick = 1 real second).
 * Each tick advances driving by TIME_SCALE simulated seconds so the story fits a 3-minute demo.
 */
export const TIMELINE = {
  malformedEvent: 20,
  ev02LoadIncrease: 25,
  hubAOffline: 60,
  hubBOffline: 85,
  hubBOnline: 110,
  ev02Reroute: 115,
  ev04Dropout: 135,
  ev04Resume: 170,
} as const;

const DEPOT = { lat: 12.95, lon: 77.55 };
const CHARGER_HEARTBEAT_TICKS = 5;

interface Vehicle {
  id: string;
  usableKwh: number;
  energyKwh: number;
  odometerKm: number;
  remainingRouteKm: number;
  speedKmh: number;
  headingDeg: number;
  kwhPerKm: number;
  lat: number;
  lon: number;
  connector: ConnectorType;
  target: { lat: number; lon: number; stationId: string } | null;
  charging: boolean;
  seq: number;
}

interface Station {
  stationId: string;
  name: string;
  available: boolean;
  connectors: ConnectorType[];
  powerKw: number;
  lat: number;
  lon: number;
  seq: number;
}

function vehicle(id: string, init: Partial<Vehicle> & Pick<Vehicle, "usableKwh" | "remainingRouteKm" | "kwhPerKm">, socPct: number): Vehicle {
  return {
    id,
    energyKwh: (socPct / 100) * init.usableKwh,
    odometerKm: 10_000,
    speedKmh: 36,
    headingDeg: 90,
    lat: DEPOT.lat,
    lon: DEPOT.lon,
    connector: "CCS2",
    target: null,
    charging: false,
    seq: 0,
    ...init,
  };
}

function station(stationId: string, name: string, northKm: number, eastKm: number, connectors: ConnectorType[], powerKw: number): Station {
  return { stationId, name, available: true, connectors, powerKw, ...offsetKm(DEPOT.lat, DEPOT.lon, northKm, eastKm), seq: 0 };
}

export interface ScenarioStep {
  events: unknown[];
  notes: string[];
}

export function createScenario({ timeScale = 20, runId = Date.now().toString(36) } = {}) {
  const vehicles: Vehicle[] = [
    vehicle("EV-01", { usableKwh: 40, remainingRouteKm: 8, kwhPerKm: 0.15, headingDeg: 20 }, 18),
    vehicle("EV-02", { usableKwh: 60, remainingRouteKm: 100, kwhPerKm: 0.18, headingDeg: 90 }, 45),
    vehicle("EV-03", { usableKwh: 60, remainingRouteKm: 60, kwhPerKm: 0.17, headingDeg: 200 }, 70),
    vehicle("EV-04", { usableKwh: 40, remainingRouteKm: 40, kwhPerKm: 0.16, headingDeg: 300 }, 55),
  ];
  const stations: Station[] = [
    station("HUB-A", "Hub A · 60 kW CCS2", 3, 18, ["CCS2"], 60),
    station("HUB-B", "Hub B · 30 kW CCS2", -6, 18, ["CCS2"], 30),
    station("MALL-C", "Mall C · 22 kW Type 2", 1, 14, ["TYPE2"], 22),
  ];
  const byId = <T extends { id?: string; stationId?: string }>(list: T[], key: string) =>
    list.find((x) => x.id === key || x.stationId === key)!;

  function chargerEvent(s: Station, ts: number): ChargerStatusEvent {
    return {
      kind: "charger",
      eventId: `${s.stationId}-${runId}-${s.seq++}`,
      stationId: s.stationId,
      name: s.name,
      ts,
      available: s.available,
      connectors: s.connectors,
      powerKw: s.powerKw,
      lat: s.lat,
      lon: s.lon,
    };
  }

  function drive(v: Vehicle) {
    const dtH = timeScale / 3600;
    if (v.charging) {
      const target = byId(stations, v.target!.stationId);
      v.energyKwh = Math.min(v.usableKwh * 0.9, v.energyKwh + target.powerKw * dtH);
      return;
    }
    if (v.target) {
      const remaining = haversineKm(v.lat, v.lon, v.target.lat, v.target.lon);
      const step = Math.min(remaining, v.speedKmh * dtH);
      const f = remaining === 0 ? 1 : step / remaining;
      v.lat += (v.target.lat - v.lat) * f;
      v.lon += (v.target.lon - v.lon) * f;
      v.odometerKm += step;
      v.energyKwh -= step * v.kwhPerKm;
      if (remaining - step < 0.05) {
        v.charging = true;
        v.speedKmh = 0;
      }
      return;
    }
    const step = Math.min(v.remainingRouteKm, v.speedKmh * dtH);
    if (step === 0) {
      v.speedKmh = 0;
      return;
    }
    const rad = (v.headingDeg * Math.PI) / 180;
    Object.assign(v, offsetKm(v.lat, v.lon, step * Math.cos(rad), step * Math.sin(rad)));
    v.odometerKm += step;
    v.remainingRouteKm -= step;
    v.energyKwh -= step * v.kwhPerKm;
  }

  function telemetryEvent(v: Vehicle, ts: number): TelemetryEvent {
    return {
      kind: "telemetry",
      eventId: `${v.id}-${runId}-${v.seq++}`,
      vehicleId: v.id,
      ts,
      socPct: Math.round((v.energyKwh / v.usableKwh) * 100_00) / 100,
      usableKwh: v.usableKwh,
      odometerKm: Math.round(v.odometerKm * 1000) / 1000,
      remainingRouteKm: Math.round(v.remainingRouteKm * 1000) / 1000,
      speedKmh: v.speedKmh,
      lat: Math.round(v.lat * 1e6) / 1e6,
      lon: Math.round(v.lon * 1e6) / 1e6,
      connector: v.connector,
      charging: v.charging,
    };
  }

  function setAvailability(stationId: string, available: boolean, ts: number, notes: string[], events: unknown[]) {
    const s = byId(stations, stationId);
    s.available = available;
    notes.push(`${s.name} reports ${available ? "AVAILABLE" : "UNAVAILABLE"} (simulated charger status)`);
    events.push(chargerEvent(s, ts));
  }

  return {
    vehicles,
    stations,
    step(tick: number, ts: number): ScenarioStep {
      const events: unknown[] = [];
      const notes: string[] = [];
      const ev02 = byId(vehicles, "EV-02");

      if (tick === TIMELINE.ev02LoadIncrease) {
        ev02.kwhPerKm = 0.3;
        notes.push("EV-02 consumption rises to 0.30 kWh/km (simulated heavy load + A/C)");
      }
      if (tick === TIMELINE.hubAOffline) setAvailability("HUB-A", false, ts, notes, events);
      if (tick === TIMELINE.hubBOffline) setAvailability("HUB-B", false, ts, notes, events);
      if (tick === TIMELINE.hubBOnline) setAvailability("HUB-B", true, ts, notes, events);
      if (tick === TIMELINE.ev02Reroute) {
        const hubB = byId(stations, "HUB-B");
        ev02.target = { lat: hubB.lat, lon: hubB.lon, stationId: hubB.stationId };
        ev02.speedKmh = 60;
        notes.push("EV-02 driver follows the recommendation and heads to Hub B (simulated driver action)");
      }
      if (tick === TIMELINE.ev04Dropout) notes.push("EV-04 telemetry stops (simulated modem loss)");
      if (tick === TIMELINE.ev04Resume) notes.push("EV-04 telemetry resumes");

      if (tick % CHARGER_HEARTBEAT_TICKS === 0) {
        for (const s of stations) events.push(chargerEvent(s, ts));
      }

      for (const v of vehicles) {
        drive(v);
        const silent = v.id === "EV-04" && tick >= TIMELINE.ev04Dropout && tick < TIMELINE.ev04Resume;
        if (!silent) events.push(telemetryEvent(v, ts));
      }

      if (tick === TIMELINE.malformedEvent) {
        events.push({ kind: "telemetry", eventId: `bad-${tick}`, vehicleId: "EV-03", ts, socPct: 140 });
        notes.push("Malformed telemetry injected (should land in the DLQ)");
      }
      return { events, notes };
    },
  };
}
