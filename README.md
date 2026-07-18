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

If Node.js is available:

```bash
HAPI_FHIR_BASE_URL=http://localhost:8080/fhir \
  npx tsx scripts/seed-fhir.ts
# → Creates 75 synthetic patients + booked appointments (7–14 days ahead)
```

Without Node.js (e.g. directly on the NUC), use the bash equivalent:

```bash
HAPI_FHIR_BASE_URL=http://localhost:8080/fhir \
  bash scripts/seed-fhir.sh
# → Same 75 patients + appointments; requires only curl and bash 4+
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
# On the NUC (no Node.js required — uses curl + bash):
FHIR_IP=$(microk8s kubectl get svc hapi-fhir \
  -n appointment-guardian -o jsonpath='{.spec.clusterIP}')
HAPI_FHIR_BASE_URL=http://${FHIR_IP}:8080/fhir bash scripts/seed-fhir.sh

# Alternatively, from any machine with Node.js:
# HAPI_FHIR_BASE_URL=http://${FHIR_IP}:8080/fhir npx tsx scripts/seed-fhir.ts

# 4. Build and push images
./deploy.sh   # builds, pushes to localhost:32000, applies manifests

# 5. Add to /etc/hosts on your machine
echo "192.168.1.54  guardian.local n8n.local" | sudo tee -a /etc/hosts
```

Dashboard: **http://guardian.local**  
n8n automation: **http://n8n.local**

---

## Phase 2 Setup — Twilio WhatsApp

Phase 2 adds real outbound messaging and inbound reply handling. The architecture does not change — it is purely additive.

### What changes

| Component | Phase 1 | Phase 2 |
|-----------|---------|---------|
| Outbound reminders | Generated by LLM, stored in DB (staff preview) | Sent via Twilio WhatsApp; status → `AWAITING_RESPONSE` |
| Inbound replies | Simulated by staff via `simulate-reply` endpoint | Real patient messages arrive via Twilio webhook |
| Intent parsing | Not needed (staff sets intent directly) | Rule-based on reply body; LLM parsing deferred to Phase 3 |
| `simulate-reply` endpoint | Active (demo/dev) | Removed |

### New files

```
src/backend/src/twilio-client.ts    ← sends WhatsApp via Twilio REST API; verifies inbound signatures
src/backend/src/routes/webhook.ts   ← POST /api/webhook/twilio — inbound reply handler
```

### New environment variables

Add to `src/backend/.env` (see `.env.example` for full list):

```env
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=your_auth_token_here
TWILIO_WHATSAPP_FROM=whatsapp:+14155238886
TWILIO_WEBHOOK_URL=https://<your-ngrok-subdomain>.ngrok-free.app/api/webhook/twilio
```

### Prerequisites

1. **Twilio sandbox account** — sign up at twilio.com. In the Twilio Console, enable the WhatsApp sandbox and note your sandbox number.

2. **ngrok** — exposes the NUC's private API port to Twilio's webhook:

```bash
# Install on NUC
sudo snap install ngrok
ngrok authtoken <your-ngrok-auth-token>

# Start tunnel pointing at the backend ClusterIP:port or the MetalLB ingress
ngrok http 192.168.1.54:80 --host-header=guardian.local
# → https://abc123.ngrok-free.app
```

Set the Twilio sandbox webhook URL to `https://abc123.ngrok-free.app/api/webhook/twilio`.

1. **Patient test numbers** — in the Twilio sandbox, each test patient must send the join phrase once before receiving messages. The seed script uses Twilio test numbers (`+15005550001`–`+15005550075`); for real sandbox testing, replace these with actual mobile numbers.

### Outbound message flow

The scheduler's `importAndSendReminders()` (renamed from `importAppointments()`) calls `TwilioClient.sendWhatsApp(patientPhone, reminderText)` immediately after generating the reminder. Status progresses `SCHEDULED → REMINDER_QUEUED → REMINDER_SENT → AWAITING_RESPONSE` in a single poll cycle.

### Inbound reply flow

```
Patient replies "1" to WhatsApp reminder
         │
         ▼
Twilio HTTP POST → /api/webhook/twilio
         │
         ├─ Verify X-Twilio-Signature (HMAC-SHA1) → 403 if invalid
         ├─ Extract From (phone), Body (reply text)
         ├─ Look up appointment by patient_phone
         │    no match → send "not recognised" reply → HTTP 200
         ├─ canReceivePatientReply(status)?
         │    no  → send "already recorded" reply → HTTP 200
         ├─ Insert inbound message to DB
         ├─ Rule-based intent parsing:
         │    "1" / yes / confirm  → confirm
         │    "2" / no  / cancel   → cancel
         │    "3" / change / reschedule → change
         │    "4" / help / can't   → help
         │    else                 → unknown → re-prompt → HTTP 200
         ├─ transition(currentStatus, event) → new status
         ├─ updateAppointmentStatus(newStatus)
         ├─ FhirClient.updateAppointmentStatus(fhirId, ...)  [async]
         ├─ TwilioClient.sendWhatsApp(phone, ackMessage)
         ├─ insertAuditEvent(newStatus, twilio_webhook)
         └─ HTTP 200  ← always; Twilio retries on 5xx, avoid loops
```

### Ack messages sent back to patient

