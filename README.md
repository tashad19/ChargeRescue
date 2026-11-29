# ChargeRescue

**Real-time EV delivery feasibility and charging recovery, built on Condense.**
Configure 2026 (Condense × Bosch MPS)

**Live dashboard:** https://charge-rescue.vercel.app (renders the output topics of the pipeline running on Condense; all data is simulated)

> **Target user:** dispatcher of an electric last-mile delivery fleet.
> **Problem:** battery percentage alone doesn't tell a dispatcher whether a van can finish its remaining deliveries.
> Rising energy use and charger outages can quietly invalidate a plan mid-shift, and by the time the driver calls, the useful options may be gone.
> **Outcome:** ChargeRescue continuously answers *"Can this vehicle finish its route with a reserve? If not, which charger is still a verified, reachable, compatible option?"*.
> When it can't find a verified option, it says so instead of guessing.

## What it does

| Signal | Decision |
|---|---|
| Telemetry: SOC, odometer, remaining route | Energy margin = available − (remaining km × **observed** kWh/km) − reserve |
| Consumption rises (load, A/C, traffic) | Rolling 3 km consumption window flips the vehicle to **Intervention needed** |
| Charger status: availability, connectors, freshness | Re-plans every open incident: compatible + available + fresh + reachable with reserve |
| Recommended charger goes offline | Recommendation switches to the next verified option, or reports **No feasible option** |
| Telemetry stops | **Telemetry lost** after 15 s. The vehicle is never assumed safe |
| Malformed, duplicate or out-of-order events | Dead-lettered or ignored; they never change state |

Incidents have a lifecycle (opened → updated → resolved) with hysteresis, so dispatchers get state changes instead of a flood of per-second alerts. Each re-plan carries a plain-language reason (e.g. *"Hub A: reported unavailable. Switched to Hub B."*), and every at-risk vehicle gets a **decision window**: the driving left before no verified charger is reachable with the reserve.

The dashboard adds a "next action" banner, a live fleet map (vehicles, chargers, recommended route), and margin/SOC trends per vehicle. It only renders pipeline output; no decisions are made in the browser.

## Architecture

```mermaid
flowchart LR
  SIM["Synthetic fleet simulator<br/>4 EVs · 3 chargers<br/>(apps/simulator)"]
  subgraph CONDENSE["Condense workspace"]
    IN1["Custom Input connector: chargerescue simulator<br/>(same image, ROLE=simulator)"]
    T1[("prefix_ev_telemetry")]
    T2[("prefix_charger_status")]
    ENG["Custom transform: chargerescue<br/>validate → consumption window →<br/>feasibility → charger assessment →<br/>incident lifecycle<br/>(apps/transform + packages/engine)"]
    DEC[("prefix_fleet_decisions")]
    DLQ[("prefix_ev_dlq")]
    SPLIT["Custom transform: incident router<br/>(same image, ROLE=router)<br/>kind == incident"]
    INC[("prefix_fleet_incidents")]
  end
  WEB["Dispatcher dashboard<br/>Next.js · Kafka consumer · SSE<br/>(apps/web)"]
  SIM --> IN1 --> T1 & T2
  T1 & T2 --> ENG
  ENG --> DEC & DLQ
  DEC --> SPLIT --> INC
  DEC & DLQ --> WEB
```

All decision logic runs in the Condense transform. The dashboard only renders the output topics.

## Repository layout

```
packages/engine     pure decision engine (TypeScript, no deps) + tests
packages/kafka      shared Kafka/topic configuration from env vars
apps/transform      Condense custom transform: kafkajs consumer/producer around the engine
apps/simulator      deterministic synthetic fleet + charger scenario (kafka | http | stdout sinks)
apps/web            Next.js dispatcher dashboard (consumes output topics, streams via SSE)
Dockerfile          container for the transform (build context = repo root)
```

## Requirements

- Node.js ≥ 22.18 (Node 24 recommended). TypeScript runs natively through Node type stripping, so there's no build step.
- Access to a Condense workspace and its managed Kafka (team prefix, SASL credentials).

## Configuration

Copy `.env.example` to `.env` (simulator, local transform) and to `apps/web/.env.local` (dashboard). Never commit either file.

| Variable | Used by | Purpose |
|---|---|---|
| `TOPIC_PREFIX` | all | Team prefix required by the Kafka ACL |
| `KAFKA_BROKERS` | all | Bootstrap servers (aliases: `KAFKA_BOOTSTRAP_SERVERS`, `KAFKA_BOOTSTRAP_SERVER`) |
| `KAFKA_SSL`, `KAFKA_SASL_MECHANISM`, `KAFKA_USERNAME`, `KAFKA_PASSWORD` | all | Broker authentication |
| `TELEMETRY_TOPIC`, `CHARGER_TOPIC`, `DECISIONS_TOPIC`, `DLQ_TOPIC` | all | Optional overrides; default `<prefix>_ev_telemetry`, `<prefix>_charger_status`, `<prefix>_fleet_decisions`, `<prefix>_ev_dlq` |
| `INPUT_TOPICS`, `CONSUMER_GROUP` | transform | Optional overrides |
| `RESERVE_PCT`, `TELEMETRY_STALE_MS`, `CHARGER_STALE_MS` | transform | Decision tuning (defaults 10, 15000, 20000) |
| `SIM_SINK` | simulator | `kafka` (default), `http`, or `stdout` |
| `TELEMETRY_INGEST_URL`, `CHARGER_INGEST_URL`, `INGEST_AUTH_HEADER` | simulator | Condense HTTP Input webhook URLs when `SIM_SINK=http` |
| `TIME_SCALE` | simulator | Simulated seconds of driving per real second (default 20) |

