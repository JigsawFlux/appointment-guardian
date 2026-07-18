import initSqlJs, { Database } from 'sql.js';
import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuidv4 } from 'uuid';

// ── Status types ──────────────────────────────────────────────────────────────

export type AppointmentStatus =
  | 'SCHEDULED'
  | 'REMINDER_QUEUED'
  | 'REMINDER_SENT'
  | 'AWAITING_RESPONSE'
  | 'CONFIRMED'
  | 'CANCELLED'
  | 'CHANGE_REQUESTED'
  | 'HELP_REQUESTED'
  | 'NON_RESPONSE'
  | 'RECOVERED'
  | 'DNA'
  | 'TASK_OPEN';

export type TaskStatus = 'open' | 'resolved' | 'escalated';
export type TaskRoutingTarget = 'navigator' | 'booking_team' | 'clinical';
export type SlotStatus = 'available' | 'offered' | 'taken';

// ── Interfaces ────────────────────────────────────────────────────────────────

export interface Appointment {
  id: string;
  fhir_id: string;
  patient_phone: string;
  patient_language: string;
  specialty: string;
  scheduled_at: string;
  reminder_text: string | null;
  status: AppointmentStatus;
  created_at: string;
  updated_at: string;
}

export interface AppointmentMessage {
  id: string;
  appointment_id: string;
  direction: 'inbound' | 'outbound';
  channel: string;
  content: string;
  sent_at: string;
}

export interface AppointmentTask {
  id: string;
  appointment_id: string;
  task_type: string;
  barrier_type: string | null;
  routing_target: TaskRoutingTarget | null;
  status: TaskStatus;
  created_at: string;
  resolved_at: string | null;
}

export interface AuditEvent {
  id: string;
  appointment_id: string;
  event_type: string;
  actor: string;
  payload_json: string;
  created_at: string;
}

export interface Slot {
  id: string;
  fhir_slot_id: string | null;
  specialty: string;
  start_at: string;
  end_at: string;
  status: SlotStatus;
  offered_to_appointment_id: string | null;
}

// ── Schema ────────────────────────────────────────────────────────────────────

const SCHEMA = `
CREATE TABLE IF NOT EXISTS appointments (
  id TEXT PRIMARY KEY,
  fhir_id TEXT UNIQUE NOT NULL,
  patient_phone TEXT NOT NULL,
  patient_language TEXT DEFAULT 'en',
  specialty TEXT,
  scheduled_at TEXT NOT NULL,
  reminder_text TEXT,
  status TEXT CHECK(status IN (
    'SCHEDULED','REMINDER_QUEUED','REMINDER_SENT','AWAITING_RESPONSE','CONFIRMED',
    'CANCELLED','CHANGE_REQUESTED','HELP_REQUESTED',
    'NON_RESPONSE','RECOVERED','DNA','TASK_OPEN'
  )) DEFAULT 'SCHEDULED',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS appointment_messages (
  id TEXT PRIMARY KEY,
  appointment_id TEXT NOT NULL REFERENCES appointments(id),
  direction TEXT CHECK(direction IN ('inbound','outbound')) NOT NULL,
  channel TEXT DEFAULT 'web',
  content TEXT NOT NULL,
  sent_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS appointment_tasks (
  id TEXT PRIMARY KEY,
  appointment_id TEXT NOT NULL REFERENCES appointments(id),
  task_type TEXT NOT NULL,
  barrier_type TEXT,
  routing_target TEXT CHECK(routing_target IN ('navigator','booking_team','clinical')),
  status TEXT CHECK(status IN ('open','resolved','escalated')) DEFAULT 'open',
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  appointment_id TEXT NOT NULL REFERENCES appointments(id),
  event_type TEXT NOT NULL,
  actor TEXT NOT NULL,
  payload_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS slots (
  id TEXT PRIMARY KEY,
  fhir_slot_id TEXT UNIQUE,
  specialty TEXT NOT NULL,
  start_at TEXT NOT NULL,
  end_at TEXT NOT NULL,
  status TEXT CHECK(status IN ('available','offered','taken')) DEFAULT 'available',
  offered_to_appointment_id TEXT REFERENCES appointments(id)
);
`;

let db: Database;
let dbPath: string;

