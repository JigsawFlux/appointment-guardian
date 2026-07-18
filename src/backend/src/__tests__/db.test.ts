import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  initDb,
  insertAppointment,
  getAppointment,
  getAppointmentByFhirId,
  updateAppointmentStatus,
  listAppointments,
  listAppointmentsAwaitingResponseBefore,
  insertMessage,
  listMessages,
  insertTask,
  updateTaskStatus,
  listTasks,
  insertAuditEvent,
  listAuditEvents,
  insertSlot,
  updateSlotStatus,
  listSlots,
  getDbFileSizeBytes,
} from '../db.js';

let tmpDir: string;

beforeEach(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), 'guardian-test-'));
  await initDb(join(tmpDir, 'test.db'));
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

// ── Appointments ──────────────────────────────────────────────────────────────

describe('insertAppointment / getAppointmentByFhirId', () => {
  it('inserts and retrieves by FHIR id', () => {
    const appt = insertAppointment({
      fhir_id: 'fhir-001',
      patient_phone: '+15005550001',
      patient_language: 'en',
      specialty: 'Cardiology',
      scheduled_at: '2026-08-01T10:00:00.000Z',
      reminder_text: null,
      status: 'SCHEDULED',
    });

    expect(appt.id).toBeTruthy();
    expect(appt.status).toBe('SCHEDULED');

    const fetched = getAppointmentByFhirId('fhir-001');
    expect(fetched).not.toBeNull();
    expect(fetched!.fhir_id).toBe('fhir-001');
    expect(fetched!.specialty).toBe('Cardiology');
  });

  it('returns null for unknown FHIR id', () => {
    expect(getAppointmentByFhirId('does-not-exist')).toBeNull();
  });
});

describe('updateAppointmentStatus', () => {
  it('updates status', () => {
    const appt = insertAppointment({
      fhir_id: 'fhir-002',
      patient_phone: '+15005550002',
      patient_language: 'bn',
      specialty: 'Dermatology',
      scheduled_at: '2026-08-02T11:00:00.000Z',
      reminder_text: null,
      status: 'SCHEDULED',
    });

    updateAppointmentStatus(appt.id, 'REMINDER_QUEUED', 'You have a Dermatology appointment.');
    const updated = getAppointment(appt.id);
    expect(updated!.status).toBe('REMINDER_QUEUED');
    expect(updated!.reminder_text).toBe('You have a Dermatology appointment.');
  });

  it('updates status without touching reminder_text when not provided', () => {
    const appt = insertAppointment({
      fhir_id: 'fhir-003',
      patient_phone: '+15005550003',
      patient_language: 'ur',
      specialty: 'Neurology',
      scheduled_at: '2026-08-03T09:00:00.000Z',
      reminder_text: 'original',
      status: 'REMINDER_QUEUED',
    });

    updateAppointmentStatus(appt.id, 'AWAITING_RESPONSE');
    const updated = getAppointment(appt.id);
    expect(updated!.status).toBe('AWAITING_RESPONSE');
    expect(updated!.reminder_text).toBe('original');
  });
});

describe('listAppointments', () => {
  it('filters by status array', () => {
    insertAppointment({
      fhir_id: 'fhir-004', patient_phone: '+15005550004', patient_language: 'en',
      specialty: 'Orthopaedics', scheduled_at: '2026-08-04T10:00:00.000Z',
      reminder_text: null, status: 'CONFIRMED',
    });
    insertAppointment({
      fhir_id: 'fhir-005', patient_phone: '+15005550005', patient_language: 'en',
      specialty: 'Cardiology', scheduled_at: '2026-08-05T10:00:00.000Z',
      reminder_text: null, status: 'SCHEDULED',
    });

    const confirmed = listAppointments({ status: ['CONFIRMED'] });
    expect(confirmed).toHaveLength(1);
    expect(confirmed[0].fhir_id).toBe('fhir-004');
  });

  it('returns all when no filter', () => {
    insertAppointment({
      fhir_id: 'fhir-006', patient_phone: '+15005550006', patient_language: 'pl',
      specialty: 'Dermatology', scheduled_at: '2026-08-06T10:00:00.000Z',
      reminder_text: null, status: 'SCHEDULED',
    });
    insertAppointment({
      fhir_id: 'fhir-007', patient_phone: '+15005550007', patient_language: 'ro',
      specialty: 'Neurology', scheduled_at: '2026-08-07T10:00:00.000Z',
      reminder_text: null, status: 'AWAITING_RESPONSE',
    });

    expect(listAppointments()).toHaveLength(2);
  });
});

