export type ConnectorType = "CCS2" | "TYPE2";

export interface TelemetryEvent {
  kind: "telemetry";
  eventId: string;
  vehicleId: string;
  /** Event time, epoch milliseconds. */
  ts: number;
  socPct: number;
  usableKwh: number;
  odometerKm: number;
  remainingRouteKm: number;
  speedKmh: number;
  lat: number;
  lon: number;
  connector: ConnectorType;
  charging: boolean;
}

export interface ChargerStatusEvent {
  kind: "charger";
  eventId: string;
  stationId: string;
  name: string;
  ts: number;
  available: boolean;
  connectors: ConnectorType[];
  powerKw: number;
  lat: number;
  lon: number;
}

export type InputEvent = TelemetryEvent | ChargerStatusEvent;

export type VehicleStatus =
  | "OK"
  | "AT_RISK"
  | "NO_FEASIBLE_OPTION"
  | "STALE"
  | "CHARGING";

export interface StationAssessment {
  stationId: string;
  name: string;
  distanceKm: number;
  energyToReachKwh: number;
  arrivalSocPct: number;
  powerKw: number;
  statusAgeMs: number;
  feasible: boolean;
  reasons: string[];
}

export interface Recommendation {
  stationId: string;
  name: string;
  distanceKm: number;
  arrivalSocPct: number;
  powerKw: number;
}

export interface VehicleState {
  kind: "vehicle_state";
  vehicleId: string;
  status: VehicleStatus;
  summary: string;
  /** Time of the last telemetry received for this vehicle. */
  telemetryTs: number;
  /** Event time of the input that triggered this evaluation. */
  evaluatedAt: number;
  sourceEventId: string;
  socPct: number;
  availableKwh: number;
  requiredKwh: number;
  reserveKwh: number;
  marginKwh: number;
  consumptionKwhPerKm: number;
  consumptionSource: "baseline" | "observed";
  remainingRouteKm: number;
  speedKmh: number;
  lat: number;
  lon: number;
  recommendation: Recommendation | null;
  /** Engine v2: driving buffer before no verified charger is reachable. Absent from v1 output. */
  decisionWindow?: { bufferKm: number; minutes: number | null } | null;
  stations: StationAssessment[];
  incidentId: string | null;
}

export interface IncidentEvent {
  kind: "incident";
  action: "opened" | "updated" | "resolved";
  incidentId: string;
  vehicleId: string;
  status: VehicleStatus;
  summary: string;
  /** Engine v2: why the incident was opened, re-planned or resolved. Absent from v1 output. */
  reason?: string;
  marginKwh: number;
  recommendation: Recommendation | null;
  evaluatedAt: number;
  sourceEventId: string;
}

export interface RejectedEvent {
  kind: "rejected";
  reason: string;
  receivedAt: number;
  payload: unknown;
}

export type OutputEvent = VehicleState | IncidentEvent | RejectedEvent;

export interface EngineConfig {
  /** Energy that must remain on arrival, as % of usable capacity. */
  reservePct: number;
  /** Consumption used until enough distance has been observed. */
  baselineKwhPerKm: number;
  /** Minimum distance observed before trusting measured consumption. */
  minObservedKm: number;
  /** Rolling distance window for measured consumption. */
  windowKm: number;
  /** Road distance ≈ straight-line distance × detourFactor. */
  detourFactor: number;
  telemetryStaleMs: number;
  chargerStaleMs: number;
  /** Extra margin required before an open incident resolves (avoids flapping). */
  resolveHysteresisKwh: number;
}
