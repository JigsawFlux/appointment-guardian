import axios from 'axios';

export interface AppointmentImport {
  fhirId: string;
  patientPhone: string;
  patientLanguage: string;
  specialty: string;
  scheduledAt: string;
}

export interface SlotImport {
  fhirSlotId: string;
  specialty: string;
  startAt: string;
  endAt: string;
}

interface FhirPatient {
  id: string;
  resourceType: 'Patient';
  telecom?: Array<{ system: string; value: string }>;
  communication?: Array<{
    preferred?: boolean;
    language: { coding: Array<{ code: string }> };
  }>;
}

interface FhirAppointment {
  id: string;
  resourceType: 'Appointment';
  status: string;
  start: string;
  serviceType?: Array<{ coding: Array<{ display?: string; code?: string }> }>;
  participant?: Array<{
    actor?: { reference?: string };
  }>;
}

interface FhirBundle {
  resourceType: 'Bundle';
  entry?: Array<{ resource?: FhirPatient | FhirAppointment }>;
}

export class FhirClient {
  constructor(
    private baseUrl: string,
    private timeoutMs = 10000
  ) {}

  async getUpcomingAppointments(daysAheadStart = 7): Promise<AppointmentImport[]> {
    const now = new Date();
    const from = new Date(now.getTime() + daysAheadStart * 86_400_000);
    const to = new Date(now.getTime() + (daysAheadStart + 7) * 86_400_000);

    const fromStr = from.toISOString().split('T')[0];
    const toStr = to.toISOString().split('T')[0];

    let bundle: FhirBundle;
    try {
      const res = await axios.get<FhirBundle>(
        `${this.baseUrl}/Appointment`,
        {
          params: {
            status: 'booked',
            date: [`ge${fromStr}`, `le${toStr}`],
            _include: 'Appointment:patient',
            _count: '200',
          },
          timeout: this.timeoutMs,
          paramsSerializer: (params) => {
            const parts: string[] = [];
            for (const [k, v] of Object.entries(params)) {
              if (Array.isArray(v)) {
                v.forEach(val => parts.push(`${k}=${encodeURIComponent(val)}`));
              } else {
                parts.push(`${k}=${encodeURIComponent(v as string)}`);
              }
            }
            return parts.join('&');
          },
        }
      );
      bundle = res.data;
    } catch (err) {
      console.warn('[FHIR] Unreachable — skipping this poll cycle');
      return [];
    }

    const patients = new Map<string, FhirPatient>();
    const appointments: FhirAppointment[] = [];

    for (const entry of bundle.entry ?? []) {
      const res = entry.resource;
      if (!res) continue;
      if (res.resourceType === 'Patient') patients.set(res.id, res as FhirPatient);
      if (res.resourceType === 'Appointment') appointments.push(res as FhirAppointment);
    }

    const results: AppointmentImport[] = [];

    for (const appt of appointments) {
      const patientRef = appt.participant
        ?.find(p => p.actor?.reference?.startsWith('Patient/'))
        ?.actor?.reference;
      const patientId = patientRef?.replace('Patient/', '');
      const patient = patientId ? patients.get(patientId) : undefined;

      if (!patient) {
        console.warn(`[FHIR] No patient found for Appointment/${appt.id} — skipping`);
        continue;
      }

      const phone = patient.telecom?.find(t => t.system === 'phone')?.value;
      if (!phone) {
        console.warn(`[FHIR] No phone for Patient/${patient.id} — skipping Appointment/${appt.id}`);
        continue;
      }

      const langCode = patient.communication?.find(c => c.preferred)?.language?.coding?.[0]?.code
        ?? patient.communication?.[0]?.language?.coding?.[0]?.code
        ?? 'en';

      const specialty = appt.serviceType?.[0]?.coding?.[0]?.display
        ?? appt.serviceType?.[0]?.coding?.[0]?.code
        ?? 'Outpatient';

      results.push({
        fhirId: appt.id,
        patientPhone: phone,
        patientLanguage: langCode,
        specialty,
        scheduledAt: appt.start,
      });
    }

    return results;
  }

  async updateAppointmentStatus(
    fhirId: string,
    status: 'fulfilled' | 'cancelled'
  ): Promise<void> {
    try {
      await axios.patch(
        `${this.baseUrl}/Appointment/${fhirId}`,
        { resourceType: 'Appointment', id: fhirId, status },
        {
          headers: { 'Content-Type': 'application/json-patch+json' },
          timeout: this.timeoutMs,
        }
      );
    } catch (err) {
      console.warn(`[FHIR] Could not update Appointment/${fhirId} status to ${status}`);
    }
  }

  async getAvailableSlots(specialty: string): Promise<SlotImport[]> {
    try {
      const res = await axios.get<FhirBundle>(`${this.baseUrl}/Slot`, {
        params: { status: 'free', 'schedule.service-type': specialty },
        timeout: this.timeoutMs,
      });
      return (res.data.entry ?? [])
        .map(e => e.resource as unknown as {
          id: string; start: string; end: string;
          schedule?: { reference?: string };
        })
        .filter(r => r?.id && r?.start && r?.end)
        .map(r => ({
          fhirSlotId: r.id,
          specialty,
          startAt: r.start,
          endAt: r.end,
        }));
    } catch {
      return [];
    }
  }

  async healthCheck(): Promise<boolean> {
    try {
      await axios.get(`${this.baseUrl}/metadata`, { timeout: 5000 });
      return true;
    } catch {
      return false;
    }
  }
}
