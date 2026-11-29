import { haversineKm } from "./geo.ts";
import type {
  ChargerStatusEvent,
  EngineConfig,
  IncidentEvent,
  OutputEvent,
  Recommendation,
  RejectedEvent,
  StationAssessment,
  TelemetryEvent,
  VehicleState,
  VehicleStatus,
} from "./types.ts";
import { validateEvent } from "./validate.ts";

export const DEFAULT_CONFIG: EngineConfig = {
  reservePct: 10,
  baselineKwhPerKm: 0.18,
  minObservedKm: 0.8,
  windowKm: 3,
  detourFactor: 1.3,
  telemetryStaleMs: 15_000,
  chargerStaleMs: 20_000,
  resolveHysteresisKwh: 0.5,
};

const SEEN_LIMIT = 10_000;

interface Sample {
  odometerKm: number;
  energyKwh: number;
}

interface OpenIncident {
  id: string;
  status: VehicleStatus;
  stationId: string | null;
  stationName: string | null;
}

interface VehicleRecord {
  last: TelemetryEvent;
  samples: Sample[];
  state: VehicleState | null;
  incident: OpenIncident | null;
}

export interface Engine {
  process(raw: unknown, receivedAt?: number): OutputEvent[];
  tick(now: number): OutputEvent[];
  snapshot(): VehicleState[];
}

const round = (value: number, digits = 2) => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

function needsIntervention(status: VehicleStatus) {
  return status === "AT_RISK" || status === "NO_FEASIBLE_OPTION";
}

