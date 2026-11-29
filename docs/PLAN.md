# ChargeRescue: build plan (Configure 2026)

**Deadline: Sun 29 Nov, 11:59 PM IST.** The time the form records is what counts. Target submission by **10:30 PM** and keep the rest as buffer.

## 1. What we are building (one sentence)

A Condense pipeline that continuously decides whether each EV delivery van can finish its route with a reserve, and if not, which charger is still a *verified* reachable compatible option. A Next.js dispatcher view renders those decisions.

## 2. How each judging criterion is won

| Criterion (weight) | What earns it | Where |
|---|---|---|
| Condense (30%) | Real pipeline on the canvas: ingestion connector → **custom stateful transform** → decision + DLQ topics → **Split** utility. Live logs and metrics shown in the video | `apps/transform`, Condense UI |
| Mobility impact (25%) | Defined user (EV fleet dispatcher), concrete decision (finish / reroute / escalate), counterintuitive insight (18% SOC can finish; 45% can't) | Scenario + dashboard |
| Technical completeness (20%) | Reproducible: `npm install`, `npm test`, `npm run simulate`, `npm run web`. Deterministic scenario, DLQ, staleness, dedupe, reconnects | README |
| Innovation (15%) | Route-aware *feasibility* instead of SOC thresholds. Charger *verification* (compatibility + freshness + reachability with reserve). Continuous re-planning with explicit "no feasible option" | `packages/engine` |
| Presentation (10%) | ≤5 min video following the scenario table. Architecture diagram. Honest limitations | README, video |

Tie-breaks go to the Condense score first, so the Condense part must be the most solid part.

## 3. Pipeline design

```
simulator ──(HTTP Input connector, or direct produce)──► <p>_ev_telemetry ─┐
          └──────────────────────────────────────────► <p>_charger_status ─┤
                                                                           ▼
                                        custom transform "chargerescue" (Condense)
                                        validate → dedupe/order → rolling kWh/km →
                                        margin → charger assessment → incident lifecycle
                                              │                         │
                                              ▼                         ▼
                                    <p>_fleet_decisions             <p>_ev_dlq
                                              │
                                     Split (kind == incident) ──► <p>_fleet_incidents
                                              │
                                   Next.js dashboard (Kafka consumer → SSE)
```

Connector budget: ≤ 3 of the 10 allowed (2 HTTP inputs + optional output).

## 4. Status

Done (scaffold session):
- [x] Engine with 7 focused tests: feasibility, observed consumption, outage re-planning, charger exclusion reasons, staleness, hysteresis/resolve, invalid/duplicate/out-of-order
- [x] Transform runtime (kafkajs, retries, DLQ, staleness timer, health endpoint, graceful shutdown) + root `Dockerfile`
- [x] Deterministic scenario simulator with kafka / http / stdout sinks + instant local preview
- [x] Dashboard: output-topic consumer, SSE stream, vehicle cards, charger reasons, incident timeline, DLQ, source→app latency
- [x] README (setup, env vars, scenario, limitations, declarations), MIT LICENSE

## 5. Remaining schedule (from ~5:00 PM IST)

| Time | Task | Exit criterion |
|---|---|---|
| 5:00–5:30 | Create the GitHub repo (private is fine), push, set git identity | Commits visible on GitHub |
| 5:30–6:30 | **Condense first:** create topics; create the Application from the repo, then build, publish and deploy the transform | Transform block **Running** on the canvas; logs show `[engine] consuming …` |
| 6:30–7:00 | Run `npm run simulate` against Condense Kafka; run the dashboard locally | Dashboard shows "Live from Condense" with 4 vehicles |
| 7:00–7:45 | Swap ingestion to the **HTTP Input** connector (webhook) if it works in ≤ 30 min, else keep direct produce and say so. Add the **Split** utility | Canvas shows connector → transform → split, connected by topic lines |
| 7:45–8:30 | Dinner / buffer. Fix whatever broke | — |
| 8:30–9:00 | Polish: an architecture image (screenshot of the canvas + README diagram) | — |
| 9:00–9:45 | Record the demo video (script below), upload unlisted to YouTube or Drive | Link opens in a private window |
| 9:45–10:30 | Make the repo public, check from a private window, fill the form, submit | Receipt with commit SHA |
| 10:30–11:59 | Buffer only. Resubmitting is allowed, and the latest complete submission counts | — |

**Cut list if late (in this order):** Split utility → HTTP Input connector → dashboard polish. Never cut: the transform running on Condense, the video, and a public repo.

## 6. Demo video script (≤ 5 min)

1. **0:00–0:30 Problem.** "A dispatcher sees 45% battery and assumes it's fine. Whether a van can finish depends on its route, its real consumption, and which chargers actually work right now."
2. **0:30–1:15 Pipeline.** Condense canvas: input → `chargerescue` transform → decisions/DLQ → split. Open transform logs and metrics. Say clearly that the data is synthetic.
3. **1:15–1:45 Baseline.** Dashboard: EV-01 at 18% is feasible; EV-02 at 45% is feasible for now.
4. **1:45–2:30 Consumption rises.** EV-02 flips to Intervention needed. Show the margin math and the observed kWh/km. Mall C is closer but rejected (no CCS2).
5. **2:30–3:15 Charger outages.** Hub A goes down → Hub B. Hub B goes down → **No feasible option**. Show the incident timeline.
6. **3:15–3:45 Recovery.** Hub B is back; the driver heads there; charging; incident resolved.
7. **3:45–4:15 Robustness.** EV-04 telemetry lost → "not assumed safe". The malformed event is in the DLQ. Show the source→app latency badge.
8. **4:15–4:45 Close.** Limitations, and next steps (route-aware remaining-trip energy, charger reservations, persisted state).

## 7. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Condense build can't find the Dockerfile or needs a template layout | Start from a Condense template app, then copy in `packages/` and `apps/transform/src`. Ask in `#condense-help` early with team ID and error text |
| Condense injects different Kafka env names | Config reads aliases (`KAFKA_BOOTSTRAP_SERVERS` etc.); otherwise set our names explicitly as ENVs |
| ACL rejects topic or consumer group | Every topic and group is derived from `TOPIC_PREFIX` |
| Shared cluster hiccups | kafkajs retries; simulator skips ticks instead of queueing; transform exits non-zero to be restarted |
| Draft app deleted after 3 h idle | Commit and push often; publish a version as soon as it builds |
| Demo timing drifts | Scenario is deterministic; `npm run preview` shows the exact beats |

## 8. Submission checklist (rules §10)

- [ ] Team ID, team name, members, leader contact
- [ ] Title, short description, target user, mobility problem (copy from the README header)
- [ ] Condense pipeline link or judge-access instructions (no passwords in the form)
- [ ] Architecture diagram (README Mermaid + canvas screenshot)
- [ ] Demo video ≤ 5 min showing input events, the running Condense pipeline, the output, and the UI; simulated parts stated
- [ ] Public GitHub repo + full commit SHA
- [ ] README with setup, dependencies, config vars (no secrets), data generator, how to reproduce
- [ ] Write-up: problem, solution, Condense usage, stack, challenges, limitations, next steps
- [ ] Declarations: reused code, licenses, AI tools, outside help
- [ ] No secrets anywhere in git history; LICENSE present
