"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Charger, Decision, FeedEvent, FeedSnapshot, FeedStatus, Incident, Rejected } from "@/lib/feed";

type Tone = "ok" | "warn" | "crit" | "info" | "idle";

const TONE: Record<Tone, { text: string; dot: string; chip: string; fill: string; accent: string }> = {
  ok: { text: "text-emerald-400", dot: "bg-emerald-400", chip: "bg-emerald-500/10 text-emerald-300 ring-emerald-500/25", fill: "bg-emerald-500", accent: "bg-emerald-500/70" },
  warn: { text: "text-amber-400", dot: "bg-amber-400", chip: "bg-amber-500/10 text-amber-300 ring-amber-500/30", fill: "bg-amber-500", accent: "bg-amber-500" },
  crit: { text: "text-red-400", dot: "bg-red-400", chip: "bg-red-500/10 text-red-300 ring-red-500/30", fill: "bg-red-500", accent: "bg-red-500" },
  info: { text: "text-sky-400", dot: "bg-sky-400", chip: "bg-sky-500/10 text-sky-300 ring-sky-500/25", fill: "bg-sky-500", accent: "bg-sky-500/70" },
  idle: { text: "text-zinc-400", dot: "bg-zinc-500", chip: "bg-zinc-500/10 text-zinc-300 ring-zinc-500/25", fill: "bg-zinc-500", accent: "bg-zinc-600" },
};

const RANK: Record<string, number> = { NO_FEASIBLE_OPTION: 0, AT_RISK: 1, STALE: 2, CHARGING: 3, OK: 4 };

const isIntervention = (status: string) => status === "AT_RISK" || status === "NO_FEASIBLE_OPTION";
// The pipeline reports a vehicle with nothing left to drive as OK with 0 km remaining.
const isRouteComplete = (v: Decision) => v.status === "OK" && v.remainingRouteKm === 0;

function statusView(v: Decision): { label: string; tone: Tone } {
  if (isRouteComplete(v)) return { label: "Route completed", tone: "idle" };
  switch (v.status) {
    case "OK":
      return { label: "Feasible", tone: "ok" };
    case "AT_RISK":
      return { label: "Intervention needed", tone: "warn" };
    case "NO_FEASIBLE_OPTION":
      return { label: "No verified charger", tone: "crit" };
    case "CHARGING":
      return { label: "Charging", tone: "info" };
    case "STALE":
      return { label: "Telemetry lost", tone: "idle" };
    default:
      return { label: v.status, tone: "idle" };
  }
}

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour12: false });
const signed = (n: number) => `${n > 0 ? "+" : ""}${n}`;

function median(values: number[]) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

interface Point {
  margin: number;
  soc: number;
  lat: number;
  lon: number;
}

const HISTORY = 90;

/** Scenario run id embedded in simulator event ids (`EV-02-<run>-<seq>`); a new run restarts the trend. */
function runOf(v: Decision) {
  if (!v.sourceEventId.startsWith(v.vehicleId)) return null;
  const parts = v.sourceEventId.split("-");
  return parts.length >= 2 ? parts[parts.length - 2] : null;
}

function Sparkline({ values, tone, zero = false }: { values: number[]; tone: Tone; zero?: boolean }) {
  if (values.length < 2) return <div className="h-8" />;
  const w = 200;
  const h = 32;
  const min = Math.min(...values, ...(zero ? [0] : []));
  const max = Math.max(...values, ...(zero ? [0] : []));
  const span = max - min || 1;
  const x = (i: number) => (i / (values.length - 1)) * w;
  const y = (v: number) => h - 3 - ((v - min) / span) * (h - 6);
  const d = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="h-8 w-full" aria-hidden>
      {zero && min < 0 && max > 0 && (
        <line x1={0} x2={w} y1={y(0)} y2={y(0)} stroke="currentColor" strokeDasharray="3 3" strokeWidth={1} vectorEffect="non-scaling-stroke" className="text-zinc-600" />
      )}
      <path d={d} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinejoin="round" vectorEffect="non-scaling-stroke" className={TONE[tone].text} />
    </svg>
  );
}

