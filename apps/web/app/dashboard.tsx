"use client";

import { useEffect, useMemo, useState } from "react";
import type { Decision, FeedEvent, FeedSnapshot, FeedStatus, Incident, Rejected } from "@/lib/feed";

const STATUS_STYLE: Record<string, { label: string; badge: string; ring: string; rank: number }> = {
  NO_FEASIBLE_OPTION: { label: "No feasible option", badge: "bg-red-600 text-white", ring: "ring-red-500", rank: 0 },
  AT_RISK: { label: "Intervention needed", badge: "bg-amber-500 text-black", ring: "ring-amber-400", rank: 1 },
  STALE: { label: "Telemetry lost", badge: "bg-zinc-500 text-white", ring: "ring-zinc-400", rank: 2 },
  CHARGING: { label: "Charging", badge: "bg-sky-600 text-white", ring: "ring-sky-400", rank: 3 },
  OK: { label: "Feasible", badge: "bg-emerald-600 text-white", ring: "ring-emerald-500/40", rank: 4 },
};

const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour12: false });

function median(values: number[]) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function EnergyBar({ v }: { v: Decision }) {
  const scale = Math.max(v.availableKwh, v.requiredKwh + v.reserveKwh, 1);
  const pct = (x: number) => `${Math.min(100, (x / scale) * 100)}%`;
  return (
    <div className="space-y-1">
      <div className="h-2.5 w-full rounded bg-zinc-200 dark:bg-zinc-800 overflow-hidden" title="Available energy">
        <div className="h-full bg-sky-500" style={{ width: pct(v.availableKwh) }} />
      </div>
      <div className="flex h-2.5 w-full rounded bg-zinc-200 dark:bg-zinc-800 overflow-hidden" title="Needed: route + reserve">
        <div className="h-full bg-zinc-500" style={{ width: pct(v.requiredKwh) }} />
        <div className="h-full bg-zinc-400/60" style={{ width: pct(v.reserveKwh) }} />
      </div>
      <div className="flex justify-between text-[11px] text-zinc-500">
        <span>available {v.availableKwh} kWh</span>
        <span>
          needed {v.requiredKwh} + reserve {v.reserveKwh} kWh
        </span>
      </div>
    </div>
  );
}

function VehicleCard({ v }: { v: Decision }) {
  const style = STATUS_STYLE[v.status] ?? STATUS_STYLE.OK;
  return (
    <article className={`rounded-xl bg-white dark:bg-zinc-900 p-4 ring-2 ${style.ring} space-y-3`}>
      <header className="flex items-center justify-between">
        <h3 className="font-mono text-lg font-semibold">{v.vehicleId}</h3>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${style.badge}`}>{style.label}</span>
      </header>
      <p className="text-sm leading-snug">{v.summary}</p>
      <dl className="grid grid-cols-4 gap-2 text-center">
        {[
          ["SOC", `${v.socPct}%`],
          ["Margin", `${v.marginKwh > 0 ? "+" : ""}${v.marginKwh} kWh`],
          ["Route left", `${v.remainingRouteKm} km`],
          [v.consumptionSource === "observed" ? "Observed" : "Baseline", `${v.consumptionKwhPerKm} kWh/km`],
        ].map(([k, val]) => (
          <div key={k} className="rounded bg-zinc-100 dark:bg-zinc-800 p-1.5">
            <dt className="text-[10px] uppercase tracking-wide text-zinc-500">{k}</dt>
            <dd className={`font-mono text-sm ${k === "Margin" && v.marginKwh < 0 ? "text-red-600 dark:text-red-400" : ""}`}>{val}</dd>
          </div>
        ))}
      </dl>
      <EnergyBar v={v} />
      {v.stations.length > 0 && (
        <div className="space-y-1">
          <p className="text-[11px] uppercase tracking-wide text-zinc-500">Chargers evaluated</p>
          <ul className="space-y-1 text-xs">
            {v.stations.map((s) => (
              <li
                key={s.stationId}
                className={`flex justify-between gap-2 rounded px-2 py-1 ${
                  s.stationId === v.recommendation?.stationId
                    ? "bg-emerald-100 dark:bg-emerald-950 font-semibold"
                    : "bg-zinc-100 dark:bg-zinc-800 text-zinc-500"
                }`}
              >
                <span>
                  {s.stationId === v.recommendation?.stationId ? "→ " : s.feasible ? "" : "✕ "}
                  {s.name}
                </span>
                <span className="text-right">
                  {s.distanceKm} km · arrive {s.arrivalSocPct}%{s.reasons.length > 0 && ` · ${s.reasons.join(", ")}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <footer className="flex justify-between text-[11px] text-zinc-500 font-mono">
        <span>event {v.sourceEventId}</span>
        <span>telemetry {time(v.telemetryTs)}</span>
      </footer>
    </article>
  );
}

const ACTION_STYLE: Record<string, string> = {
  opened: "text-red-600 dark:text-red-400",
  updated: "text-amber-600 dark:text-amber-400",
  resolved: "text-emerald-600 dark:text-emerald-400",
};

