# Appointment Guardian

> **NHS Outpatient Appointment Recovery** — an agentic system that turns likely-missed appointments into attended ones and safely reuses released slots, without clinical decision-making and without a heavy engineering budget.

Part of the **JigsawFlux** mission: turning static AI applications into truly agentic systems that plan, execute, adapt, and follow up autonomously.

---

## Contents

- [Purpose](#purpose)
- [The Agentic Loop](#the-agentic-loop)
- [Prerequisites](#prerequisites)
- [Local Development](#local-development)
- [Running with Docker](#running-with-docker)
- [Kubernetes Deployment](#kubernetes-deployment)
- [API Reference](#api-reference)
- [Demo Walkthrough](#demo-walkthrough)
- [Configuration](#configuration)
- [Testing](#testing)
- [Project Roadmap](#project-roadmap)
- [Governance and Safety](#governance-and-safety)
- [License](#license)
- [Contributing](#contributing)

---

## Purpose

NHS outpatient services lose approximately 6–7% of appointments to Did Not Attend (DNA) events. Appointment Guardian implements the **Plan → Execute → Adapt → Follow-up → Autonomous** agentic loop to:

1. **Plan** — select the right reminder sequence per patient, channel, and lead time
2. **Execute** — generate and queue personalised reminder messages (via LLM, in the patient's language)
3. **Adapt** — when a patient reports a barrier (transport, language, caring), route the task to the correct owner
4. **Follow-up** — on cancellation, surface the freed slot to staff with eligible candidates
5. **Autonomous** — non-response triggers proportionate escalation without human initiation

All appointment data comes from a local **HAPI FHIR R4** server. The LLM runs fully **offline via Ollama** (`llama3.1:8b`). No patient-identifiable data leaves the cluster.

---

## The Agentic Loop

```
FHIR: booked appointments
         │
         ▼ (every hour)
 ┌─── AppointmentScheduler ───┐
 │  1. Import from FHIR       │
 │  2. Generate reminder text │◄── MCP ──► Ollama llama3.1:8b
 │     (LLM, patient language)│
 │  3. Queue in SQLite DB     │
 │  4. Detect non-response    │
 └────────────────────────────┘
         │
         ▼
 ┌─── Staff Dashboard ────────┐
 │  Queue tab: actionable     │
 │  appointments              │
 │  Confirm / Cancel / DNA    │
 │  Simulate patient reply    │◄── Phase 1: web only
 └────────────────────────────┘
         │
         ▼
 ┌─── State Machine ──────────┐        ┌─── FHIR write-back ─┐
 │  Pure transition function  │───────►│  fulfilled/cancelled │
 │  All state in SQLite       │        └─────────────────────┘
 └────────────────────────────┘
         │
         ▼
    Audit log in DB
```

**Phase 2** (coming): Twilio WhatsApp — outbound reminders sent, inbound replies parsed by the same LLM tools.

---

## Prerequisites

| Tool | Minimum version | Notes |
|------|----------------|-------|
| Node.js | 20 LTS | TypeScript via `tsx` |
| Docker | 24 | For building images |
| kubectl | 1.28 | For cluster deployment |
| MicroK8s | 1.28 | NUC cluster (`192.168.1.80`) |
| Ollama | latest | `llama3.1:8b` must be pulled |

Local development needs only Node.js and a reachable HAPI FHIR instance.

---

## Local Development

### 1. Clone and install

```bash
git clone <repo-url> appointment-guardian
cd appointment-guardian

npm install --prefix src/backend
npm install --prefix src/mcp-server
```

### 2. Configure environment

```bash
cp .env.example src/backend/.env
# Edit src/backend/.env — set HAPI_FHIR_BASE_URL and LLM_BASE_URL
```

Key values for local dev:

```env
HAPI_FHIR_BASE_URL=http://localhost:8080/fhir
LLM_BASE_URL=http://localhost:11434
LLM_MODEL=llama3.1:8b
GUARDIAN_DB_PATH=./data/appointment-guardian.db
```

### 3. Start HAPI FHIR (Docker)

```bash
docker run -d --name hapi-fhir \
  -p 8080:8080 \
  hapiproject/hapi:latest
# Wait ~60s for startup, then verify:
curl http://localhost:8080/fhir/metadata | jq '.resourceType'
# → "CapabilityStatement"
```

### 4. Seed synthetic appointments

```bash
HAPI_FHIR_BASE_URL=http://localhost:8080/fhir \
  npx tsx scripts/seed-fhir.ts
# → Creates 75 synthetic patients + booked appointments (7–14 days ahead)
```

### 5. Start Ollama

```bash
ollama serve            # starts API on :11434
ollama pull llama3.1:8b # first run only, ~5 GB
```

### 6. Start the backend

```bash
cd src/backend
npx tsx src/server.ts
# → [Guardian] Running on http://localhost:3001
```

### 7. Serve the frontend

```bash
cd src/frontend/public
npx serve .
# → http://localhost:3000
```

Open **http://localhost:3000** — the Queue tab will auto-populate once the scheduler's first poll runs (immediate on startup).

---

## Running with Docker

```bash
# Build both images
docker build -f Dockerfile.backend  -t guardian-backend:dev  .
docker build -f Dockerfile.frontend -t guardian-frontend:dev .

# Run backend (requires FHIR and Ollama accessible from container)
docker run -p 3001:3001 \
  -e HAPI_FHIR_BASE_URL=http://host.docker.internal:8080/fhir \
  -e LLM_BASE_URL=http://host.docker.internal:11434 \
  -e GUARDIAN_DB_PATH=/data/guardian.db \
  -v $(pwd)/data:/data \
  guardian-backend:dev
```

---

## Kubernetes Deployment

Target: MicroK8s on NUC (`192.168.1.80`), MetalLB load balancer at `192.168.1.54`.

```bash
# 1. Create namespace
kubectl create namespace appointment-guardian

# 2. Deploy FHIR server (takes ~90s to become ready)
kubectl apply -f k8s/hapi-fhir-deployment.yaml
kubectl rollout status deployment/hapi-fhir \
  -n appointment-guardian --timeout=180s

# 3. Seed synthetic data
HAPI_FHIR_BASE_URL=http://$(kubectl get svc hapi-fhir \
  -n appointment-guardian -o jsonpath='{.spec.clusterIP}'):8080/fhir \
  npx tsx scripts/seed-fhir.ts

# 4. Build and push images
./deploy.sh   # builds, pushes to localhost:32000, applies manifests

# 5. Add to /etc/hosts on your machine
echo "192.168.1.54  guardian.local n8n.local" | sudo tee -a /etc/hosts
```

Dashboard: **http://guardian.local**  
n8n automation: **http://n8n.local**

---

## API Reference

All routes are prefixed `/api`.

### Status

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/status` | Service health: MCP, Ollama, FHIR reachability, DB size |

**Example response:**
```json
{
  "service": "appointment-guardian",
  "timestamp": "2026-07-18T10:00:00.000Z",
  "mcp": { "connected": true, "serverName": "appointment-guardian-mcp-server" },
  "ollama": { "status": "ok", "model": "llama3.1:8b" },
  "fhir": { "reachable": true },
  "db": { "sizeBytes": 204800 }
}
```

### Appointments

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/appointments` | All appointments. Query: `?status=CONFIRMED&specialty=Cardiology` |
| `GET` | `/api/appointments/queue` | Actionable appointments (staff work queue) |
| `GET` | `/api/appointments/:id` | Full detail with messages, tasks, audit log |
| `POST` | `/api/appointments/:id/confirm` | Staff marks as confirmed |
| `POST` | `/api/appointments/:id/cancel` | Staff marks as cancelled |
| `POST` | `/api/appointments/:id/dna` | Staff marks as DNA (Did Not Attend) |
| `POST` | `/api/appointments/:id/simulate-reply` | **Phase 1 dev only** — simulate patient reply |

---

## Demo Walkthrough

After seeding and starting the backend, you can simulate the full agentic loop without Twilio:

### Step 1 — Check the queue

```bash
curl -s http://localhost:3001/api/appointments/queue | jq '.[0]'
# Shows appointments in REMINDER_QUEUED with generated reminder_text
```

### Step 2 — View the LLM-generated reminder text

```bash
APPT_ID=$(curl -s http://localhost:3001/api/appointments/queue | jq -r '.[0].id')
curl -s http://localhost:3001/api/appointments/$APPT_ID | jq '.reminder_text'
# → "NHS: You have a Cardiology appointment on Thursday 24 July at 09:30..."
```

### Step 3 — Simulate a patient confirming

```bash
curl -s -X POST http://localhost:3001/api/appointments/$APPT_ID/simulate-reply \
  -H 'Content-Type: application/json' \
  -d '{"intent":"confirm"}' | jq
# → { "newStatus": "CONFIRMED", "intent": "confirm" }
```

### Step 4 — Simulate a patient requesting help (barrier detected)

```bash
APPT_ID2=$(curl -s http://localhost:3001/api/appointments/queue | jq -r '.[1].id')
curl -s -X POST http://localhost:3001/api/appointments/$APPT_ID2/simulate-reply \
  -H 'Content-Type: application/json' \
  -d '{"intent":"help"}' | jq
# → { "newStatus": "TASK_OPEN", ... }
# A task is created with routing_target: "navigator"
```

### Step 5 — View the full audit trail

```bash
curl -s http://localhost:3001/api/appointments/$APPT_ID2 | jq '{status, audit}'
```

---

## Configuration

All configuration is via environment variables. See `.env.example` for the full list.

| Variable | Default | Description |
|----------|---------|-------------|
| `LLM_PROVIDER` | `ollama` | `ollama` \| `anthropic` \| `openai` |
| `LLM_BASE_URL` | `http://localhost:11434` | Ollama or API base URL |
| `LLM_MODEL` | `llama3.1:8b` | Model name |
| `LLM_TIMEOUT` | `30000` | ms — standard inference |
| `HAPI_FHIR_BASE_URL` | `http://localhost:8080/fhir` | FHIR R4 server |
| `GUARDIAN_DB_PATH` | `./data/appointment-guardian.db` | SQLite database path |
| `REMINDER_POLL_INTERVAL_MS` | `3600000` | FHIR poll interval (1 hour) |
| `NON_RESPONSE_HOURS` | `48` | Hours before AWAITING_RESPONSE → NON_RESPONSE |
| `N8N_ESCALATION_WEBHOOK_URL` | _(empty)_ | n8n webhook for NON_RESPONSE escalation |
| `PORT` | `3001` | Backend HTTP port |

**Phase 2 Twilio variables** (leave blank for Phase 1):

| Variable | Description |
|----------|-------------|
| `TWILIO_ACCOUNT_SID` | Twilio account SID |
| `TWILIO_AUTH_TOKEN` | Twilio auth token |
| `TWILIO_WHATSAPP_FROM` | WhatsApp sender number |

---

## Testing

```bash
# Backend: state machine, DB, and route smoke tests (63 tests)
cd src/backend && npx vitest run

# MCP server: LLM adapter tests with mocked provider (12 tests)
cd src/mcp-server && npx vitest run

# Watch mode during development
cd src/backend && npx vitest
```

Test coverage areas:

| File | What it tests |
|------|---------------|
| `__tests__/appointment-session.test.ts` | All valid/invalid state transitions, terminal states |
| `__tests__/db.test.ts` | All 5 tables, CRUD operations, fresh DB per test |
| `__tests__/server.test.ts` | Route smoke tests, 404 handler |
| `mcp-server/__tests__/ollama-adapter.test.ts` | LLM methods, JSON parse fallbacks, error paths |

---

## Project Roadmap

| Phase | Scope | Status |
|-------|-------|--------|
| **Phase 1** | FHIR import → LLM reminder generation → staff web dashboard → simulate-reply | Complete |
| **Phase 2** | Twilio WhatsApp — outbound reminders, inbound reply parsing (rule-based) | Planned |
| **Phase 3** | LLM intent parsing + barrier classification + care navigator tasks | Planned |
| **Phase 4** | Slot recovery, n8n escalation, recovery messages for DNA patients, reports | Planned |

---

## Governance and Safety

The system is designed around explicit governance boundaries:

- **No autonomous clinical prioritisation or triage**
- **No waiting-list changes without staff approval**
- **No booking into clinical slots without the provider's process**
- **No risk-scoring of individual patients as likely DNAs**
- All state transitions are recorded in an immutable audit log
- FHIR write-back is fire-and-forget with logged warnings on failure (never blocks the agentic loop)

Deployment requires: accountable booking-team lead, DPIA, and DCB0129/DCB0160 clinical-safety assessment before use with real patient data.

---

## License

MIT — see [LICENSE.md](LICENSE.md).

---

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).