| Intent | Acknowledgement |
|--------|----------------|
| confirm | "Thank you — we have your confirmed attendance on record." |
| cancel | "Your appointment has been cancelled. A member of the team will be in touch about rebooking." |
| change | "We have noted your request to change the date. A booking team member will contact you shortly." |
| help | "We have passed your message to a care navigator who will call you within 2 working days." |
| unknown | "We did not understand your reply. Please reply: 1=Confirm 2=Cancel 3=Change date 4=Need help" |

### Deploy Phase 2

```bash
# 1. Fill in Twilio env vars in k8s/appointment-guardian-deployment.yaml Secret
# 2. Rebuild and redeploy
./deploy.sh
# 3. Confirm webhook is receiving (tail pod logs)
microk8s kubectl logs -f deployment/appointment-guardian-api -n appointment-guardian
# 4. Verify Phase 2 route is mounted
curl -s http://guardian.local/api/status
# 5. Send a test WhatsApp from a joined sandbox number
```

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
  "mcp": { "healthy": true, "message": "MCP session healthy" },
  "ollama": { "status": "healthy" },
  "fhir": { "reachable": true },
  "db": { "sizeBytes": 86016 }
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
curl -s http://localhost:3001/api/appointments | jq 'map(select(.status == "REMINDER_QUEUED")) | .[0]'
# Shows first appointment in REMINDER_QUEUED with Ollama-generated reminder_text
```

### Step 2 — View the LLM-generated reminder text

```bash
APPT_ID=$(curl -s http://localhost:3001/api/appointments \
  | jq -r 'map(select(.status == "REMINDER_QUEUED")) | .[0].id')
curl -s http://localhost:3001/api/appointments/$APPT_ID | jq '.reminder_text'
# → "Hello, this is your NHS appointment reminder. You have a Cardiology
#    appointment scheduled for Saturday, 25 July 2026 at 09:00..."
```

### Step 3 — Simulate a patient confirming

`simulate-reply` works directly from `REMINDER_QUEUED` — it auto-advances through `AWAITING_RESPONSE` before applying the intent, giving a realistic three-event audit trail.

```bash
curl -s -X POST http://localhost:3001/api/appointments/$APPT_ID/simulate-reply \
  -H 'Content-Type: application/json' \
  -d '{"intent":"confirm"}' | jq
# → { "previousStatus": "REMINDER_QUEUED", "newStatus": "CONFIRMED", "intent": "confirm" }
```

### Step 4 — Simulate a patient requesting help (barrier detected)

```bash
APPT_ID2=$(curl -s http://localhost:3001/api/appointments \
  | jq -r 'map(select(.status == "REMINDER_QUEUED")) | .[0].id')
curl -s -X POST http://localhost:3001/api/appointments/$APPT_ID2/simulate-reply \
  -H 'Content-Type: application/json' \
  -d '{"intent":"help"}' | jq
# → { "newStatus": "TASK_OPEN", ... }
# A task record is created: task_type=barrier_support, routing_target=navigator
```

### Step 5 — View the full audit trail

```bash
curl -s http://localhost:3001/api/appointments/$APPT_ID | jq '{status, audit}'
# audit shows three events:
#   REMINDER_QUEUED  | scheduler
#   REMINDER_SENT    | simulate   ← auto-advance
#   CONFIRMED        | staff_simulation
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

**Phase 2 Twilio variables** (leave blank for Phase 1 — see Phase 2 Setup section for full setup):

| Variable | Example | Description |
|----------|---------|-------------|
| `TWILIO_ACCOUNT_SID` | `ACxxxxxxxx` | Twilio account SID from Console |
| `TWILIO_AUTH_TOKEN` | _(secret)_ | Twilio auth token; used to verify inbound webhook signatures |
| `TWILIO_WHATSAPP_FROM` | `whatsapp:+14155238886` | Sandbox sender number; `whatsapp:` prefix required |
| `TWILIO_WEBHOOK_URL` | `https://abc.ngrok-free.app/api/webhook/twilio` | Public URL for Twilio to POST inbound replies |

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
| **Phase 1** | FHIR import → LLM reminder generation (5 languages) → staff web dashboard → simulate-reply | **Deployed** — live on NUC MicroK8s, `http://guardian.local` |
| **Phase 2** | Twilio WhatsApp — outbound reminders sent by scheduler, inbound replies via webhook, rule-based intent parsing | Planned |
| **Phase 3** | LLM intent parsing + barrier classification + care navigator tasks | Planned |
| **Phase 4** | Slot recovery, n8n escalation, recovery messages for DNA patients, reports | Planned |

─────────────────────────────────────────────────┬─────────────┐
│                  What to build                   │ Est. effort │
├──────────────────────────────────────────────────┼─────────────┤
│ TwilioClient (axios, HMAC-SHA1 signature verify) │ 1 day       │
├──────────────────────────────────────────────────┼─────────────┤
│ POST /api/webhook/twilio route                   │ 1 day       │
├──────────────────────────────────────────────────┼─────────────┤
│ ngrok on NUC to expose webhook to Twilio         │ 1 hour      │
├──────────────────────────────────────────────────┼─────────────┤
│ Twilio sandbox account + test numbers            │ 1 hour      │
├──────────────────────────────────────────────────┼─────────────┤
│ Remove simulate-reply                            │ 30 min      │
└──────────────────────────────────────────────────┴─────────────┘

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