export function createEngine(overrides: Partial<EngineConfig> = {}): Engine {
  const config: EngineConfig = { ...DEFAULT_CONFIG, ...overrides };
  const vehicles = new Map<string, VehicleRecord>();
  const stations = new Map<string, ChargerStatusEvent>();
  const seen = new Set<string>();
  const seenOrder: string[] = [];

  function firstDelivery(eventId: string) {
    if (seen.has(eventId)) return false;
    seen.add(eventId);
    seenOrder.push(eventId);
    if (seenOrder.length > SEEN_LIMIT) seen.delete(seenOrder.shift()!);
    return true;
  }

  function rejected(reason: string, payload: unknown, receivedAt: number): RejectedEvent {
    return { kind: "rejected", reason, receivedAt, payload };
  }

  function consumptionFor(rec: VehicleRecord) {
    const { samples } = rec;
    if (samples.length >= 2) {
      const first = samples[0];
      const last = samples[samples.length - 1];
      const km = last.odometerKm - first.odometerKm;
      const kwh = first.energyKwh - last.energyKwh;
      if (km >= config.minObservedKm && kwh > 0) {
        return { value: kwh / km, source: "observed" as const };
      }
    }
    return { value: config.baselineKwhPerKm, source: "baseline" as const };
  }

  function assessStations(
    t: TelemetryEvent,
    availableKwh: number,
    reserveKwh: number,
    consumption: number,
    now: number,
  ): StationAssessment[] {
    return [...stations.values()]
      .map((st) => {
        const distanceKm = haversineKm(t.lat, t.lon, st.lat, st.lon) * config.detourFactor;
        const energyToReachKwh = distanceKm * consumption;
        const arrivalKwh = availableKwh - energyToReachKwh;
        const statusAgeMs = Math.max(0, now - st.ts);
        const reasons: string[] = [];
        if (!st.connectors.includes(t.connector)) reasons.push(`no ${t.connector} connector`);
        if (!st.available) reasons.push("reported unavailable");
        if (statusAgeMs > config.chargerStaleMs) {
          reasons.push(`status unverified (${Math.round(statusAgeMs / 1000)} s old)`);
        }
        if (arrivalKwh < reserveKwh) reasons.push("not reachable with reserve");
        return {
          stationId: st.stationId,
          name: st.name,
          distanceKm: round(distanceKm),
          energyToReachKwh: round(energyToReachKwh),
          arrivalSocPct: round((arrivalKwh / t.usableKwh) * 100, 1),
          powerKw: st.powerKw,
          statusAgeMs,
          feasible: reasons.length === 0,
          reasons,
        };
      })
      .sort((a, b) => Number(b.feasible) - Number(a.feasible) || a.distanceKm - b.distanceKm);
  }

  function summarize(
    status: VehicleStatus,
    t: TelemetryEvent,
    marginKwh: number,
    recommendation: Recommendation | null,
    now: number,
  ): string {
    const shortBy = `Short by ${round(-marginKwh, 1)} kWh to finish ${round(t.remainingRouteKm, 1)} km with ${config.reservePct}% reserve.`;
    switch (status) {
      case "OK":
        return `Can finish ${round(t.remainingRouteKm, 1)} km with ${round(marginKwh, 1)} kWh above reserve.`;
      case "AT_RISK":
        return `${shortBy} Recommend ${recommendation!.name}: ${recommendation!.distanceKm} km, est. arrival ${recommendation!.arrivalSocPct}% SOC.`;
      case "NO_FEASIBLE_OPTION":
        return `${shortBy} No verified reachable compatible charger. Contact driver.`;
      case "STALE":
        return `No telemetry for ${Math.round((now - t.ts) / 1000)} s. Status unknown, not assumed safe.`;
      case "CHARGING":
        return "Charging.";
    }
  }

  function evaluate(rec: VehicleRecord, now: number, sourceEventId: string): VehicleState {
    const t = rec.last;
    const availableKwh = (t.socPct / 100) * t.usableKwh;
    const reserveKwh = (config.reservePct / 100) * t.usableKwh;
    const consumption = consumptionFor(rec);
    const requiredKwh = t.remainingRouteKm * consumption.value;
    const marginKwh = availableKwh - requiredKwh - reserveKwh;

    let status: VehicleStatus;
    let assessed: StationAssessment[] = [];
    let recommendation: Recommendation | null = null;
    let decisionWindow: VehicleState["decisionWindow"] = null;
    if (now - t.ts > config.telemetryStaleMs) {
      status = "STALE";
    } else if (t.charging) {
      status = "CHARGING";
    } else if (marginKwh >= (rec.incident ? config.resolveHysteresisKwh : 0)) {
      status = "OK";
    } else {
      assessed = assessStations(t, availableKwh, reserveKwh, consumption.value, now);
      const best = assessed.find((s) => s.feasible);
      recommendation = best
        ? {
            stationId: best.stationId,
            name: best.name,
            distanceKm: best.distanceKm,
            arrivalSocPct: best.arrivalSocPct,
            powerKw: best.powerKw,
          }
        : null;
      status = best ? "AT_RISK" : "NO_FEASIBLE_OPTION";
      if (best) {
        // Energy that can still be spent before even the most forgiving verified charger
        // stops being reachable with the reserve (assumes the vehicle gets no closer to it).
        const slackKwh = Math.max(
          ...assessed.filter((s) => s.feasible).map((s) => availableKwh - s.energyToReachKwh - reserveKwh),
        );
        const bufferKm = Math.max(0, slackKwh) / consumption.value;
        decisionWindow = {
          bufferKm: round(bufferKm, 1),
          minutes: t.speedKmh > 0 ? Math.round((bufferKm / t.speedKmh) * 60) : null,
        };
      }
    }

    return {
      kind: "vehicle_state",
      vehicleId: t.vehicleId,
      status,
      summary: summarize(status, t, marginKwh, recommendation, now),
      telemetryTs: t.ts,
      evaluatedAt: now,
      sourceEventId,
      socPct: round(t.socPct, 1),
      availableKwh: round(availableKwh),
      requiredKwh: round(requiredKwh),
      reserveKwh: round(reserveKwh),
      marginKwh: round(marginKwh),
      consumptionKwhPerKm: round(consumption.value, 3),
      consumptionSource: consumption.source,
      remainingRouteKm: round(t.remainingRouteKm),
      speedKmh: round(t.speedKmh, 1),
      lat: t.lat,
      lon: t.lon,
      recommendation,
      decisionWindow,
      stations: assessed,
      incidentId: null,
    };
  }

  function incidentEvent(
    action: IncidentEvent["action"],
    incidentId: string,
    state: VehicleState,
    reason: string,
  ): IncidentEvent {
    return {
      kind: "incident",
      action,
      incidentId,
      vehicleId: state.vehicleId,
      status: state.status,
      summary: state.summary,
      reason,
      marginKwh: state.marginKwh,
      recommendation: state.recommendation,
      evaluatedAt: state.evaluatedAt,
      sourceEventId: state.sourceEventId,
    };
  }

  /** Explains a re-plan using the assessment that produced it. */
  function replanReason(open: OpenIncident, state: VehicleState): string {
    const next = state.recommendation;
    if (open.stationId) {
      const previous = state.stations.find((s) => s.stationId === open.stationId);
      const why = previous && previous.reasons.length > 0 ? previous.reasons.join(", ") : "no longer the best verified option";
      return next
        ? `${open.stationName}: ${why}. Switched to ${next.name}.`
        : `${open.stationName}: ${why}. No other verified charger is reachable.`;
    }
    return next ? `${next.name} is a verified option again.` : `Status changed to ${state.status}.`;
  }

  function transition(rec: VehicleRecord, state: VehicleState): IncidentEvent[] {
    const stationId = state.recommendation?.stationId ?? null;
    const stationName = state.recommendation?.name ?? null;
    const open = rec.incident;
    if (!open) {
      if (!needsIntervention(state.status)) return [];
      rec.incident = { id: `inc-${state.vehicleId}-${state.evaluatedAt}`, status: state.status, stationId, stationName };
      const reason = `${state.consumptionSource === "observed" ? "Observed" : "Baseline"} consumption of ${state.consumptionKwhPerKm} kWh/km leaves the route ${Math.abs(state.marginKwh)} kWh short of the reserve.`;
      return [incidentEvent("opened", rec.incident.id, state, reason)];
    }
    if (state.status === "OK" || state.status === "CHARGING") {
      rec.incident = null;
      const reason = state.status === "CHARGING" ? "Vehicle started charging." : `Margin recovered to +${state.marginKwh} kWh.`;
      return [incidentEvent("resolved", open.id, state, reason)];
    }
    if (state.status !== open.status || stationId !== open.stationId) {
      const reason = replanReason(open, state);
      open.status = state.status;
      open.stationId = stationId;
      open.stationName = stationName;
      return [incidentEvent("updated", open.id, state, reason)];
    }
    return [];
  }

  function evaluateAndEmit(rec: VehicleRecord, now: number, sourceEventId: string): OutputEvent[] {
    const state = evaluate(rec, now, sourceEventId);
    const incidents = transition(rec, state);
    state.incidentId = rec.incident?.id ?? null;
    rec.state = state;
    return [state, ...incidents];
  }

  function onTelemetry(e: TelemetryEvent, receivedAt: number): OutputEvent[] {
    let rec = vehicles.get(e.vehicleId);
    if (rec && e.ts <= rec.last.ts) return [rejected("out-of-order telemetry", e, receivedAt)];
    if (!rec) {
      rec = { last: e, samples: [], state: null, incident: null };
      vehicles.set(e.vehicleId, rec);
    } else {
      rec.last = e;
    }
    const energyKwh = (e.socPct / 100) * e.usableKwh;
    const previous = rec.samples.at(-1);
    // Charging or any energy gain invalidates the consumption window.
    if (e.charging || (previous && energyKwh > previous.energyKwh + 0.01)) rec.samples = [];
    if (!e.charging) {
      rec.samples.push({ odometerKm: e.odometerKm, energyKwh });
      const samples = rec.samples;
      while (samples.length > 2 && e.odometerKm - samples[1].odometerKm >= config.windowKm) samples.shift();
    }
    return evaluateAndEmit(rec, e.ts, e.eventId);
  }

  function onCharger(e: ChargerStatusEvent, receivedAt: number): OutputEvent[] {
    const previous = stations.get(e.stationId);
    if (previous && e.ts < previous.ts) return [rejected("out-of-order charger status", e, receivedAt)];
    stations.set(e.stationId, e);
    const out: OutputEvent[] = [];
    for (const rec of vehicles.values()) {
      // Only vehicles that currently depend on a charger choice are re-planned.
      if (rec.state && needsIntervention(rec.state.status)) out.push(...evaluateAndEmit(rec, e.ts, e.eventId));
    }
    return out;
  }

  return {
    process(raw, receivedAt = Date.now()) {
      const result = validateEvent(raw);
      if (!result.ok) return [rejected(result.reason, raw, receivedAt)];
      const e = result.event;
      if (!firstDelivery(e.eventId)) return [];
      return e.kind === "telemetry" ? onTelemetry(e, receivedAt) : onCharger(e, receivedAt);
    },
    tick(now) {
      const out: OutputEvent[] = [];
      for (const rec of vehicles.values()) {
        if (rec.state && rec.state.status !== "STALE" && now - rec.last.ts > config.telemetryStaleMs) {
          out.push(...evaluateAndEmit(rec, now, `tick-${now}`));
        }
      }
      return out;
    },
    snapshot() {
      return [...vehicles.values()].flatMap((rec) => (rec.state ? [rec.state] : []));
    },
  };
}
