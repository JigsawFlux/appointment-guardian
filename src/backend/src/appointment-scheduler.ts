import axios from 'axios';
import type { FhirClient } from './fhir-client.js';
import type { MCPSessionManager } from './mcp-session.js';
import {
  getAppointmentByFhirId,
  insertAppointment,
  updateAppointmentStatus,
  insertMessage,
  insertAuditEvent,
  listAppointmentsAwaitingResponseBefore,
} from './db.js';

export class AppointmentScheduler {
  private pollTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private deps: {
      fhirClient: FhirClient;
      mcp: MCPSessionManager;
      pollIntervalMs: number;
      nonResponseHours: number;
      n8nEscalationUrl: string;
    }
  ) {}

  start(): void {
    this.runPoll().catch(err => console.error('[Scheduler] Initial poll error:', err));
    this.pollTimer = setInterval(() => {
      this.runPoll().catch(err => console.error('[Scheduler] Poll error:', err));
    }, this.deps.pollIntervalMs);
  }

  stop(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async runPoll(): Promise<void> {
    console.log('[Scheduler] Poll started');
    await this.importAppointments();
    await this.detectNonResponse();
    console.log('[Scheduler] Poll complete');
  }

  private async importAppointments(): Promise<void> {
    const incoming = await this.deps.fhirClient.getUpcomingAppointments(7);
    console.log(`[Scheduler] ${incoming.length} upcoming appointment(s) from FHIR`);

    for (const a of incoming) {
      const existing = getAppointmentByFhirId(a.fhirId);

      if (existing && existing.status !== 'SCHEDULED') {
        continue;
      }

      let appointmentId: string;

      if (!existing) {
        const inserted = insertAppointment({
          fhir_id: a.fhirId,
          patient_phone: a.patientPhone,
          patient_language: a.patientLanguage,
          specialty: a.specialty,
          scheduled_at: a.scheduledAt,
          reminder_text: null,
          status: 'SCHEDULED',
        });
        appointmentId = inserted.id;
      } else {
        appointmentId = existing.id;
      }

      let reminderText: string;
      try {
        reminderText = await this.deps.mcp.generateReminderMessage(
          { specialty: a.specialty, scheduledAt: a.scheduledAt },
          a.patientLanguage
        );
      } catch (err) {
        console.error(`[Scheduler] Failed to generate reminder for ${appointmentId}:`, err);
        reminderText = this.fallbackReminderText(a.specialty, a.scheduledAt);
      }

      updateAppointmentStatus(appointmentId, 'REMINDER_QUEUED', reminderText);

      insertMessage({
        appointment_id: appointmentId,
        direction: 'outbound',
        channel: 'web',
        content: reminderText,
        sent_at: new Date().toISOString(),
      });

      insertAuditEvent({
        appointment_id: appointmentId,
        event_type: 'REMINDER_QUEUED',
        actor: 'scheduler',
        payload_json: JSON.stringify({
          specialty: a.specialty,
          scheduledAt: a.scheduledAt,
          language: a.patientLanguage,
        }),
      });

      console.log(`[Scheduler] Queued reminder for appointment ${appointmentId} (${a.specialty})`);
    }
  }

  private async detectNonResponse(): Promise<void> {
    const cutoff = new Date(
      Date.now() - this.deps.nonResponseHours * 3_600_000
    ).toISOString();

    const stale = listAppointmentsAwaitingResponseBefore(cutoff);
    if (!stale.length) return;

    console.log(`[Scheduler] ${stale.length} non-response appointment(s) detected`);

    for (const appt of stale) {
      updateAppointmentStatus(appt.id, 'NON_RESPONSE');
      insertAuditEvent({
        appointment_id: appt.id,
        event_type: 'NON_RESPONSE',
        actor: 'scheduler',
        payload_json: JSON.stringify({ cutoffHours: this.deps.nonResponseHours }),
      });

      if (this.deps.n8nEscalationUrl) {
        try {
          await axios.post(
            this.deps.n8nEscalationUrl,
            {
              appointmentId: appt.id,
              specialty: appt.specialty,
              scheduledAt: appt.scheduled_at,
              phone: appt.patient_phone,
              reason: 'non_response',
            },
            { timeout: 5000 }
          );
        } catch (err) {
          console.warn(`[Scheduler] n8n escalation failed for ${appt.id}:`, err);
        }
      }
    }
  }

  private fallbackReminderText(specialty: string, scheduledAt: string): string {
    const date = new Date(scheduledAt).toLocaleDateString('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long',
    });
    return `You have a ${specialty} appointment on ${date}. Reply: 1=Confirm 2=Cancel 3=Change date 4=Need help`;
  }
}