export async function initDb(filePath: string): Promise<void> {
  dbPath = filePath;
  const SQL = await initSqlJs();
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  if (fs.existsSync(filePath)) {
    const fileBuffer = fs.readFileSync(filePath);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  db.run(SCHEMA);
  persist();
  console.log(`[DB] Initialized at ${filePath}`);
}

function persist(): void {
  fs.writeFileSync(dbPath, Buffer.from(db.export()));
}

function now(): string {
  return new Date().toISOString();
}

// ── Appointments ──────────────────────────────────────────────────────────────

export function insertAppointment(
  data: Omit<Appointment, 'id' | 'created_at' | 'updated_at'>
): Appointment {
  const id = uuidv4();
  const ts = now();
  db.run(
    `INSERT INTO appointments
      (id, fhir_id, patient_phone, patient_language, specialty, scheduled_at, reminder_text, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, data.fhir_id, data.patient_phone, data.patient_language ?? 'en',
     data.specialty ?? null, data.scheduled_at, data.reminder_text ?? null,
     data.status ?? 'SCHEDULED', ts, ts]
  );
  persist();
  return { id, ...data, created_at: ts, updated_at: ts };
}

export function updateAppointmentStatus(
  id: string,
  status: AppointmentStatus,
  reminderText?: string
): void {
  const ts = now();
  if (reminderText !== undefined) {
    db.run(
      `UPDATE appointments SET status = ?, reminder_text = ?, updated_at = ? WHERE id = ?`,
      [status, reminderText, ts, id]
    );
  } else {
    db.run(
      `UPDATE appointments SET status = ?, updated_at = ? WHERE id = ?`,
      [status, ts, id]
    );
  }
  persist();
}

export function getAppointment(id: string): Appointment | null {
  const stmt = db.prepare(`SELECT * FROM appointments WHERE id = ?`);
  stmt.bind([id]);
  if (stmt.step()) return stmt.getAsObject() as unknown as Appointment;
  return null;
}

export function getAppointmentByFhirId(fhirId: string): Appointment | null {
  const stmt = db.prepare(`SELECT * FROM appointments WHERE fhir_id = ?`);
  stmt.bind([fhirId]);
  if (stmt.step()) return stmt.getAsObject() as unknown as Appointment;
  return null;
}

export function getAppointmentByPhone(phone: string): Appointment | null {
  const stmt = db.prepare(
    `SELECT * FROM appointments WHERE patient_phone = ?
     AND status NOT IN ('CONFIRMED','CANCELLED','DNA','RECOVERED')
     ORDER BY scheduled_at ASC LIMIT 1`
  );
  stmt.bind([phone]);
  if (stmt.step()) return stmt.getAsObject() as unknown as Appointment;
  return null;
}

export function listAppointments(filters?: {
  status?: AppointmentStatus | AppointmentStatus[];
  specialty?: string;
}): Appointment[] {
  let sql = `SELECT * FROM appointments WHERE 1=1`;
  const params: string[] = [];

  if (filters?.status) {
    if (Array.isArray(filters.status)) {
      const placeholders = filters.status.map(() => '?').join(',');
      sql += ` AND status IN (${placeholders})`;
      params.push(...filters.status);
    } else {
      sql += ` AND status = ?`;
      params.push(filters.status);
    }
  }
  if (filters?.specialty) {
    sql += ` AND specialty = ?`;
    params.push(filters.specialty);
  }
  sql += ` ORDER BY scheduled_at ASC`;

  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const rows: Appointment[] = [];
  while (stmt.step()) rows.push(stmt.getAsObject() as unknown as Appointment);
  return rows;
}

export function listAppointmentsAwaitingResponseBefore(cutoff: string): Appointment[] {
  const stmt = db.prepare(
    `SELECT * FROM appointments WHERE status = 'AWAITING_RESPONSE' AND updated_at < ?`
  );
  stmt.bind([cutoff]);
  const rows: Appointment[] = [];
  while (stmt.step()) rows.push(stmt.getAsObject() as unknown as Appointment);
  return rows;
}

// ── Messages ──────────────────────────────────────────────────────────────────

export function insertMessage(
  data: Omit<AppointmentMessage, 'id'>
): AppointmentMessage {
  const id = uuidv4();
  db.run(
    `INSERT INTO appointment_messages (id, appointment_id, direction, channel, content, sent_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, data.appointment_id, data.direction, data.channel ?? 'web', data.content, data.sent_at]
  );
  persist();
  return { id, ...data };
}

export function listMessages(appointmentId: string): AppointmentMessage[] {
  const stmt = db.prepare(
    `SELECT * FROM appointment_messages WHERE appointment_id = ? ORDER BY sent_at ASC`
  );
  stmt.bind([appointmentId]);
  const rows: AppointmentMessage[] = [];
  while (stmt.step()) rows.push(stmt.getAsObject() as unknown as AppointmentMessage);
  return rows;
}

// ── Tasks ─────────────────────────────────────────────────────────────────────

export function insertTask(
  data: Omit<AppointmentTask, 'id' | 'created_at' | 'resolved_at'>
): AppointmentTask {
  const id = uuidv4();
  const ts = now();
  db.run(
    `INSERT INTO appointment_tasks
      (id, appointment_id, task_type, barrier_type, routing_target, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, data.appointment_id, data.task_type, data.barrier_type ?? null,
     data.routing_target ?? null, data.status ?? 'open', ts]
  );
  persist();
  return { id, ...data, created_at: ts, resolved_at: null };
}

export function updateTaskStatus(
  id: string,
  status: TaskStatus,
  resolvedAt?: string
): void {
  const finalResolvedAt = resolvedAt ?? (status === 'resolved' || status === 'escalated' ? now() : null);
  db.run(
    `UPDATE appointment_tasks SET status = ?, resolved_at = ? WHERE id = ?`,
    [status, finalResolvedAt, id]
  );
  persist();
}

export function listTasks(filters?: {
  status?: TaskStatus;
  routing_target?: TaskRoutingTarget;
  appointment_id?: string;
}): AppointmentTask[] {
  let sql = `SELECT * FROM appointment_tasks WHERE 1=1`;
  const params: string[] = [];
  if (filters?.status) { sql += ` AND status = ?`; params.push(filters.status); }
  if (filters?.routing_target) { sql += ` AND routing_target = ?`; params.push(filters.routing_target); }
  if (filters?.appointment_id) { sql += ` AND appointment_id = ?`; params.push(filters.appointment_id); }
  sql += ` ORDER BY created_at DESC`;
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params as string[]);
  const rows: AppointmentTask[] = [];
  while (stmt.step()) rows.push(stmt.getAsObject() as unknown as AppointmentTask);
  return rows;
}

// ── Audit log ─────────────────────────────────────────────────────────────────

export function insertAuditEvent(
  data: Omit<AuditEvent, 'id' | 'created_at'>
): AuditEvent {
  const id = uuidv4();
  const ts = now();
  db.run(
    `INSERT INTO audit_log (id, appointment_id, event_type, actor, payload_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [id, data.appointment_id, data.event_type, data.actor,
     data.payload_json ?? '{}', ts]
  );
  persist();
  return { id, ...data, created_at: ts };
}

export function listAuditEvents(appointmentId: string): AuditEvent[] {
  const stmt = db.prepare(
    `SELECT * FROM audit_log WHERE appointment_id = ? ORDER BY created_at ASC`
  );
  stmt.bind([appointmentId]);
  const rows: AuditEvent[] = [];
  while (stmt.step()) rows.push(stmt.getAsObject() as unknown as AuditEvent);
  return rows;
}

// ── Slots ─────────────────────────────────────────────────────────────────────

export function insertSlot(data: Omit<Slot, 'id'>): Slot {
  const id = uuidv4();
  db.run(
    `INSERT INTO slots (id, fhir_slot_id, specialty, start_at, end_at, status, offered_to_appointment_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, data.fhir_slot_id ?? null, data.specialty, data.start_at, data.end_at,
     data.status ?? 'available', data.offered_to_appointment_id ?? null]
  );
  persist();
  return { id, ...data };
}

export function updateSlotStatus(
  id: string,
  status: SlotStatus,
  offeredToId?: string | null
): void {
  db.run(
    `UPDATE slots SET status = ?, offered_to_appointment_id = ? WHERE id = ?`,
    [status, offeredToId ?? null, id]
  );
  persist();
}

export function listSlots(filters?: {
  status?: SlotStatus;
  specialty?: string;
}): Slot[] {
  let sql = `SELECT * FROM slots WHERE 1=1`;
  const params: string[] = [];
  if (filters?.status) { sql += ` AND status = ?`; params.push(filters.status); }
  if (filters?.specialty) { sql += ` AND specialty = ?`; params.push(filters.specialty); }
  sql += ` ORDER BY start_at ASC`;
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const rows: Slot[] = [];
  while (stmt.step()) rows.push(stmt.getAsObject() as unknown as Slot);
  return rows;
}

export function getSlot(id: string): Slot | null {
  const stmt = db.prepare(`SELECT * FROM slots WHERE id = ?`);
  stmt.bind([id]);
  if (stmt.step()) return stmt.getAsObject() as unknown as Slot;
  return null;
}

// ── Utility ───────────────────────────────────────────────────────────────────

export function getDbFileSizeBytes(): number {
  try { return fs.statSync(dbPath).size; } catch { return 0; }
}