export default function Dashboard() {
  const [vehicles, setVehicles] = useState<Record<string, Decision>>({});
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [rejected, setRejected] = useState<Rejected[]>([]);
  const [status, setStatus] = useState<FeedStatus | null>(null);
  const [latencies, setLatencies] = useState<number[]>([]);
  const [streamOpen, setStreamOpen] = useState(false);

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
        setStatus(e.status);
      } else if (e.type === "vehicle") {
        setVehicles((prev) => ({ ...prev, [e.data.vehicleId]: e.data }));
        // Source event time (simulator) to arrival at the app server, through Condense.
        if (e.data.sourceEventId.startsWith(e.data.vehicleId)) {
          setLatencies((prev) => [...prev.slice(-39), e.data.receivedAt - e.data.evaluatedAt]);
        }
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
    () =>
      Object.values(vehicles).sort(
        (a, b) => (STATUS_STYLE[a.status]?.rank ?? 9) - (STATUS_STYLE[b.status]?.rank ?? 9) || a.vehicleId.localeCompare(b.vehicleId),
      ),
    [vehicles],
  );
  const p50 = median(latencies);
  const needAction = sorted.filter((v) => v.status === "AT_RISK" || v.status === "NO_FEASIBLE_OPTION").length;
  const live = streamOpen && status?.connected;

  return (
    <div className="min-h-full bg-zinc-100 dark:bg-black text-zinc-900 dark:text-zinc-100">
      <header className="border-b border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-6 py-4 flex flex-wrap items-center gap-4 justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">ChargeRescue</h1>
          <p className="text-sm text-zinc-500">Can each EV finish its deliveries? If not, which charger is still a verified option?</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-full bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200 px-2.5 py-1 font-semibold">
            Simulated fleet data
          </span>
          <span className={`rounded-full px-2.5 py-1 font-semibold ${live ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200" : "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200"}`}>
            {live ? "● Live from Condense" : "○ Not connected"}
          </span>
          <span className="rounded-full bg-zinc-100 dark:bg-zinc-800 px-2.5 py-1 font-mono">
            source→app p50 {p50 === null ? "–" : `${p50} ms`}
          </span>
          <span className="rounded-full bg-zinc-100 dark:bg-zinc-800 px-2.5 py-1">
            {needAction} need action · {sorted.length} vehicles
          </span>
        </div>
      </header>

      {status?.error && (
        <div className="mx-6 mt-4 rounded bg-red-100 dark:bg-red-950 px-4 py-2 text-sm text-red-800 dark:text-red-200">
          Kafka consumer error: {status.error}
        </div>
      )}

      <main className="grid gap-6 p-6 lg:grid-cols-[1fr_360px]">
        <section className="grid gap-4 md:grid-cols-2 content-start">
          {sorted.length === 0 && (
            <p className="text-zinc-500 text-sm">Waiting for decisions on {status?.topics[0] ?? "the decisions topic"}… Start the simulator.</p>
          )}
          {sorted.map((v) => (
            <VehicleCard key={v.vehicleId} v={v} />
          ))}
        </section>

        <aside className="space-y-6">
          <section className="rounded-xl bg-white dark:bg-zinc-900 p-4 space-y-3">
            <h2 className="font-semibold">Incident timeline</h2>
            {incidents.length === 0 && <p className="text-sm text-zinc-500">No incidents yet.</p>}
            <ol className="space-y-3">
              {incidents.map((i) => (
                <li key={`${i.incidentId}-${i.evaluatedAt}-${i.action}`} className="text-sm border-l-2 border-zinc-300 dark:border-zinc-700 pl-3">
                  <div className="flex justify-between font-mono text-xs">
                    <span className={`font-semibold uppercase ${ACTION_STYLE[i.action]}`}>
                      {i.action} · {i.vehicleId}
                    </span>
                    <span className="text-zinc-500">{time(i.evaluatedAt)}</span>
                  </div>
                  <p className="leading-snug">{i.summary}</p>
                </li>
              ))}
            </ol>
          </section>
          <section className="rounded-xl bg-white dark:bg-zinc-900 p-4 space-y-2">
            <h2 className="font-semibold">Rejected events (DLQ)</h2>
            {rejected.length === 0 && <p className="text-sm text-zinc-500">None.</p>}
            <ul className="space-y-1 text-xs font-mono">
              {rejected.map((r, idx) => (
                <li key={`${r.receivedAt}-${idx}`} className="text-zinc-600 dark:text-zinc-400">
                  {time(r.receivedAt)} · {r.reason}
                </li>
              ))}
            </ul>
          </section>
          <p className="text-[11px] text-zinc-500 leading-relaxed">
            Decisions are computed by the ChargeRescue transform running on Condense; this page only renders the{" "}
            <span className="font-mono">{status?.topics.join(" + ") ?? "output"}</span> topics. Energy model is a simplified
            estimate (rolling observed kWh/km, straight-line distance × 1.3). Recommendations are advisory: no vehicle or
            charger is controlled.
          </p>
        </aside>
      </main>
    </div>
  );
}