## Setup

```bash
npm install
npm test            # engine unit tests
npm run typecheck
npm run preview     # LOCAL ONLY: runs the scripted scenario through the engine instantly to check the storyline
```

### Deploy the pipeline on Condense

1. **Topics.** In the Kafka management portal, create `<prefix>_ev_telemetry`, `<prefix>_charger_status`, `<prefix>_fleet_decisions`, `<prefix>_ev_dlq` and optionally `<prefix>_fleet_incidents`. Use 1 partition each: the engine is a single stateful instance.
2. **Transform application.** Push this repo to GitHub. In Condense, go to **Applications → Create Application**, connect the repo and branch, and choose *Publish as: Transform*. Application names must be lowercase letters only, for example `chargerescue`. Build with the root `Dockerfile`, then publish a version.
3. **Deploy the transform.** Go to **Pipeline → Add Transform → Custom → chargerescue**. Set the input topic to `<prefix>_ev_telemetry` and the output topic to `<prefix>_fleet_decisions`. Set the env vars from the table above, including `INPUT_TOPICS=<prefix>_ev_telemetry,<prefix>_charger_status` and the Kafka credentials as secret ENVs.
4. **Ingestion.** The simulator ships in the same image as the transform. Create a second Application from the same repo, *Publish as: Input Connector* (for example `chargerescuesim`), with ENV `ROLE=simulator`, `SIM_LOOP_TICKS=200` (restart the scenario every ~3 min) plus the Kafka ENVs, and deploy it with `<prefix>_ev_telemetry` as its output topic. For local development you can instead run `npm run simulate`.
5. **Routing.** Create `<prefix>_fleet_incidents` in the Kafka portal. Then create a third Application from the same repo, *Publish as: Transform* (for example `chargerescuerouter`), with ENV `ROLE=router` plus the Kafka ENVs, and deploy it with input topic `<prefix>_fleet_decisions` and output topic `<prefix>_fleet_incidents`. It copies only `kind == incident` events, so the dashboard still reads every decision from `<prefix>_fleet_decisions`. (The prebuilt Split utility is not available in the hackathon workspace.)
6. Keep the workspace at **≤ 10 connectors**.

### Run the demo

```bash
npm run simulate    # streams the scripted scenario into Condense (1 event/vehicle/second)
npm run web         # dashboard at http://localhost:3000
npm run verify      # read-only: listens to the output topics on Condense and checks every scripted beat (PASS/FAIL)
```

## Demo scenario (simulated)

| t (s) | Input event | Expected decision |
|---|---|---|
| 0 | 4 EVs start. EV-01 has **18% SOC** but a short route; EV-02 has **45%** and a long route | All feasible |
| 20 | Malformed telemetry | Rejected → DLQ |
| 25 | EV-02 consumption rises 0.18 → 0.30 kWh/km | ~28 s: **Intervention needed** → Hub A. The nearer Mall C is rejected because it has no CCS2 connector |
| 60 | Hub A reports unavailable | Recommendation switches to Hub B |
| 85 | Hub B reports unavailable | **No feasible option**, contact driver |
| 110 | Hub B recovers | Hub B recommended again |
| 115 | EV-02 driver heads to Hub B (simulated driver action) | ~138 s: Charging → incident **resolved** |
| 135–170 | EV-04 telemetry stops | ~150 s: **Telemetry lost**, then recovers |

## Limitations (honest)

- All data is synthetic. Movement is time-compressed (×20), and the energy model is deliberately simple: rolling observed kWh/km, linear SOC-to-energy, and straight-line distance × 1.3 to chargers. It ignores elevation, temperature, charging curves, and the remaining route after a charging detour.
- Charger "verified" means the station reported available within the last 20 s. There are no reservations or queues.
- Engine state is held in memory in a single transform instance. A restart rebuilds state from new events within seconds, but incident history is not persisted.
- Recommendations are advisory. Nothing controls a vehicle or a charger.

## Declarations

- **Built during the Configure 2026 window (28–29 Nov 2026).** Frontend scaffold: `create-next-app` (MIT).
- **Libraries:** kafkajs (MIT), Next.js (MIT), React (MIT), Tailwind CSS (MIT).
- **AI tools:** an AI coding assistant (GitHub Copilot) helped with planning, code generation and documentation. All code was reviewed and verified with unit tests, type checks, a production build, and the scenario preview.
- **Data:** fully synthetic. No personal data.

## License

[MIT](LICENSE)