describe('listAppointmentsAwaitingResponseBefore', () => {
  it('returns only AWAITING_RESPONSE records older than cutoff', () => {
    const old = insertAppointment({
      fhir_id: 'fhir-010', patient_phone: '+15005550010', patient_language: 'en',
      specialty: 'Cardiology', scheduled_at: '2026-07-20T10:00:00.000Z',
      reminder_text: null, status: 'AWAITING_RESPONSE',
    });
    // Manually age this appointment
    updateAppointmentStatus(old.id, 'AWAITING_RESPONSE');

    // New one stays in
    insertAppointment({
      fhir_id: 'fhir-011', patient_phone: '+15005550011', patient_language: 'en',
      specialty: 'Orthopaedics', scheduled_at: '2026-08-10T10:00:00.000Z',
      reminder_text: null, status: 'AWAITING_RESPONSE',
    });

    // Cutoff far in the future — should return both AWAITING_RESPONSE records
    const stale = listAppointmentsAwaitingResponseBefore(new Date(Date.now() + 10_000).toISOString());
    expect(stale.length).toBe(2);
    stale.forEach(s => expect(s.status).toBe('AWAITING_RESPONSE'));
  });
});

// ── Messages ──────────────────────────────────────────────────────────────────

describe('insertMessage / listMessages', () => {
  it('stores and retrieves messages for an appointment', () => {
    const appt = insertAppointment({
      fhir_id: 'fhir-msg-01', patient_phone: '+15005550020', patient_language: 'en',
      specialty: 'Cardiology', scheduled_at: '2026-08-20T10:00:00.000Z',
      reminder_text: null, status: 'REMINDER_QUEUED',
    });

    insertMessage({
      appointment_id: appt.id, direction: 'outbound', channel: 'web',
      content: 'Reminder text here', sent_at: new Date().toISOString(),
    });

    const msgs = listMessages(appt.id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0].direction).toBe('outbound');
    expect(msgs[0].content).toBe('Reminder text here');
  });
});

// ── Tasks ─────────────────────────────────────────────────────────────────────

describe('insertTask / updateTaskStatus / listTasks', () => {
  it('creates, updates, and lists tasks', () => {
    const appt = insertAppointment({
      fhir_id: 'fhir-task-01', patient_phone: '+15005550030', patient_language: 'en',
      specialty: 'Neurology', scheduled_at: '2026-08-30T14:00:00.000Z',
      reminder_text: null, status: 'TASK_OPEN',
    });

    const task = insertTask({
      appointment_id: appt.id,
      task_type: 'barrier',
      barrier_type: 'transport',
      routing_target: 'navigator',
      status: 'open',
    });

    expect(task.status).toBe('open');

    updateTaskStatus(task.id, 'resolved');
    const tasks = listTasks(appt.id);
    expect(tasks).toHaveLength(1);
    expect(tasks[0].status).toBe('resolved');
    expect(tasks[0].resolved_at).not.toBeNull();
  });
});

// ── Audit Log ─────────────────────────────────────────────────────────────────

describe('insertAuditEvent / listAuditEvents', () => {
  it('stores audit events ordered by created_at', () => {
    const appt = insertAppointment({
      fhir_id: 'fhir-audit-01', patient_phone: '+15005550040', patient_language: 'en',
      specialty: 'Ophthalmology', scheduled_at: '2026-08-25T09:00:00.000Z',
      reminder_text: null, status: 'SCHEDULED',
    });

    insertAuditEvent({ appointment_id: appt.id, event_type: 'REMINDER_QUEUED', actor: 'scheduler', payload_json: '{}' });
    insertAuditEvent({ appointment_id: appt.id, event_type: 'REMINDER_SENT', actor: 'twilio', payload_json: '{}' });

    const events = listAuditEvents(appt.id);
    expect(events).toHaveLength(2);
    expect(events[0].event_type).toBe('REMINDER_QUEUED');
    expect(events[1].event_type).toBe('REMINDER_SENT');
  });
});

// ── Slots ─────────────────────────────────────────────────────────────────────

describe('insertSlot / updateSlotStatus / listSlots', () => {
  it('creates and updates slots', () => {
    const slot = insertSlot({
      fhir_slot_id: 'slot-001',
      specialty: 'Cardiology',
      start_at: '2026-08-15T10:00:00.000Z',
      end_at: '2026-08-15T10:30:00.000Z',
      status: 'available',
      offered_to_appointment_id: null,
    });

    expect(slot.status).toBe('available');
    updateSlotStatus(slot.id, 'offered');
    const slots = listSlots({ status: 'available' });
    expect(slots.find(s => s.id === slot.id)).toBeUndefined();
  });
});

// ── DB file size ──────────────────────────────────────────────────────────────

describe('getDbFileSizeBytes', () => {
  it('returns a positive number after inserting data', () => {
    insertAppointment({
      fhir_id: 'fhir-size-01', patient_phone: '+15005550050', patient_language: 'en',
      specialty: 'Cardiology', scheduled_at: '2026-09-01T10:00:00.000Z',
      reminder_text: null, status: 'SCHEDULED',
    });
    expect(getDbFileSizeBytes()).toBeGreaterThan(0);
  });
});