function Trends({ points }: { points: Point[] }) {
  if (points.length < 2) return null;
  const margins = points.map((p) => p.margin);
  const socs = points.map((p) => p.soc);
  const marginTone: Tone = margins[margins.length - 1] < 0 ? "warn" : "ok";
  return (
    <div className="grid grid-cols-2 gap-4">
      <div>
        <div className="flex justify-between text-[11px] text-zinc-500">
          <span>Margin trend</span>
          <span className="font-mono">
            {signed(margins[0])} → {signed(margins[margins.length - 1])} kWh
          </span>
        </div>
        <Sparkline values={margins} tone={marginTone} zero />
      </div>
      <div>
        <div className="flex justify-between text-[11px] text-zinc-500">
          <span>SOC trend</span>
          <span className="font-mono">
            {socs[0]}% → {socs[socs.length - 1]}%
          </span>
        </div>
        <Sparkline values={socs} tone="info" />
      </div>
    </div>
  );
}

function Chip({ tone, children }: { tone: Tone; children: React.ReactNode }) {
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${TONE[tone].chip}`}>{children}</span>;
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: Tone }) {
  return (
    <div>
      <dt className="text-[11px] uppercase tracking-wide text-zinc-500">{label}</dt>
      <dd className={`mt-0.5 font-mono text-lg font-semibold tabular-nums ${tone ? TONE[tone].text : "text-zinc-100"}`}>{value}</dd>
    </div>
  );
}

/** Fill = energy available. Tick = energy needed (route + reserve). Fill short of the tick means a shortfall. */
function EnergyBar({ v }: { v: Decision }) {
  const needed = v.requiredKwh + v.reserveKwh;
  const scale = Math.max(v.availableKwh, needed, 1) * 1.05;
  const pct = (x: number) => `${Math.min(100, (x / scale) * 100)}%`;
  const short = v.marginKwh < 0;
  return (
    <div>
      <div className="relative h-2 rounded-full bg-zinc-800">
        <div className={`h-full rounded-full ${short ? TONE.warn.fill : TONE.ok.fill}`} style={{ width: pct(v.availableKwh) }} />
        <div className="absolute -top-1 h-4 w-0.5 rounded bg-zinc-200" style={{ left: pct(needed) }} title="Energy needed: route + reserve" />
      </div>
      <div className="mt-1.5 flex justify-between text-[11px] text-zinc-500">
        <span>Available {v.availableKwh} kWh</span>
        <span>
          Needed {needed.toFixed(1)} kWh <span className="text-zinc-600">(route {v.requiredKwh} + reserve {v.reserveKwh})</span>
        </span>
      </div>
    </div>
  );
}

function Footer({ v }: { v: Decision }) {
  return (
    <footer className="flex flex-wrap justify-between gap-x-3 font-mono text-[11px] text-zinc-600">
      <span>event {v.sourceEventId}</span>
      <span>telemetry {time(v.telemetryTs)}</span>
    </footer>
  );
}

function Accent({ tone }: { tone: Tone }) {
  return <span className={`absolute inset-y-0 left-0 w-1 rounded-l-xl ${TONE[tone].accent}`} aria-hidden />;
}

function FeasibleCard({ v, trend }: { v: Decision; trend: Point[] }) {
  const { label, tone } = statusView(v);
  const complete = isRouteComplete(v);
  return (
    <article className="relative space-y-4 rounded-xl bg-zinc-900 p-4 pl-5 ring-1 ring-white/5">
      <Accent tone={tone} />
      <header className="flex items-center justify-between">
        <h3 className="font-mono text-base font-semibold">{v.vehicleId}</h3>
        <Chip tone={tone}>
          <span className={`size-1.5 rounded-full ${TONE[tone].dot}`} />
          {label}
        </Chip>
      </header>
      <dl className="grid grid-cols-3 gap-3">
        <Stat label="SOC" value={`${v.socPct}%`} />
        <Stat label="Margin" value={complete ? "–" : `${signed(v.marginKwh)} kWh`} tone={complete ? undefined : v.marginKwh < 0 ? "warn" : "ok"} />
        <Stat label="Route left" value={complete ? "Done" : `${v.remainingRouteKm} km`} />
      </dl>
      {complete ? (
        <p className="text-sm text-zinc-400">Delivered the full route with {v.availableKwh} kWh remaining.</p>
      ) : v.status === "CHARGING" || v.status === "STALE" ? (
        <p className="text-sm text-zinc-300">{v.summary}</p>
      ) : (
        <EnergyBar v={v} />
      )}
      {!complete && <Trends points={trend} />}
      <div className="flex items-center justify-between text-xs text-zinc-500">
        <span>
          {v.consumptionSource === "observed" ? "Observed" : "Baseline"} consumption{" "}
          <span className="font-mono text-zinc-300">{v.consumptionKwhPerKm} kWh/km</span>
        </span>
      </div>
      <Footer v={v} />
    </article>
  );
}

function InterventionCard({ v, trend }: { v: Decision; trend: Point[] }) {
  const { label, tone } = statusView(v);
  const rec = v.recommendation;
  const recStation = rec ? v.stations.find((s) => s.stationId === rec.stationId) : undefined;
  const alternatives = v.stations.filter((s) => s.stationId !== rec?.stationId);
  const shortfall = Math.abs(Math.min(v.marginKwh, 0));

  return (
    <article className={`relative col-span-full rounded-xl bg-zinc-900 p-5 pl-6 ring-1 ${tone === "crit" ? "ring-red-500/40" : "ring-amber-500/40"}`}>
      <Accent tone={tone} />
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h3 className="font-mono text-xl font-semibold">{v.vehicleId}</h3>
          <Chip tone={tone}>
            <span className={`size-1.5 rounded-full ${TONE[tone].dot}`} />
            {label}
          </Chip>
        </div>
        {v.incidentId && <span className="font-mono text-[11px] text-zinc-500">{v.incidentId}</span>}
      </header>

      <div className="mt-4 grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="space-y-4">
          <div>
            <p className="text-[11px] uppercase tracking-wide text-zinc-500">Energy shortfall</p>
            <p className={`font-mono text-4xl font-semibold tabular-nums ${TONE[tone].text}`}>
              {shortfall.toFixed(1)}
              <span className="ml-1 text-lg font-medium text-zinc-400">kWh</span>
            </p>
            <p className="mt-1 text-sm text-zinc-400">
              to finish {v.remainingRouteKm} km with a {v.reserveKwh} kWh reserve
            </p>
          </div>
          <dl className="grid grid-cols-3 gap-3">
            <Stat label="SOC" value={`${v.socPct}%`} />
            <Stat label="Route left" value={`${v.remainingRouteKm} km`} />
            <Stat label={v.consumptionSource === "observed" ? "Observed" : "Baseline"} value={`${v.consumptionKwhPerKm}`} />
          </dl>
          <p className="-mt-2 text-[11px] text-zinc-500">Consumption in kWh/km</p>
          <EnergyBar v={v} />
          <Trends points={trend} />
        </div>

        {rec ? (
          <section className="rounded-lg bg-emerald-500/[0.06] p-4 ring-1 ring-emerald-500/30">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[11px] font-medium uppercase tracking-wide text-emerald-400">Recommended charger</p>
              <Chip tone="ok">✓ Verified</Chip>
            </div>
            <p className="mt-1 text-xl font-semibold text-zinc-50">{rec.name}</p>
            <dl className="mt-3 grid grid-cols-3 gap-3">
              <Stat label="Distance" value={`${rec.distanceKm} km`} />
              <Stat label="Arrive at" value={`${rec.arrivalSocPct}%`} />
              <Stat label="Power" value={`${rec.powerKw} kW`} />
            </dl>
            <p className="mt-3 text-xs leading-relaxed text-zinc-400">
              Compatible connector, reported available{recStation ? ` ${Math.round(recStation.statusAgeMs / 1000)} s ago` : ""}, and reachable with the reserve intact. Nearest of the
              verified options.
            </p>
            {v.decisionWindow && (
              <div className="mt-3 rounded-md bg-black/25 px-3 py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-[11px] uppercase tracking-wide text-zinc-500">Decision window</span>
                  <span className="font-mono text-base font-semibold text-amber-300">
                    {v.decisionWindow.minutes !== null ? `~${v.decisionWindow.minutes} min` : "vehicle stopped"}
                    <span className="ml-2 text-xs font-normal text-zinc-400">{v.decisionWindow.bufferKm} km of buffer</span>
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-zinc-500">
                  Driving left before no verified charger is reachable with the reserve, at current speed and consumption (simulated time).
                </p>
              </div>
            )}
          </section>
        ) : (
          <section className="rounded-lg bg-red-500/[0.07] p-4 ring-1 ring-red-500/30">
            <p className="text-[11px] font-medium uppercase tracking-wide text-red-400">Recommended charger</p>
            <p className="mt-1 text-xl font-semibold text-red-300">No verified reachable charger</p>
            <p className="mt-2 text-sm text-zinc-300">{v.summary}</p>
          </section>
        )}
      </div>

      {alternatives.length > 0 && (
        <div className="mt-4">
          <p className="mb-1.5 text-[11px] uppercase tracking-wide text-zinc-500">Other chargers evaluated</p>
          <ul className="divide-y divide-white/5 rounded-lg bg-black/20 text-xs">
            {alternatives.map((s) => (
              <li key={s.stationId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 py-2">
                <span className="text-zinc-400">{s.name}</span>
                <span className="flex flex-wrap items-center gap-2 text-zinc-500">
                  <span className="font-mono">
                    {s.distanceKm} km · arrive {s.arrivalSocPct}%
                  </span>
                  {s.reasons.length > 0 ? (
                    s.reasons.map((r) => (
                      <span key={r} className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">
                        {r}
                      </span>
                    ))
                  ) : (
                    <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-zinc-300">verified, farther</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-4">
        <Footer v={v} />
      </div>
    </article>
  );
}

const ACTION: Record<string, { label: string; tone: Tone }> = {
  opened: { label: "Opened", tone: "warn" },
  updated: { label: "Updated", tone: "info" },
  resolved: { label: "Resolved", tone: "ok" },
};

function incidentLine(i: Incident) {
  if (i.action === "resolved") return "Recovered. Vehicle is charging.";
  if (i.status === "NO_FEASIBLE_OPTION") return `No verified charger. Short by ${Math.abs(i.marginKwh)} kWh.`;
  return i.recommendation
    ? `Go to ${i.recommendation.name} (${i.recommendation.distanceKm} km). Short by ${Math.abs(i.marginKwh)} kWh.`
    : i.summary;
}

function Timeline({ incidents }: { incidents: Incident[] }) {
  return (
    <section className="rounded-xl bg-zinc-900 p-4 ring-1 ring-white/5">
      <h2 className="mb-3 text-sm font-semibold">Incident timeline</h2>
      {incidents.length === 0 && <p className="text-sm text-zinc-500">No incidents yet.</p>}
      <ol className="space-y-3">
        {incidents.slice(0, 12).map((i) => {
          const a = ACTION[i.action] ?? ACTION.updated;
          return (
            <li key={`${i.incidentId}-${i.evaluatedAt}-${i.action}`} className="flex gap-3">
              <span className={`mt-1.5 size-2 shrink-0 rounded-full ${TONE[a.tone].dot}`} />
              <div className="min-w-0 flex-1">
                <p className="text-sm leading-snug text-zinc-200">
                  <span className={`mr-1.5 text-xs font-semibold uppercase ${TONE[a.tone].text}`}>{a.label}</span>
                  {incidentLine(i)}
                </p>
                {i.reason && i.action !== "resolved" && <p className="mt-0.5 text-xs leading-snug text-zinc-400">Why: {i.reason}</p>}
                <p className="mt-0.5 font-mono text-[11px] text-zinc-500">
                  {i.vehicleId} · {time(i.evaluatedAt)}
                </p>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function RejectedPanel({ rejected }: { rejected: Rejected[] }) {
  return (
    <section className="rounded-xl bg-zinc-900 p-4 ring-1 ring-white/5">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-sm font-semibold">Rejected events (DLQ)</h2>
        <span className="font-mono text-xs text-zinc-500">{rejected.length}</span>
      </div>
      <p className="mb-2 text-[11px] text-zinc-500">Malformed input stopped by validation. These never reach the decision engine.</p>
      {rejected.length === 0 && <p className="text-sm text-zinc-500">None.</p>}
      <ul className="space-y-1.5 text-xs">
        {rejected.slice(0, 6).map((r, idx) => (
          <li key={`${r.receivedAt}-${idx}`} className="flex gap-2 rounded bg-black/20 px-2 py-1.5">
            <span className="font-mono text-zinc-500">{time(r.receivedAt)}</span>
            <span className="text-zinc-300">{r.reason}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function urgency(v: Decision) {
  return v.status === "NO_FEASIBLE_OPTION" ? -1 : (v.decisionWindow?.minutes ?? Number.MAX_SAFE_INTEGER);
}

function ActionBanner({ vehicles }: { vehicles: Decision[] }) {
  if (vehicles.length === 0) return null;
  const urgent = vehicles.filter((v) => isIntervention(v.status)).sort((a, b) => urgency(a) - urgency(b));
  if (urgent.length === 0) {
    return (
      <div className="flex items-center gap-3 rounded-xl bg-emerald-500/[0.05] px-4 py-3 ring-1 ring-emerald-500/20">
        <span className="size-2 rounded-full bg-emerald-400" />
        <p className="text-sm text-zinc-300">No action needed. Every reporting vehicle can finish its route with the reserve intact.</p>
      </div>
    );
  }
  const v = urgent[0];
  const crit = v.status === "NO_FEASIBLE_OPTION";
  const rec = v.recommendation;
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl px-4 py-3 ring-1 ${crit ? "bg-red-500/[0.07] ring-red-500/35" : "bg-amber-500/[0.07] ring-amber-500/35"}`}>
      <span className={`text-[11px] font-semibold uppercase tracking-wide ${crit ? "text-red-400" : "text-amber-400"}`}>Next action</span>
      <p className="min-w-0 flex-1 text-base text-zinc-100">
        <span className="mr-2 font-mono font-semibold">{v.vehicleId}</span>
        {crit || !rec ? (
          <>No verified reachable charger. Contact the driver now.</>
        ) : (
          <>
            Send to <span className="font-semibold">{rec.name}</span>
            <span className="text-zinc-400">
              {" "}
              · {rec.distanceKm} km · arrives at {rec.arrivalSocPct}% SOC
            </span>
          </>
        )}
      </p>
      {!crit && v.decisionWindow?.minutes != null && <Chip tone="warn">Act within ~{v.decisionWindow.minutes} min</Chip>}
      {urgent.length > 1 && <span className="text-xs text-zinc-400">+{urgent.length - 1} more need action</span>}
    </div>
  );
}

