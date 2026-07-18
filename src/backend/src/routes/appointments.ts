import { Router, Request, Response } from 'express';
import type { MCPSessionManager } from '../mcp-session.js';
import type { FhirClient } from '../fhir-client.js';
import {
  getAppointment,
  updateAppointmentStatus,
  listAppointments,
  insertTask,
  insertAuditEvent,
  listMessages,
  listTasks,
  listAuditEvents,
  type AppointmentStatus,
} from '../db.js';
import { transition, canReceivePatientReply } from '../appointment-session.js';

const QUEUE_STATUSES: AppointmentStatus[] = [
  'REMINDER_QUEUED',
  'AWAITING_RESPONSE',
  'HELP_REQUESTED',
  'CHANGE_REQUESTED',
  'TASK_OPEN',
  'NON_RESPONSE',
];

export function appointmentsRouter(
  _mcp: MCPSessionManager,
  fhirClient: FhirClient
): Router {
  const router = Router();

  // ── GET /api/appointments ──────────────────────────────────────────────────
  router.get('/', (req: Request, res: Response) => {
    const { status, specialty } = req.query as { status?: string; specialty?: string };
    const appointments = listAppointments({
      status: status as AppointmentStatus | undefined,
      specialty,
    });
    res.json(appointments);
  });

  // ── GET /api/appointments/queue ────────────────────────────────────────────
  router.get('/queue', (_req: Request, res: Response) => {
    const appointments = listAppointments({ status: QUEUE_STATUSES });
    res.json(appointments);
  });

  // ── GET /api/appointments/:id ──────────────────────────────────────────────
  router.get('/:id', (req: Request, res: Response) => {
    const appt = getAppointment(req.params.id);
    if (!appt) return res.status(404).json({ error: 'Appointment not found' });

    const messages = listMessages(appt.id);
    const tasks = listTasks({ appointment_id: appt.id });
    const audit = listAuditEvents(appt.id);

    res.json({ ...appt, messages, tasks, audit });
  });

  // ── POST /api/appointments/:id/confirm ─────────────────────────────────────
  router.post('/:id/confirm', async (req: Request, res: Response) => {
    await applyIntent(req.params.id, 'CONFIRMED', 'staff', fhirClient, res);
  });

  // ── POST /api/appointments/:id/cancel ──────────────────────────────────────
  router.post('/:id/cancel', async (req: Request, res: Response) => {
    await applyIntent(req.params.id, 'CANCELLED', 'staff', fhirClient, res);
  });

  // ── POST /api/appointments/:id/dna ─────────────────────────────────────────
  router.post('/:id/dna', (req: Request, res: Response) => {
    const appt = getAppointment(req.params.id);
    if (!appt) return res.status(404).json({ error: 'Appointment not found' });

    const newStatus = transition(appt.status, 'DNA_MARKED');
    if (!newStatus) {
      return res.status(409).json({
        error: `Cannot mark as DNA from status ${appt.status}`,
      });
    }

    updateAppointmentStatus(appt.id, 'DNA');
    insertAuditEvent({
      appointment_id: appt.id,
      event_type: 'DNA',
      actor: 'staff',
      payload_json: JSON.stringify({ previousStatus: appt.status }),
    });

    res.json({ appointmentId: appt.id, status: 'DNA' });
  });

  // ── POST /api/appointments/:id/simulate-reply (Phase 1 dev endpoint) ───────
  router.post('/:id/simulate-reply', async (req: Request, res: Response) => {
    const { intent } = req.body as {
      intent?: 'confirm' | 'cancel' | 'change' | 'help';
    };

    if (!intent || !['confirm', 'cancel', 'change', 'help'].includes(intent)) {
      return res.status(400).json({
        error: 'intent must be one of: confirm, cancel, change, help',
      });
    }

    const appt = getAppointment(req.params.id);
    if (!appt) return res.status(404).json({ error: 'Appointment not found' });

    // Phase 1: if reminder is queued but not yet "sent", auto-advance to AWAITING_RESPONSE
    // to simulate the full flow (REMINDER_QUEUED → AWAITING_RESPONSE → patient reply)
    let currentStatus = appt.status;
    if (currentStatus === 'REMINDER_QUEUED') {
      updateAppointmentStatus(appt.id, 'AWAITING_RESPONSE');
      insertAuditEvent({ appointment_id: appt.id, event_type: 'REMINDER_SENT', actor: 'simulate', payload_json: '{"note":"auto-advanced for Phase 1 demo"}' });
      currentStatus = 'AWAITING_RESPONSE';
    }

    if (!canReceivePatientReply(currentStatus)) {
      return res.status(409).json({
        error: `Appointment in status ${currentStatus} cannot receive a simulated reply`,
      });
    }

    const eventMap: Record<string, Parameters<typeof transition>[1]> = {
      confirm: 'CONFIRMED',
      cancel: 'CANCELLED',
      change: 'CHANGE_REQUESTED',
      help: 'TASK_CREATED',
    };

    const event = eventMap[intent];
    const newStatus = transition(currentStatus, event);

    if (!newStatus) {
      return res.status(409).json({
        error: `Transition ${appt.status} + ${event} is not permitted`,
      });
    }

    updateAppointmentStatus(appt.id, newStatus);

    if (intent === 'help') {
      insertTask({
        appointment_id: appt.id,
        task_type: 'barrier_support',
        barrier_type: null,
        routing_target: 'navigator',
        status: 'open',
      });
    }

    if (intent === 'cancel') {
      fhirClient.updateAppointmentStatus(appt.fhir_id, 'cancelled').catch(err => {
        console.warn('[appointments] FHIR cancel write-back failed:', err);
      });
    }

    if (intent === 'confirm') {
      fhirClient.updateAppointmentStatus(appt.fhir_id, 'fulfilled').catch(err => {
        console.warn('[appointments] FHIR confirm write-back failed:', err);
      });
    }

    insertAuditEvent({
      appointment_id: appt.id,
      event_type: newStatus,
      actor: 'staff_simulation',
      payload_json: JSON.stringify({ intent, previousStatus: appt.status }),
    });

    res.json({ appointmentId: appt.id, previousStatus: appt.status, newStatus, intent });
  });

  return router;
}

// ── Shared helper ──────────────────────────────────────────────────────────────
async function applyIntent(
  appointmentId: string,
  newStatus: 'CONFIRMED' | 'CANCELLED',
  actor: string,
  fhirClient: FhirClient,
  res: Response
): Promise<void> {
  const appt = getAppointment(appointmentId);
  if (!appt) { res.status(404).json({ error: 'Appointment not found' }); return; }

  updateAppointmentStatus(appt.id, newStatus);

  const fhirStatus = newStatus === 'CONFIRMED' ? 'fulfilled' : 'cancelled';
  fhirClient.updateAppointmentStatus(appt.fhir_id, fhirStatus).catch(err => {
    console.warn(`[appointments] FHIR write-back failed (${fhirStatus}):`, err);
  });

  insertAuditEvent({
    appointment_id: appt.id,
    event_type: newStatus,
    actor,
    payload_json: JSON.stringify({ previousStatus: appt.status }),
  });

  res.json({ appointmentId: appt.id, status: newStatus });
}
