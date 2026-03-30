# Ops Hub Dashboard

Custom realtime dashboard scaffold for monitoring OpenClaw sub-agents.

## What it shows

- Active sessions and status (running/idle)
- Current task + latest prompt snapshot
- Tools currently used by each session
- Parse/runtime errors
- Event feed in realtime
- Token usage per session
- Quota tracking and estimated cost ($)

## Run

```bash
cd ops-hub
npm install
npm start
```

Open: `http://localhost:4312`

## Real integration points (replace mock state)

In `server.js`, replace the in-memory `state` with data adapters:

- `sessions_list` -> session ids/status/last activity
- `sessions_history` -> latest prompt / current step summary
- exec/process logs -> parse errors and tool calls
- `session_status` -> per-session usage metrics if available

### Suggested architecture

1. **Collector worker (every 2-5s)**
   - Pull sessions + statuses
   - Read latest history lines
   - Parse logs for `tool_call`, `error`, and `prompt` events

2. **Normalizer**
   - Standard schema:
     - `session`
     - `tool_event`
     - `error_event`
     - `token_usage`

3. **Stream API**
   - Keep `/api/stream` (SSE) for the frontend

4. **Persistence (optional)**
   - SQLite/Postgres for historical analytics and burn-rate trends

## Notes

Current build is a working UI + realtime transport with simulated updates. It is ready to wire into live OpenClaw telemetry.