const MAP_W = 640;
const MAP_H = 280;

function FleetMap({ vehicles, chargers, history }: { vehicles: Decision[]; chargers: Charger[]; history: Record<string, Point[]> }) {
  const trails = vehicles.map((v) => history[v.vehicleId] ?? []);
  const points = [
    ...vehicles.map((v) => [v.lat, v.lon]),
    ...chargers.map((c) => [c.lat, c.lon]),
    ...trails.flat().map((p) => [p.lat, p.lon]),
  ];
  if (points.length === 0) return null;

  const midLat = points.reduce((s, p) => s + p[0], 0) / points.length;
  const kx = Math.cos((midLat * Math.PI) / 180);
  const xs = points.map((p) => p[1] * kx);
  const ys = points.map((p) => p[0]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const scale = Math.min((MAP_W - 80) / Math.max(maxX - minX, 1e-4), (MAP_H - 60) / Math.max(maxY - minY, 1e-4));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const px = (lat: number, lon: number) => [MAP_W / 2 + (lon * kx - cx) * scale, MAP_H / 2 - (lat - cy) * scale] as const;

  const newest = Math.max(0, ...vehicles.map((v) => v.receivedAt), ...chargers.map((c) => c.receivedAt));
  const chargerTone = (c: Charger): Tone => (newest - c.receivedAt > 20_000 ? "idle" : c.available ? "ok" : "crit");
  const byId = new Map(chargers.map((c) => [c.stationId, c]));

  return (
    <section className="col-span-full rounded-xl bg-zinc-900 p-4 ring-1 ring-white/5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Fleet map</h2>
        <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-500">
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-emerald-400" />Feasible</span>
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-amber-400" />Intervention</span>
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm bg-emerald-500" />Charger available</span>
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-sm bg-red-500" />Charger unavailable</span>
          <span className="flex items-center gap-1.5"><span className="h-px w-4 border-t border-dashed border-emerald-400" />Recommended</span>
        </div>
      </div>
      <svg viewBox={`0 0 ${MAP_W} ${MAP_H}`} className="h-[260px] w-full rounded-lg bg-black/25" role="img" aria-label="Positions of vehicles and chargers">
        <defs>
          <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">
            <path d="M 32 0 L 0 0 0 32" fill="none" stroke="rgba(255,255,255,0.035)" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width={MAP_W} height={MAP_H} fill="url(#grid)" />
        {vehicles.map((v, i) =>
          trails[i].length > 1 ? (
            <polyline
              key={`trail-${v.vehicleId}`}
              points={trails[i].map((p) => px(p.lat, p.lon).join(",")).join(" ")}
              fill="none"
              stroke="rgba(161,161,170,0.35)"
              strokeWidth={1.5}
            />
          ) : null,
        )}
        {vehicles.map((v) => {
          const target = v.recommendation ? byId.get(v.recommendation.stationId) : undefined;
          if (!target) return null;
          const [x1, y1] = px(v.lat, v.lon);
          const [x2, y2] = px(target.lat, target.lon);
          return <line key={`rec-${v.vehicleId}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#34d399" strokeWidth={1.5} strokeDasharray="5 4" />;
        })}
        {chargers.map((c) => {
          const [x, y] = px(c.lat, c.lon);
          const tone = chargerTone(c);
          const fill = tone === "ok" ? "#10b981" : tone === "crit" ? "#ef4444" : "#71717a";
          return (
            <g key={c.stationId}>
              <rect x={x - 6} y={y - 6} width={12} height={12} rx={2.5} fill={fill} />
              <text x={x - 10} y={y + 4} fontSize={11} fill="#a1a1aa" textAnchor="end">
                {c.name.split(" · ")[0]}
              </text>
            </g>
          );
        })}
        {vehicles.map((v) => {
          const [x, y] = px(v.lat, v.lon);
          const { tone } = statusView(v);
          const fill = { ok: "#34d399", warn: "#fbbf24", crit: "#f87171", info: "#38bdf8", idle: "#a1a1aa" }[tone];
          return (
            <g key={v.vehicleId}>
              {isIntervention(v.status) && <circle cx={x} cy={y} r={11} fill="none" stroke={fill} strokeOpacity={0.45} strokeWidth={2} />}
              <circle cx={x} cy={y} r={6} fill={fill} stroke="#0b0e13" strokeWidth={2} />
              <text x={x + 10} y={y - 8} fontSize={11} fontWeight={600} fill="#e4e4e7" fontFamily="var(--font-geist-mono), monospace">
                {v.vehicleId}
              </text>
            </g>
          );
        })}
      </svg>
      <p className="mt-1.5 text-[11px] text-zinc-600">Synthetic positions. Charger markers show the latest reported status from the charger feed.</p>
    </section>
  );
}

function SummaryTile({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: Tone }) {
  return (
    <div className="rounded-xl bg-zinc-900 px-4 py-3 ring-1 ring-white/5">
      <p className="text-[11px] uppercase tracking-wide text-zinc-500">{label}</p>
      <p className={`mt-0.5 font-mono text-2xl font-semibold tabular-nums ${tone ? TONE[tone].text : "text-zinc-100"}`}>{value}</p>
      {sub && <p className="truncate text-[11px] text-zinc-500">{sub}</p>}
    </div>
  );
}

export default function Dashboard() {
  const [vehicles, setVehicles] = useState<Record<string, Decision>>({});
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [rejected, setRejected] = useState<Rejected[]>([]);
  const [status, setStatus] = useState<FeedStatus | null>(null);
  const [latencies, setLatencies] = useState<number[]>([]);
  const [streamOpen, setStreamOpen] = useState(false);
  const [chargers, setChargers] = useState<Record<string, Charger>>({});
  const [history, setHistory] = useState<Record<string, Point[]>>({});
  const runs = useRef<Record<string, string>>({});

  useEffect(() => {
    const source = new EventSource("/api/stream");
    source.onopen = () => setStreamOpen(true);
    source.onerror = () => setStreamOpen(false);
    source.onmessage = (msg) => {
      const e = JSON.parse(msg.data) as FeedEvent | ({ type: "snapshot" } & FeedSnapshot);
      if (e.type === "snapshot") {
        setVehicles(Object.fromEntries(e.vehicles.map((v) => [v.vehicleId, v])));
        setIncidents(e.incidents);
        setRejected(e.rejected);
        setChargers(Object.fromEntries((e.chargers ?? []).map((c) => [c.stationId, c])));
        setStatus(e.status);
      } else if (e.type === "vehicle") {
        const v = e.data;
        setVehicles((prev) => ({ ...prev, [v.vehicleId]: v }));
        const run = runOf(v);
        if (run) {
          const point: Point = { margin: v.marginKwh, soc: v.socPct, lat: v.lat, lon: v.lon };
          const restarted = runs.current[v.vehicleId] !== undefined && runs.current[v.vehicleId] !== run;
          runs.current[v.vehicleId] = run;
          setHistory((prev) => ({ ...prev, [v.vehicleId]: [...(restarted ? [] : (prev[v.vehicleId] ?? [])), point].slice(-HISTORY) }));
        }
        // Source event time (simulator) to arrival at the app server, through Condense.
        if (v.sourceEventId.startsWith(v.vehicleId)) {
          setLatencies((prev) => [...prev.slice(-39), v.receivedAt - v.evaluatedAt]);
        }
      } else if (e.type === "charger") {
        setChargers((prev) => ({ ...prev, [e.data.stationId]: e.data }));
      } else if (e.type === "incident") {
        setIncidents((prev) => [e.data, ...prev].slice(0, 50));
      } else if (e.type === "rejected") {
        setRejected((prev) => [e.data, ...prev].slice(0, 50));
      } else if (e.type === "status") {
        setStatus(e.status);
      }
    };
    return () => source.close();
  }, []);

  const sorted = useMemo(
    () => Object.values(vehicles).sort((a, b) => (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9) || a.vehicleId.localeCompare(b.vehicleId)),
    [vehicles],
  );
  const p50 = median(latencies);
  const live = streamOpen && status?.connected;
  const needAction = sorted.filter((v) => isIntervention(v.status)).length;
  const feasible = sorted.filter((v) => v.status === "OK").length;
  const charging = sorted.filter((v) => v.status === "CHARGING").length;
  const offline = sorted.filter((v) => v.status === "STALE").length;
  const others = [charging && `${charging} charging`, offline && `${offline} offline`].filter(Boolean).join(" · ");

  return (
    <div className="min-h-full bg-[#0b0e13] text-zinc-100">
      <header className="border-b border-white/5 px-6 py-4">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">ChargeRescue</h1>
            <p className="text-sm text-zinc-400">Can each EV finish its deliveries? If not, which charger is still a verified option?</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Chip tone="idle">Simulated fleet data</Chip>
            <Chip tone={live ? "ok" : "crit"}>
              <span className={`size-1.5 rounded-full ${live ? "bg-emerald-400" : "bg-red-400"}`} />
              {live ? "Live from Condense" : "Not connected"}
            </Chip>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-7xl space-y-5 px-6 py-5">
        <ActionBanner vehicles={sorted} />
        <section className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Fleet overview">
          <SummaryTile label="Vehicles monitored" value={`${sorted.length}`} sub={others || "all reporting"} />
          <SummaryTile label="Feasible routes" value={`${feasible}`} tone="ok" sub="can finish with reserve" />
          <SummaryTile label="Need intervention" value={`${needAction}`} tone={needAction > 0 ? "warn" : undefined} sub={needAction > 0 ? "see highlighted vehicle" : "none right now"} />
          <SummaryTile label="Pipeline" value={live ? "Live" : "Offline"} tone={live ? "ok" : "crit"} sub={p50 === null ? "waiting for events" : `source → app p50 ${p50} ms`} />
        </section>

        {status?.error && <div className="rounded-lg bg-red-500/10 px-4 py-2 text-sm text-red-300 ring-1 ring-red-500/30">Kafka consumer error: {status.error}</div>}

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
          <main className="grid content-start gap-4 sm:grid-cols-2">
            {sorted.length === 0 && (
              <p className="col-span-full text-sm text-zinc-500">Waiting for decisions on {status?.topics[0] ?? "the decisions topic"}…</p>
            )}
            {sorted.filter((v) => isIntervention(v.status)).map((v) => (
              <InterventionCard key={v.vehicleId} v={v} trend={history[v.vehicleId] ?? []} />
            ))}
            <FleetMap vehicles={sorted} chargers={Object.values(chargers)} history={history} />
            {sorted.filter((v) => !isIntervention(v.status)).map((v) => (
              <FeasibleCard key={v.vehicleId} v={v} trend={history[v.vehicleId] ?? []} />
            ))}
          </main>

          <aside className="space-y-5">
            <Timeline incidents={incidents} />
            <RejectedPanel rejected={rejected} />
            <p className="px-1 text-[11px] leading-relaxed text-zinc-600">
              Decisions are computed by the ChargeRescue transform running on Condense; this page only renders the{" "}
              <span className="font-mono">{status?.topics.join(" + ") ?? "output"}</span> topics. The energy model is a simplified estimate
              (rolling observed kWh/km, straight-line distance × 1.3). Recommendations are advisory: no vehicle or charger is controlled.
            </p>
          </aside>
        </div>
      </div>
    </div>
  );
}
