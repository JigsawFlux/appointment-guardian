# Appointment Guardian — Architecture

This document describes the system architecture using the **4+1 Architectural View Model** (Kruchten, 1995), supplemented with **C4 diagrams** at system context, container, and component levels, a full **data model**, and **Architecture Decision Records (ADRs)** for the key design choices.

---

## Contents

1. [System Overview](#system-overview)
2. [C4 Level 1 — System Context](#c4-level-1--system-context)
3. [C4 Level 2 — Container Diagram](#c4-level-2--container-diagram)
4. [C4 Level 3 — Component Diagrams](#c4-level-3--component-diagrams)
5. [4+1 Views](#41-views)
   - [Logical View — Domain Model](#logical-view--domain-model)
   - [Process View — The Agentic Loop](#process-view--the-agentic-loop)
   - [Development View — Package Structure](#development-view--package-structure)
   - [Physical View — Deployment](#physical-view--deployment)
   - [Scenarios (+1) — Key Use Cases](#scenarios-1--key-use-cases)
6. [Data Model](#data-model)
7. [State Machine Reference](#state-machine-reference)
8. [Technology Stack](#technology-stack)
9. [Architecture Decision Records](#architecture-decision-records)

---

## System Overview

Appointment Guardian is an **agentic** NHS outpatient appointment recovery system. It is not a dashboard or a prediction tool — it closes loops autonomously: importing appointments, generating personalised reminders, managing patient responses, routing barriers to the right care team, and recovering released slots.

The system is a proving ground for the **JigsawFlux Plan → Execute → Adapt → Follow-up → Autonomous** loop in a data-rich NHS context before the same pattern is applied in lower-infrastructure humanitarian settings.

**Hard governance boundaries** (never crossed autonomously):

- No clinical triage or prioritisation
- No waiting-list changes without staff approval
- No DNA risk-scoring of individual patients
- No booking into clinical slots without the provider's process

---

## C4 Level 1 — System Context

```mermaid
C4Context
  title System Context — Appointment Guardian

  Person(staff, "Booking Team Staff", "Views queue, confirms/cancels appointments, manages tasks")
  Person(patient, "Patient", "Receives appointment reminders, replies to confirm/cancel/change/help")

  System(guardian, "Appointment Guardian", "Agentic outpatient appointment recovery system")

  System_Ext(fhir, "HAPI FHIR R4", "Local FHIR server — source of appointment + patient data")
  System_Ext(ollama, "Ollama (llama3.1:8b)", "Offline LLM — generates messages, parses responses, classifies barriers")
  System_Ext(twilio, "Twilio WhatsApp\n[Phase 2]", "Outbound reminders, inbound patient replies via webhook")
  System_Ext(n8n, "n8n", "Workflow automation — escalation webhooks for non-response")

  Rel(staff, guardian, "Manages appointment queue", "HTTPS / browser")
  Rel(patient, twilio, "Replies to reminder", "WhatsApp")
  Rel(twilio, guardian, "Inbound reply webhook", "HTTPS POST [Phase 2]")
  Rel(guardian, twilio, "Sends reminder messages", "REST API [Phase 2]")
  Rel(guardian, fhir, "Reads upcoming appointments; writes status back", "FHIR R4 REST")
  Rel(guardian, ollama, "Generates messages; parses intent; classifies barriers", "MCP stdio")
  Rel(guardian, n8n, "Escalation webhook on non-response", "HTTPS POST")
```

*Rendered by GitHub Mermaid. If viewing locally use a Mermaid-aware viewer.*

---

## C4 Level 2 — Container Diagram

```mermaid
C4Container
  title Container Diagram — Appointment Guardian

  Person(staff, "Booking Team Staff")

  System_Boundary(guardian, "Appointment Guardian") {
    Container(frontend, "Staff Dashboard", "Static HTML/JS/CSS\nnginx", "Two-tab queue UI; appointment detail modal; simulate-reply removed in Phase 2")
    Container(backend, "Guardian API", "Node.js / Express\nTypeScript / tsx", "REST API; appointment scheduler; FHIR client; Twilio client [Phase 2]; MCP session manager")
    Container(mcp, "MCP Server", "Node.js\n@modelcontextprotocol/sdk", "Stdio transport; 5 LLM tools: generate reminder, generate recovery, parse response, classify barrier, health check")
    ContainerDb(db, "SQLite Database", "sql.js WASM\nPVC-backed file", "appointments, messages, tasks, audit_log, slots")
  }

  System_Ext(fhir, "HAPI FHIR R4")
  System_Ext(ollama, "Ollama llama3.1:8b")
  System_Ext(n8n, "n8n")
  System_Ext(twilio, "Twilio WhatsApp API\n[Phase 2]", "Outbound: REST API\nInbound: webhook POST to /api/webhook/twilio via ngrok")

  Rel(staff, frontend, "Uses", "HTTPS")
  Rel(frontend, backend, "API calls", "HTTPS / JSON")
  Rel(backend, mcp, "Tool calls", "MCP stdio")
  Rel(mcp, ollama, "Inference", "HTTP / REST")
  Rel(backend, fhir, "Read/write appointments", "FHIR R4 REST")
  Rel(backend, db, "Reads/writes all state", "sql.js in-process")
  Rel(backend, n8n, "Escalation webhook", "HTTP POST")
  Rel(backend, twilio, "Sends WhatsApp reminders [Phase 2]", "HTTPS REST")
  Rel(twilio, backend, "Inbound patient replies [Phase 2]", "HTTPS POST /api/webhook/twilio")
```

---

## C4 Level 3 — Component Diagrams

### Backend API (Guardian API container)

```mermaid
C4Component
  title Component Diagram — Guardian API (Backend)

  Container_Boundary(backend, "Guardian API") {
    Component(server, "server.ts", "Express Application\nFactory + startup", "Creates app, wires scheduler, connects MCP, serves HTTP")
    Component(scheduler, "AppointmentScheduler", "setInterval loop", "Phase 1: polls FHIR, generates reminder text. Phase 2: also sends WhatsApp via TwilioClient; detects non-response")
    Component(fhirClient, "FhirClient", "axios FHIR wrapper", "GET upcoming appointments (+include=patient, _count=200); PATCH status write-back; GET slots")
    Component(twilioClient, "TwilioClient [Phase 2]", "axios + node:crypto", "sendWhatsApp(to, body); static verifySignature(authToken, sig, url, params) — HMAC-SHA1 timing-safe compare")
    Component(mcpSession, "MCPSessionManager", "MCP Client", "Stdio transport to MCP server; proxy methods: generateReminderMessage, parsePatientResponse, classifyBarrier, generateRecoveryMessage")
    Component(session, "appointment-session.ts", "Pure State Machine", "transition(current, event) → next | null; isTerminalState; canReceivePatientReply")
    Component(db, "db.ts", "sql.js WASM SQLite", "Schema init; CRUD for 5 tables; persists to PVC file after every write")
    Component(routeAppts, "routes/appointments.ts", "Express Router", "GET /appointments; GET /:id; POST /confirm|cancel|dna. simulate-reply removed in Phase 2")
    Component(routeWebhook, "routes/webhook.ts [Phase 2]", "Express Router", "POST /api/webhook/twilio — signature verify, intent parse, state transition, ack message")
    Component(routeStatus, "routes/status.ts", "Express Router", "GET /status — health of MCP, Ollama, FHIR, DB")
  }

  Rel(server, scheduler, "starts/stops")
  Rel(server, routeAppts, "mounts at /api/appointments")
  Rel(server, routeWebhook, "mounts at /api/webhook [Phase 2]")
  Rel(server, routeStatus, "mounts at /api/status")
  Rel(scheduler, fhirClient, "getUpcomingAppointments")
  Rel(scheduler, mcpSession, "generateReminderMessage")
  Rel(scheduler, twilioClient, "sendWhatsApp [Phase 2]")
  Rel(scheduler, db, "insertAppointment; updateStatus; insertMessage; insertAuditEvent")
  Rel(routeAppts, session, "transition()")
  Rel(routeAppts, db, "getAppointment; updateStatus; insertTask; insertAuditEvent")
  Rel(routeAppts, fhirClient, "updateAppointmentStatus (write-back)")
  Rel(routeWebhook, twilioClient, "verifySignature; sendWhatsApp ack [Phase 2]")
  Rel(routeWebhook, session, "transition() [Phase 2]")
  Rel(routeWebhook, db, "lookupByPhone; updateStatus; insertMessage; insertAuditEvent [Phase 2]")
  Rel(routeWebhook, fhirClient, "updateAppointmentStatus write-back [Phase 2]")
  Rel(routeStatus, mcpSession, "healthCheck")
  Rel(routeStatus, fhirClient, "healthCheck")
  Rel(routeStatus, db, "getDbFileSizeBytes")
```

### MCP Server component

```mermaid
C4Component
  title Component Diagram — MCP Server

  Container_Boundary(mcp, "MCP Server") {
    Component(mcpEntry, "server.ts", "@modelcontextprotocol/sdk\nStdioServerTransport", "Registers 5 tools; dispatches CallTool requests; returns TextContent[]")
    Component(ollamaAdapter, "OllamaAdapter", "Prompt templates + JSON parsing", "Wraps ILLMProvider; implements 4 domain methods with structured fallbacks")
    Component(llmProvider, "ILLMProvider / createLLMProvider", "Strategy pattern", "Abstraction over Ollama, Anthropic, OpenAI; chatWithMessages → {content, durationMs}")
  }

  System_Ext(ollama, "Ollama :11434")

  Rel(mcpEntry, ollamaAdapter, "calls domain methods")
  Rel(ollamaAdapter, llmProvider, "chatWithMessages(messages, systemPrompt)")
  Rel(llmProvider, ollama, "POST /api/chat", "HTTP")
```

---

## 4+1 Views

### Logical View — Domain Model

The core domain is an **Appointment** moving through a lifecycle driven by patient responses and staff actions.

```
┌──────────────────────────────────────────────────────────────────┐
│  Appointment                                                      │
│  ─────────────────────────────────────────────────────────────   │
│  id             : UUID                                           │
│  fhir_id        : string          ← FHIR Appointment resource id │
│  patient_phone  : E.164 string                                   │
│  patient_language: BCP-47 tag     ← drives LLM language choice  │
│  specialty      : string                                         │
│  scheduled_at   : ISO 8601                                       │
│  reminder_text  : string | null   ← LLM-generated preview       │
│  status         : AppointmentStatus                              │
│  created_at     : ISO 8601                                       │
│  updated_at     : ISO 8601                                       │
│                                                                  │
│  1 ──< AppointmentMessage  (outbound reminders, inbound replies) │
│  1 ──< AppointmentTask     (barrier tasks routed to care team)   │
│  1 ──< AuditEvent          (immutable event log)                 │
└──────────────────────────────────────────────────────────────────┘

┌──────────────────────────────────────────────────────────────────┐
│  Slot                                                            │
│  ─────────────────────────────────────────────────────────────   │
│  id                        : UUID                                │
│  fhir_slot_id              : string | null                       │
│  specialty                 : string                              │
│  start_at / end_at         : ISO 8601                            │
│  status                    : available | offered | taken         │
│  offered_to_appointment_id : UUID | null  ← Phase 4             │
└──────────────────────────────────────────────────────────────────┘
```

**Key invariant:** Every status change goes through `transition(current, event)`. A `null` return means the transition is invalid and the route returns HTTP 409. The audit log records every transition with actor and payload.

---

### Process View — The Agentic Loop

#### Scheduler loop (every `REMINDER_POLL_INTERVAL_MS`, default 1 hour)

```
┌─────────────────────────────────────────────────────────────────────┐
│  AppointmentScheduler.runPoll()                                     │
│                                                                     │
│  importAppointments()                                               │
│    │                                                                │
│    ├─ FhirClient.getUpcomingAppointments(7)                        │
│    │    GET /fhir/Appointment?status=booked&date=ge+7d&date=le+14d │
│    │    &_include=Appointment:patient&_count=200                    │
│    │                                                                │
│    ├─ for each new appointment:                                     │
│    │    insertAppointment(SCHEDULED)                                │
│    │    MCPSession.generateReminderMessage(context, language)      │
│    │      └─ MCP tool call → Ollama → plain text ≤300 chars       │
│    │    updateAppointmentStatus(REMINDER_QUEUED, reminderText)     │
│    │    insertMessage(outbound, web, reminderText)                 │
│    │    insertAuditEvent(REMINDER_QUEUED, scheduler)               │
│    │                                                                │
│  detectNonResponse()                                                │
│    ├─ listAppointmentsAwaitingResponseBefore(now - 48h)            │
│    ├─ updateAppointmentStatus(NON_RESPONSE)                        │
│    ├─ insertAuditEvent(NON_RESPONSE, scheduler)                    │
│    └─ axios.post(n8nEscalationUrl, payload)  [if configured]      │
└─────────────────────────────────────────────────────────────────────┘
```

#### Staff action loop (triggered from dashboard)

```
Staff clicks "Confirm" on appointment card
        │
        ▼
POST /api/appointments/:id/confirm
        │
        ├─ getAppointment(id)                         → 404 if missing
        ├─ updateAppointmentStatus(CONFIRMED)
        ├─ FhirClient.updateAppointmentStatus(fhirId, 'fulfilled')   [async, non-blocking]
        └─ insertAuditEvent(CONFIRMED, staff)
```

#### Simulate-reply loop (Phase 1 — replaces Twilio webhook)

`simulate-reply` works from `REMINDER_QUEUED` as well as `AWAITING_RESPONSE`. If the appointment is in `REMINDER_QUEUED`, the route auto-advances it to `AWAITING_RESPONSE` first (simulating the reminder being sent), then applies the patient intent. This gives a realistic three-event audit trail without requiring a manual pre-step.

```
Staff clicks "Simulate: Help" on REMINDER_QUEUED appointment card
        │
        ▼
POST /api/appointments/:id/simulate-reply  {intent: "help"}
        │
        ├─ if status == REMINDER_QUEUED:
        │    updateAppointmentStatus(AWAITING_RESPONSE)
        │    insertAuditEvent(REMINDER_SENT, simulate)          ← auto-advance
        │
        ├─ canReceivePatientReply(AWAITING_RESPONSE)?           → 409 if still not
        ├─ transition(AWAITING_RESPONSE, TASK_CREATED) → TASK_OPEN
        ├─ updateAppointmentStatus(TASK_OPEN)
        ├─ insertTask({task_type: 'barrier_support', routing_target: 'navigator'})
        └─ insertAuditEvent(TASK_OPEN, staff_simulation)

Resulting audit trail:
  REMINDER_QUEUED  | scheduler
  REMINDER_SENT    | simulate
  TASK_OPEN        | staff_simulation
```

#### Phase 2 — Scheduler outbound flow

In Phase 2, `importAppointments()` is renamed `importAndSendReminders()`. After LLM text generation, the scheduler sends the message via Twilio before updating status:

```text
AppointmentScheduler.importAndSendReminders() [Phase 2]
    │
    ├─ FhirClient.getUpcomingAppointments(7)
    │
    ├─ for each new appointment:
    │    insertAppointment(SCHEDULED)
    │    MCPSession.generateReminderMessage(context, language)
    │    updateAppointmentStatus(REMINDER_QUEUED, reminderText)    ← text stored
    │    TwilioClient.sendWhatsApp(patientPhone, reminderText)     ← sent
    │    updateAppointmentStatus(AWAITING_RESPONSE)                ← awaiting reply
    │    insertMessage(outbound, whatsapp, reminderText)
    │    insertAuditEvent(AWAITING_RESPONSE, scheduler)
    │
    └─ detectNonResponse() (unchanged)
```

#### Phase 2 — Inbound webhook flow

```text
Patient replies "1" on WhatsApp
         │
         ▼
POST /api/webhook/twilio  {From, Body, ...Twilio params}
         │
         ├─ TwilioClient.verifySignature(authToken, X-Twilio-Signature, url, params)
         │    → 403 if invalid (prevents spoofed requests)
         │
         ├─ Normalise phone: strip "whatsapp:" prefix
         ├─ getAppointmentByPhone(phone)
         │    not found → sendWhatsApp(from, "not recognised") → 200
         │
         ├─ canReceivePatientReply(status)?
         │    false → sendWhatsApp(from, "already recorded") → 200
         │
         ├─ insertMessage(inbound, whatsapp, body)
         │
         ├─ Rule-based intent:
         │    /^1$|yes|confirm/i     → "confirm"
         │    /^2$|no|cancel/i       → "cancel"
         │    /^3$|change|reschedule/i → "change"
         │    /^4$|help|can.?t/i     → "help"
         │    else                   → "unknown"
         │
         ├─ unknown → sendWhatsApp(from, re-prompt) → 200 (no state change)
         │
         ├─ eventMap: confirm→CONFIRMED, cancel→CANCELLED,
         │            change→CHANGE_REQUESTED, help→TASK_CREATED
         ├─ transition(currentStatus, event) → newStatus
         ├─ updateAppointmentStatus(newStatus)
         ├─ [if help] insertTask(barrier_support, navigator)
         ├─ FhirClient.updateAppointmentStatus(fhirId, ...)  [async, non-blocking]
         ├─ sendWhatsApp(from, ackMessage[intent])
         ├─ insertAuditEvent(newStatus, twilio_webhook)
         └─ HTTP 200  ← always; 5xx causes Twilio retry loops
```

**Twilio signature verification** uses HMAC-SHA1 over the sorted POST parameters appended to the full URL, compared with `crypto.timingSafeEqual` to prevent timing attacks.

---

### Development View — Package Structure

```
appointment-guardian/
├── src/
│   ├── backend/                   ← Node.js Express API
│   │   ├── package.json           (express, sql.js, axios, uuid, dotenv, cors)
│   │   ├── tsconfig.json
│   │   ├── vitest.config.ts
│   │   └── src/
│   │       ├── server.ts          ← app factory + main()
│   │       ├── db.ts              ← sql.js schema, CRUD, types
│   │       ├── appointment-session.ts  ← pure state machine
│   │       ├── appointment-scheduler.ts ← setInterval poller
│   │       ├── fhir-client.ts     ← axios FHIR R4 wrapper
│   │       ├── mcp-session.ts     ← MCP client + proxy methods
│   │       ├── twilio-client.ts   ← WhatsApp send + HMAC-SHA1 signature verify [Phase 2]
│   │       ├── routes/
│   │       │   ├── appointments.ts ← /api/appointments/*
│   │       │   ├── status.ts      ← /api/status
│   │       │   └── webhook.ts     ← /api/webhook/twilio [Phase 2]
│   │       └── __tests__/
│   │           ├── appointment-session.test.ts
│   │           ├── db.test.ts
│   │           └── server.test.ts
│   │
│   ├── mcp-server/                ← MCP tool server
│   │   ├── package.json           (@modelcontextprotocol/sdk, axios)
│   │   ├── tsconfig.json
│   │   ├── vitest.config.ts
│   │   └── src/
│   │       ├── server.ts          ← MCP server entry, tool dispatch
│   │       ├── ollama-adapter.ts  ← prompt templates + LLM wrappers
│   │       ├── llm-provider.ts    ← ILLMProvider abstraction
│   │       └── __tests__/
│   │           └── ollama-adapter.test.ts
│   │
│   └── frontend/                  ← Static staff dashboard
│       └── public/
│           ├── index.html         ← 2-tab layout (Queue, All)
│           ├── app.js             ← fetch, render, simulate-reply
│           ├── style.css          ← NHS colour palette, dark mode
│           ├── manifest.json      ← PWA manifest
│           └── sw.js              ← Service worker (offline shell)
│
├── k8s/
│   ├── hapi-fhir-deployment.yaml
│   ├── appointment-guardian-deployment.yaml  (ConfigMap + Secret + PVC)
│   ├── appointment-guardian-frontend.yaml
│   ├── appointment-guardian-ingress.yaml     (host: guardian.local)
│   └── n8n-stack.yaml
│
├── scripts/
│   ├── seed-fhir.ts               ← 75 synthetic FHIR R4 patients + appointments (requires Node.js/tsx)
│   └── seed-fhir.sh               ← bash equivalent — requires only curl + bash 4+; no Node.js
│
├── Dockerfile.backend
├── Dockerfile.frontend
├── deploy.sh
└── .env.example
```

**Key module coupling rules:**

- `appointment-session.ts` has no imports from the rest of the backend — it only imports the `AppointmentStatus` type from `db.ts`
- Routes never import the scheduler; the scheduler never imports routes
- `db.ts` has no knowledge of Express or MCP
- The MCP server has no knowledge of the backend DB schema

---

### Physical View — Deployment

#### Target: MicroK8s cluster on NUC (`192.168.1.80`) — Phase 1 live since 2026-07-18

```
┌─────────────────────────────────────────────────────────────────────────┐
│  NUC (192.168.1.80)  —  MicroK8s                                       │
│                                                                         │
│  ┌──────────────────────────────────────────────────────────────────┐  │
│  │  Namespace: appointment-guardian                                  │  │
│  │                                                                  │  │
│  │  ┌─────────────┐   ┌──────────────────┐   ┌──────────────────┐  │  │
│  │  │  Frontend   │   │   Backend API    │   │   HAPI FHIR R4   │  │  │
│  │  │  (nginx)    │   │   (tsx/Express)  │   │   (H2 embedded)  │  │  │
│  │  │  :80        │   │   :3001          │   │   :8080          │  │  │
│  │  │  ClusterIP  │   │   ClusterIP      │   │   ClusterIP      │  │  │
│  │  │             │   │  ┌────────────┐  │   │   10Gi PVC       │  │  │
│  │  │  64Mi RAM   │   │  │ MCP Server │  │   │   2Gi RAM        │  │  │
│  │  │  50m CPU    │   │  │ (stdio)    │  │   │   500m–2000m CPU │  │  │
│  │  └─────────────┘   │  └────────────┘  │   └──────────────────┘  │  │
│  │         │          │   5Gi PVC DB     │                          │  │
│  │         │          │   512Mi–1Gi RAM  │   ┌──────────────────┐  │  │
│  │         │          │   500m–1000m CPU │   │      n8n         │  │  │
│  │         │          └──────────────────┘   │   :5678          │  │  │
│  │         │                  │              │   ClusterIP      │  │  │
│  │         └──────────────────┘              │   2Gi PVC        │  │  │
│  │                NGINX Ingress              └──────────────────┘  │  │
│  │                host: guardian.local                              │  │
│  │                host: n8n.local                                   │  │
│  └──────────────────────────────────────────────────────────────────┘  │
│                                                                         │
│  ┌──────────────────────────────────────────────────────────────────┐  │
│  │  Namespace: ollama                                                │  │
│  │                                                                  │  │
│  │  ┌─────────────────────────────────────────────────────────┐    │  │
│  │  │  Ollama (llama3.1:8b)  :11434                           │    │  │
│  │  │  ClusterIP: ollama-service.ollama.svc.cluster.local     │    │  │
│  │  └─────────────────────────────────────────────────────────┘    │  │
│  └──────────────────────────────────────────────────────────────────┘  │
│                                                                         │
│  Registry: localhost:32000 (MicroK8s built-in)                         │
│  MetalLB:  192.168.1.54                                                 │
│  Ingress:  ingressClassName: public  (MicroK8s uses "public", not       │
│            "nginx")                                                     │
└─────────────────────────────────────────────────────────────────────────┘

Developer machine ──[ guardian.local ]──► MetalLB ──► NGINX Ingress
                                                         /api → Backend :3001
                                                         /    → Frontend :80

[Phase 2 addition]
Twilio ──HTTPS──► ngrok public URL ──► MetalLB ──► /api/webhook/twilio → Backend :3001
```

#### Network flows

```text
[Browser]──HTTPS──►[guardian.local/]────────────────►[Frontend :80]
[Browser]──HTTPS──►[guardian.local/api/*]────────────►[Backend :3001]
                                                              │
                              ┌───────────────────────────────┼──┐
                              │                               │  │
                    [FHIR :8080]    [Ollama :11434]    [SQLite PVC]
                              │             ▲
                              │             │ MCP stdio (subprocess)
                              │      [MCP Server (subprocess)]
```

The MCP server runs as a **child process** of the backend (stdio transport), not as a separate pod. It is spawned on backend startup and shares the pod's resource limits.

---

### Scenarios (+1) — Key Use Cases

#### UC-1: Upcoming appointment imported and reminder queued

```text
1. Scheduler polls FHIR every hour
2. Finds 3 new booked appointments in the 7–14 day window
3. For each: inserts SCHEDULED → calls generateReminderMessage (LLM)
4. Stores reminder_text, transitions to REMINDER_QUEUED
5. Staff sees appointments in Queue tab with generated text preview
```

#### UC-2: Staff confirms appointment

```text
1. Staff clicks Confirm on a REMINDER_QUEUED appointment
2. POST /api/appointments/:id/confirm
3. Status → CONFIRMED, FHIR write-back (fulfilled), audit log
4. Appointment leaves the queue
```

#### UC-3: Patient reports a barrier (Phase 1 simulation)

```text
1. Staff clicks "Simulate: Help" on REMINDER_QUEUED appointment
2. POST /api/appointments/:id/simulate-reply {intent:"help"}
3. Route detects status == REMINDER_QUEUED; auto-advances:
     updateAppointmentStatus(AWAITING_RESPONSE)
     insertAuditEvent(REMINDER_SENT, simulate)
4. transition(AWAITING_RESPONSE, TASK_CREATED) → TASK_OPEN
5. Status → TASK_OPEN, task created with routing_target=navigator
6. Care navigator sees task in Queue tab
Audit trail: REMINDER_QUEUED | REMINDER_SENT | TASK_OPEN
```

#### UC-4: Non-response escalation

```text
1. Scheduler's detectNonResponse() runs every poll cycle
2. Finds appointments in AWAITING_RESPONSE older than 48h
3. Status → NON_RESPONSE
4. Fires HTTP POST to n8n escalation webhook (if configured)
5. n8n workflow can send a follow-up notification to the care navigator
```

---

## Data Model

### Entity-Relationship Diagram

```text
appointments
  PK id              UUID
     fhir_id         TEXT (UNIQUE)
     patient_phone   TEXT
     patient_language TEXT
     specialty       TEXT
     scheduled_at    TEXT (ISO 8601)
     reminder_text   TEXT NULL
     status          TEXT (CHECK constraint — 12 values)
     created_at      TEXT (ISO 8601)
     updated_at      TEXT (ISO 8601)
         │
         ├─── 1:N ───►  appointment_messages
         │                PK id              UUID
         │                FK appointment_id  → appointments.id
         │                   direction       TEXT (inbound|outbound)
         │                   channel         TEXT
         │                   content         TEXT
         │                   sent_at         TEXT (ISO 8601)
         │
         ├─── 1:N ───►  appointment_tasks
         │                PK id              UUID
         │                FK appointment_id  → appointments.id
         │                   task_type       TEXT
         │                   barrier_type    TEXT NULL
         │                   routing_target  TEXT NULL
         │                   status          TEXT (open|resolved|escalated)
         │                   created_at      TEXT (ISO 8601)
         │                   resolved_at     TEXT NULL
         │
         └─── 1:N ───►  audit_log
                          PK id              UUID
                          FK appointment_id  → appointments.id
                             event_type      TEXT
                             actor           TEXT
                             payload_json    TEXT (JSON)
                             created_at      TEXT (ISO 8601)

slots
  PK id                        UUID
     fhir_slot_id              TEXT NULL
     specialty                 TEXT
     start_at                  TEXT (ISO 8601)
     end_at                    TEXT (ISO 8601)
     status                    TEXT (available|offered|taken)
     offered_to_appointment_id UUID NULL → appointments.id
```

### Appointment status values and descriptions

| Status | Description |
| ------ | ----------- |
| `SCHEDULED` | Imported from FHIR, no reminder generated yet |
| `REMINDER_QUEUED` | LLM reminder text generated, not yet sent (Phase 1 end-state) |
| `REMINDER_SENT` | Message dispatched to patient via Twilio (Phase 2) |
| `AWAITING_RESPONSE` | Message sent, waiting for patient reply |
| `CONFIRMED` | Patient confirmed attendance — **terminal** |
| `CANCELLED` | Appointment cancelled by patient or staff — **terminal** |
| `CHANGE_REQUESTED` | Patient asked to reschedule |
| `HELP_REQUESTED` | Patient reported a barrier |
| `NON_RESPONSE` | No reply after `NON_RESPONSE_HOURS` |
| `TASK_OPEN` | Task created and routed to care team |
| `RECOVERED` | Slot given to another patient — **terminal** |
| `DNA` | Patient did not attend — **terminal** |

---

## State Machine Reference

```text
                       ┌──────────────┐
                       │  SCHEDULED   │
                       └──────┬───────┘
                     REMINDER_SENT
                              │
                       ┌──────▼───────┐
                       │REMINDER_QUEUED│  ◄── Phase 1 resting state
                       └──────┬────────┘
                     REMINDER_SENT (Phase 2)
                              │
                    ┌─────────▼──────────┐
                    │  AWAITING_RESPONSE  │
                    └────┬────┬────┬─────┘
               CONFIRMED │    │    │ HELP_REQUESTED
                         │    │    │
              ┌──────────┘    │    └─────────────┐
              ▼               │                   ▼
         ┌─────────┐  CHANGE  │         ┌──────────────────┐
         │CONFIRMED│  _REQ.   │         │  HELP_REQUESTED  │
         │(terminal)│         │         └────────┬─────────┘
         └─────────┘   ┌──────▼─────────┐  TASK_CREATED
                       │CHANGE_REQUESTED│        │
                       └──┬─────────────┘        ▼
              SLOT_OFFERED │            ┌───────────────┐
                           │            │   TASK_OPEN    │
              ┌────────────┘            └───────┬───────┘
              ▼                       TASK_RESOLVED
    back to AWAITING_RESPONSE                   │
                                                ▼
                                           CONFIRMED
              NON_RESPONSE (timer)
                    │
             ┌──────▼──────┐
             │ NON_RESPONSE │
             └──────┬───────┘
         DNA_MARKED │  SLOT_OFFERED → back to AWAITING_RESPONSE
                    ▼
              ┌─────────┐
              │   DNA   │
              │(terminal)│
              └─────────┘
```

Staff can force-confirm or force-cancel from certain non-terminal states (see `appointment-session.ts` transition map).

---

## Technology Stack

| Layer | Technology | Rationale |
| ----- | ---------- | --------- |
| Language | TypeScript 5 + tsx | Type safety; fast iteration without a build step |
| Backend runtime | Node.js 20 LTS | Single-threaded; well-suited to I/O-bound agentic tasks |
| HTTP framework | Express 4 | Minimal; factory pattern enables clean testing |
| Database | sql.js (WASM SQLite) | No separate DB process; PVC-backed file; transactional |
| LLM integration | MCP stdio transport | Decoupled; swappable; provider-agnostic `ILLMProvider` |
| LLM runtime | Ollama `llama3.1:8b` | Fully offline; runs on NUC hardware; no API cost |
| FHIR | HAPI FHIR R4 (local) | Standards-compliant; no governance overhead for synthetic data |
| Comms (Phase 2) | Twilio WhatsApp | Drop-in; no architecture change required |
| Workflow automation | n8n | Low-code escalation flows; self-hosted |
| Container runtime | MicroK8s | Lightweight k8s on single-node NUC |
| Image registry | MicroK8s localhost:32000 | Built-in; no external registry needed |
| Load balancer | MetalLB | L2 advertisement for home-lab cluster |
| Frontend | Vanilla JS + nginx | No framework dependencies; deployable as a static file |
| Testing | Vitest | Native ESM; `vi.hoisted()` for module mocks |
| FHIR data | FHIR R4 Appointment, Patient, Slot, Schedule | Standard NHS data model |

---

## Architecture Decision Records

### ADR-001: sql.js WASM SQLite over a standalone database

**Date:** 2026-07  
**Status:** Accepted

**Context**  
The JigsawFlux constraint requires MVPs deployable without a heavy engineering budget and, where possible, offline-capable. A standalone relational database (PostgreSQL, MySQL) requires a separate pod, network connection, authentication, and backup strategy.

**Decision**  
Use `sql.js` (SQLite compiled to WebAssembly) running in-process in the Node.js backend. The database file is persisted to a Kubernetes PersistentVolumeClaim on every write via a synchronous `persist()` call.

#### Consequences

- (+) No additional pod or service; single binary includes the database
- (+) Works completely offline; no network timeout risks
- (+) Trivial backup: copy the `.db` file from the PVC
- (-) Single-writer only — adequate for a single-pod pilot; not suitable for horizontal scaling
- (-) `persist()` on every write is synchronous and has modest I/O overhead at scale
- (-) `sql.js` types (`BindParams`) are stricter than raw SQLite drivers; requires explicit `string[]` typing for dynamic query parameters

**Alternatives considered:** PostgreSQL (too heavy), better-sqlite3 (native module, harder to containerise on ARM), Prisma (abstraction overhead not justified for this schema size).

---

### ADR-002: MCP stdio transport for LLM integration

**Date:** 2026-07  
**Status:** Accepted

**Context**  
The backend needs to call LLM inference for four distinct tasks (generate reminder, generate recovery message, parse patient response, classify barrier). The LLM provider may change (Ollama → Anthropic in a cloud variant; different model sizes for different tasks).

**Decision**  
Integrate via the **Model Context Protocol (MCP)** with a stdio transport. The MCP server runs as a child process of the backend. The `ILLMProvider` abstraction inside the MCP server means the LLM backend is switchable via environment variable without changing the tool contracts.

#### Consequences

- (+) Provider-agnostic — `LLM_PROVIDER=anthropic` works with zero code changes
- (+) Tool contracts are explicit JSON schema; versioned independently of the backend
- (+) MCP is an open standard with growing tooling ecosystem
- (-) Subprocess overhead (~30ms per tool invocation to spawn + communicate); acceptable for non-real-time reminder generation
- (-) Requires `MCPSessionManager` to handle reconnection if the subprocess dies

**Alternatives considered:** Direct HTTP to Ollama from the backend (simpler, but tightly couples provider choice to backend code); LangChain (too heavy, unnecessary abstraction layers).

---

### ADR-003: Pure function state machine for appointment transitions

**Date:** 2026-07  
**Status:** Accepted

**Context**  
Appointment state must never be mutated in ways that violate the clinical governance boundaries. For example, a `CONFIRMED` appointment must not be sent a second reminder; a `DNA` appointment must not be re-offered a slot. With multiple routes (confirm, cancel, simulate-reply, scheduler) all capable of changing status, race conditions and invalid transitions are a real risk.

**Decision**  
Implement `appointment-session.ts` as a **pure function** `transition(current, event) → AppointmentStatus | null`. A `null` return means the transition is not permitted; routes return HTTP 409. There is no mutable in-memory session map. All state is in SQLite.

#### Consequences

- (+) All valid state transitions are documented in one place and trivially testable
- (+) Routes cannot make arbitrary status changes — they must call `transition()` first
- (+) Adding new transitions requires editing one file; tests immediately catch regressions
- (-) Requires callers to always fetch the current status from DB before calling `transition()` — adds one SELECT per action

---

### ADR-004: Phase 1 web-only (no Twilio)

**Date:** 2026-07  
**Status:** Accepted

**Context**  
Setting up a Twilio WhatsApp sandbox requires ngrok (to expose the NUC's private IP to Twilio's webhook), a Twilio account, sandbox approval, and patients to whitelist their phone numbers. This friction delays meaningful testing of the agentic loop.

**Decision**  
Phase 1 ships with a `POST /api/appointments/:id/simulate-reply` endpoint. Staff trigger simulated patient replies (`confirm | cancel | change | help`) from the dashboard. This runs the full state machine, FHIR write-back, and audit log path. Twilio is a Phase 2 drop-in: add `TwilioClient` and `webhookRouter`; remove `simulate-reply`; no other architecture changes.

#### Consequences

- (+) Full agentic loop testable without any external accounts
- (+) Demonstrates the LLM-generated reminder text in the dashboard UI immediately
- (-) Cannot test real patient message variability until Phase 2
- (-) `simulate-reply` endpoint must be removed before production use

---

### ADR-005: Local HAPI FHIR R4 for appointment data

**Date:** 2026-07  
**Status:** Accepted

**Context**  
Two options for appointment data: connect to a real NHS system API (GP Connect, NHS Appointment Management API) or run a local FHIR server with synthetic data. NHS system API access requires Information Governance approval, clinical safety assessment, and DSP Toolkit compliance — months of lead time.

**Decision**  
Use a local `hapiproject/hapi:latest` FHIR R4 server seeded with 75 synthetic appointments. The `FhirClient` abstraction means the base URL is the only change needed when connecting to a real system later.

#### Consequences

- (+) Zero governance overhead for the pilot
- (+) Fully controllable test data via `scripts/seed-fhir.ts` (Node.js) or `scripts/seed-fhir.sh` (bash/curl only — runs directly on the NUC without installing Node.js)
- (+) FHIR R4 schema is identical to what a real NHS system would expose
- (-) No real patient data to validate LLM reminder quality
- (-) Switching to a real system requires DPIA, DCB0129/DCB0160, and IG approval

---

### ADR-006: FHIR write-back is fire-and-forget (non-blocking)

**Date:** 2026-07  
**Status:** Accepted

**Context**  
When staff confirm or cancel an appointment, the Guardian updates the FHIR record (`status: fulfilled | cancelled`). If the FHIR write fails (transient network error, HAPI FHIR restart), should this block the Guardian's own state update?

**Decision**  
FHIR write-back is **fire-and-forget** — it runs asynchronously with `.catch(err => console.warn(...))`. The Guardian's own state (SQLite) is updated immediately and is the source of truth for the agentic loop. The audit log records the Guardian's action regardless of FHIR write outcome.

#### Consequences

- (+) Guardian state is never stuck waiting for FHIR availability
- (+) All Guardian actions are auditable independently of FHIR
- (-) FHIR can be transiently out of sync with the Guardian; reconciliation is a future concern
- (-) Requires monitoring of WARN log lines in production to detect persistent FHIR write failures

---

### ADR-007: Vanilla JS frontend (no framework)

**Date:** 2026-07  
**Status:** Accepted

**Context**  
The staff dashboard is a simple two-tab queue view with a detail modal. It is served as static files from nginx. The deployment target is a home-lab cluster without a CI/CD pipeline for frontend builds.

**Decision**  
Use vanilla HTML + CSS + JavaScript. No build step, no framework, no bundler. The frontend is a PWA shell (`manifest.json` + `sw.js`) for potential future offline use.

#### Consequences

- (+) No npm build step in the Dockerfile; `COPY public/ /usr/share/nginx/html/` is the entire frontend build
- (+) Any staff member with browser devtools can inspect and debug
- (+) Works as a static file served from any web server
- (-) No TypeScript in the frontend — runtime errors are not caught at compile time
- (-) As the UI grows, lack of a component model will require discipline
- **Revisit at Phase 3** when the Tasks and Slots tabs are added — React/Svelte becomes justified at that complexity level

---

### ADR-008: imagePullPolicy Always for backend; SPRING_MAIN_ALLOW_CIRCULAR_REFERENCES for HAPI FHIR

**Date:** 2026-07  
**Status:** Accepted

**Context**  
Two deployment-specific issues were discovered during first deployment on MicroK8s:

1. The backend k8s manifest used `imagePullPolicy: IfNotPresent`. With the MicroK8s built-in registry (`localhost:32000`) and a fixed `:latest` tag, rolling restarts after a rebuild did not pull the updated image — the node used the locally cached layer.

2. HAPI FHIR (`hapiproject/hapi:latest`) enters `CrashLoopBackOff` on startup due to a Spring Boot circular bean dependency introduced in recent HAPI versions.

#### Decisions

1. Set `imagePullPolicy: Always` on the backend deployment. This ensures every pod restart fetches the current digest from the registry, which is the correct behaviour for a development cluster using a mutable `:latest` tag.
2. Add `SPRING_MAIN_ALLOW_CIRCULAR_REFERENCES=true` to the HAPI FHIR deployment environment. This is the standard workaround for the known HAPI circular dependency; it has no effect on FHIR server behaviour.

#### Consequences

- (+) `microk8s kubectl rollout restart` reliably picks up new backend images without a pod delete
- (+) HAPI FHIR starts cleanly on first apply
- (-) `imagePullPolicy: Always` adds a registry round-trip on every pod start (~100ms on LAN); acceptable in a single-node dev cluster
- **Note for production:** switch back to `imagePullPolicy: IfNotPresent` with versioned image tags (not `:latest`) for production to avoid accidental drift

---

### ADR-009: Rule-based intent parsing in Phase 2; LLM parsing deferred to Phase 3

**Date:** 2026-07 (planned)  
**Status:** Proposed

**Context**  
When a patient replies to a WhatsApp reminder, the system must classify their message into one of four intents: confirm, cancel, change, help. Two approaches are available:

- **Rule-based regex matching** — fast, deterministic, zero latency; handles the common cases (`1`, `yes`, `confirm`, etc.) that NHS patients are guided toward by the structured prompt
- **LLM intent parsing** — handles free-text replies, multi-language nuance, ambiguous phrasings; 3–8 seconds per call; requires Ollama reachability at reply time

**Decision**  
Phase 2 uses rule-based intent parsing. The reminder message ends with a numbered prompt (`1=Confirm 2=Cancel 3=Change date 4=Need help`), so the vast majority of replies will be single digits. The regex patterns cover the most common natural-language synonyms. Unknown responses send a re-prompt with the numbered list.

Phase 3 replaces the regex block with `mcp.parsePatientResponse(body)` — the MCP tool and `OllamaAdapter` method are already implemented; only the webhook route changes.

#### Consequences

- (+) Phase 2 webhook response time is sub-millisecond for intent classification
- (+) Zero dependency on Ollama being reachable at reply time
- (+) The transition to Phase 3 is a single-file change in `routes/webhook.ts`
- (-) Cannot handle free-text replies in Phase 2 (patients who ignore the prompt get a re-prompt)
- (-) Non-English replies are not classified in Phase 2 (deferred to Phase 3)

---

### ADR-010: ngrok for Phase 2 webhook exposure; not required for Phase 1 or Phase 3+

**Date:** 2026-07 (planned)  
**Status:** Proposed

**Context**  
The NUC runs on a private home-lab network (`192.168.1.x`). Twilio must deliver inbound WhatsApp replies to a publicly reachable HTTPS endpoint. Options:

1. **ngrok** — tunnels a public HTTPS URL to the local cluster; free tier available; requires an auth token
2. **Port-forward on router** — exposes the NUC's MetalLB IP directly; requires a static public IP and router configuration; security risk
3. **Cloud reverse proxy** (Cloudflare Tunnel, etc.) — persistent, no auth token needed; more complex setup
4. **Move to cloud** — defeats the JigsawFlux offline/low-cost constraint

**Decision**  
Use ngrok for Phase 2 (sandbox/pilot). ngrok is installed on the NUC as a system service, tunnelling to the MetalLB address. The public URL is set in `TWILIO_WEBHOOK_URL` and the Twilio Console sandbox config.

ngrok is not needed for Phase 1 (no inbound webhook) or Phase 3+ (same ngrok tunnel continues). If the pilot moves to a production ISP with a static IP, ngrok can be replaced with direct port-forwarding or Cloudflare Tunnel.

#### Consequences

- (+) Phase 2 is operational within an hour of obtaining a Twilio sandbox account
- (+) No router or firewall changes needed
- (+) Twilio signature verification (`X-Twilio-Signature`) protects the endpoint regardless of how it is exposed
- (-) ngrok free tier generates a new URL on each restart; `TWILIO_WEBHOOK_URL` and the Twilio Console config must be updated on each ngrok restart
- **Mitigation:** run ngrok as a systemd service with a fixed authtoken; consider paid ngrok plan for a stable subdomain in a longer pilot
