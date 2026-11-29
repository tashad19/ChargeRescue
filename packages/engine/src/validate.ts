import type { ChargerStatusEvent, ConnectorType, InputEvent, TelemetryEvent } from "./types.ts";

export type ValidationResult = { ok: true; event: InputEvent } | { ok: false; reason: string };

const CONNECTORS: readonly ConnectorType[] = ["CCS2", "TYPE2"];

type Rec = Record<string, unknown>;

function isRecord(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(obj: Rec, field: string): string | null {
  const value = obj[field];
  return typeof value === "string" && value.length > 0 && value.length <= 64 ? value : null;
}

function num(obj: Rec, field: string, min: number, max: number): number | null {
  const value = obj[field];
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
}

function fail(reason: string): ValidationResult {
  return { ok: false, reason };
}

function isConnector(value: unknown): value is ConnectorType {
  return typeof value === "string" && CONNECTORS.includes(value as ConnectorType);
}

function validateTelemetry(obj: Rec): ValidationResult {
  const eventId = text(obj, "eventId");
  const vehicleId = text(obj, "vehicleId");
  if (!eventId) return fail("telemetry: missing or invalid eventId");
  if (!vehicleId) return fail("telemetry: missing or invalid vehicleId");
  const ts = num(obj, "ts", 1, Number.MAX_SAFE_INTEGER);
  const socPct = num(obj, "socPct", 0, 100);
  const usableKwh = num(obj, "usableKwh", 1, 300);
  const odometerKm = num(obj, "odometerKm", 0, 5_000_000);
  const remainingRouteKm = num(obj, "remainingRouteKm", 0, 2_000);
  const speedKmh = num(obj, "speedKmh", 0, 250);
  const lat = num(obj, "lat", -90, 90);
  const lon = num(obj, "lon", -180, 180);
  if (ts === null) return fail("telemetry: ts missing or out of range");
  if (socPct === null) return fail("telemetry: socPct missing or out of range");
  if (usableKwh === null) return fail("telemetry: usableKwh missing or out of range");
  if (odometerKm === null) return fail("telemetry: odometerKm missing or out of range");
  if (remainingRouteKm === null) return fail("telemetry: remainingRouteKm missing or out of range");
  if (speedKmh === null) return fail("telemetry: speedKmh missing or out of range");
  if (lat === null || lon === null) return fail("telemetry: lat/lon missing or out of range");
  if (!isConnector(obj.connector)) return fail("telemetry: unknown connector type");
  if (obj.charging !== undefined && typeof obj.charging !== "boolean") {
    return fail("telemetry: charging must be boolean");
  }
  const event: TelemetryEvent = {
    kind: "telemetry",
    eventId,
    vehicleId,
    ts,
    socPct,
    usableKwh,
    odometerKm,
    remainingRouteKm,
    speedKmh,
    lat,
    lon,
    connector: obj.connector,
    charging: obj.charging === true,
  };
  return { ok: true, event };
}

function validateCharger(obj: Rec): ValidationResult {
  const eventId = text(obj, "eventId");
  const stationId = text(obj, "stationId");
  const name = text(obj, "name");
  if (!eventId) return fail("charger: missing or invalid eventId");
  if (!stationId) return fail("charger: missing or invalid stationId");
  if (!name) return fail("charger: missing or invalid name");
  const ts = num(obj, "ts", 1, Number.MAX_SAFE_INTEGER);
  const powerKw = num(obj, "powerKw", 0, 1_000);
  const lat = num(obj, "lat", -90, 90);
  const lon = num(obj, "lon", -180, 180);
  if (ts === null) return fail("charger: ts missing or out of range");
  if (powerKw === null) return fail("charger: powerKw missing or out of range");
  if (lat === null || lon === null) return fail("charger: lat/lon missing or out of range");
  if (typeof obj.available !== "boolean") return fail("charger: available must be boolean");
  const connectors = obj.connectors;
  if (!Array.isArray(connectors) || connectors.length === 0 || !connectors.every(isConnector)) {
    return fail("charger: connectors must be a non-empty list of known types");
  }
  const event: ChargerStatusEvent = {
    kind: "charger",
    eventId,
    stationId,
    name,
    ts,
    available: obj.available,
    connectors,
    powerKw,
    lat,
    lon,
  };
  return { ok: true, event };
}

export function validateEvent(raw: unknown): ValidationResult {
  if (!isRecord(raw)) return fail("payload is not a JSON object");
  if (raw.kind === "telemetry") return validateTelemetry(raw);
  if (raw.kind === "charger") return validateCharger(raw);
  return fail("unknown event kind");
}
