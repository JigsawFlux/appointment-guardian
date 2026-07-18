#!/usr/bin/env tsx
/**
 * Seed 75 synthetic FHIR R4 Patients + Appointments into a local HAPI FHIR server.
 * Idempotent: skips resources that already exist (checked by identifier).
 *
 * Usage:
 *   HAPI_FHIR_BASE_URL=http://localhost:8080/fhir tsx scripts/seed-fhir.ts
 */

import axios from 'axios';

const BASE_URL = process.env.HAPI_FHIR_BASE_URL ?? 'http://localhost:8080/fhir';
const SEED_SYSTEM = 'https://appointment-guardian/seed';

const LANGUAGES = ['en', 'bn', 'ur', 'pl', 'ro'] as const;
const SPECIALTIES = ['Cardiology', 'Orthopaedics', 'Dermatology', 'Ophthalmology', 'Neurology'] as const;
const LOCATIONS = [
  'Main Outpatients, Block A',
  'North Wing Clinic',
  'Day Surgery Unit',
  'Outpatient Dept 3',
  'Specialist Centre',
] as const;

const FIRST_NAMES = [
  'James', 'Sarah', 'Mohammed', 'Priya', 'David', 'Emma', 'Ali', 'Fatima',
  'John', 'Aisha', 'Robert', 'Nadia', 'William', 'Amara', 'Thomas', 'Yasmin',
  'Michael', 'Sophie', 'Daniel', 'Rania', 'Oliver', 'Charlotte', 'Harry', 'Zara',
  'George', 'Grace', 'Jack', 'Lucy', 'Noah', 'Hannah', 'Charlie', 'Olivia',
  'Jacob', 'Amelia', 'Ethan', 'Ava', 'Liam', 'Mia', 'Logan', 'Isabella',
  'Karim', 'Leila', 'Tariq', 'Hana', 'Ibrahim', 'Samira', 'Hassan', 'Layla',
  'Pawel', 'Anna', 'Andrzej', 'Katarzyna', 'Piotr', 'Magdalena', 'Radu', 'Elena',
  'Bogdan', 'Ioana', 'Mircea', 'Alina', 'Vikram', 'Meera', 'Arjun', 'Kavya',
  'Raj', 'Deepa', 'Suresh', 'Ananya', 'Ahmed', 'Mariam', 'Omar', 'Laila',
  'Chen', 'Wei', 'Min', 'Jing',
];

const LAST_NAMES = [
  'Smith', 'Jones', 'Williams', 'Brown', 'Taylor', 'Davies', 'Wilson', 'Evans',
  'Khan', 'Ahmed', 'Ali', 'Rahman', 'Begum', 'Islam', 'Patel', 'Shah',
  'Kowalski', 'Nowak', 'Wiśniewski', 'Ionescu', 'Popescu', 'Constantin',
  'Singh', 'Kumar', 'Sharma', 'Gupta', 'Chatterjee', 'Mukherjee',
  'Hussein', 'Hassan', 'Mahmoud', 'Abdi', 'Li', 'Wang', 'Zhang',
];

const TOTAL = 75;
const MINUTES = [0, 15, 30, 45] as const;

function pick<T>(arr: readonly T[], i: number): T {
  return arr[i % arr.length];
}

function daysFromNow(days: number, slotIndex: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  d.setHours(9 + Math.floor(Math.random() * 7), MINUTES[slotIndex % 4], 0, 0);
  return d.toISOString();
}

// Twilio test numbers: +15005550001 onwards
function testPhone(i: number): string {
  return `+1500555${String(i + 1).padStart(4, '0')}`;
}

async function fhirGet(path: string) {
  const res = await axios.get(`${BASE_URL}${path}`, {
    headers: { Accept: 'application/fhir+json' },
    validateStatus: s => s < 500,
  });
  return res;
}

async function fhirPost(path: string, body: object) {
  const res = await axios.post(`${BASE_URL}${path}`, body, {
    headers: {
      'Content-Type': 'application/fhir+json',
      Accept: 'application/fhir+json',
    },
  });
  return res.data;
}

async function resourceExists(resourceType: string, seedId: string): Promise<string | null> {
  const res = await fhirGet(`/${resourceType}?identifier=${SEED_SYSTEM}|${seedId}`);
  if (res.status === 200 && res.data?.total > 0) {
    return res.data.entry[0].resource.id as string;
  }
  return null;
}

async function main() {
  console.log(`Seeding ${TOTAL} patients + appointments into ${BASE_URL}`);

  // Verify FHIR is reachable
  try {
    await axios.get(`${BASE_URL}/metadata`, { timeout: 10000 });
    console.log('FHIR server reachable');
  } catch {
    console.error('Cannot reach FHIR server. Is HAPI FHIR running?');
    process.exit(1);
  }

  let created = 0;
  let skipped = 0;

  for (let i = 0; i < TOTAL; i++) {
    const seedId = `seed-${String(i + 1).padStart(3, '0')}`;
    const firstName = pick(FIRST_NAMES, i * 7 + 3);
    const lastName = pick(LAST_NAMES, i * 3 + 1);
    const language = pick(LANGUAGES, i);
    const specialty = pick(SPECIALTIES, i);
    const location = pick(LOCATIONS, i);
    const phone = testPhone(i);
    const daysAhead = 7 + (i % 8); // 7–14 days ahead
    const appointmentStart = daysFromNow(daysAhead, i);
    const appointmentEnd = new Date(new Date(appointmentStart).getTime() + 30 * 60000).toISOString();

    // ── Patient ──────────────────────────────────────────────────────────────
    const patientSeedId = `${seedId}-patient`;
    let patientId = await resourceExists('Patient', patientSeedId);

    if (patientId) {
      process.stdout.write(`[${i + 1}/${TOTAL}] Patient ${patientSeedId} exists (${patientId}), `);
    } else {
      const patient = {
        resourceType: 'Patient',
        identifier: [{ system: SEED_SYSTEM, value: patientSeedId }],
        name: [{ family: lastName, given: [firstName], use: 'official' }],
        telecom: [{ system: 'phone', value: phone, use: 'mobile' }],
        communication: [
          {
            language: { coding: [{ system: 'urn:ietf:bcp:47', code: language }] },
            preferred: true,
          },
        ],
        active: true,
      };
      const result = await fhirPost('/Patient', patient);
      patientId = result.id;
      process.stdout.write(`[${i + 1}/${TOTAL}] Created patient ${patientSeedId} (${patientId}), `);
    }

    // ── Appointment ──────────────────────────────────────────────────────────
    const appointmentSeedId = `${seedId}-appointment`;
    const existingApptId = await resourceExists('Appointment', appointmentSeedId);

    if (existingApptId) {
      console.log(`appointment ${appointmentSeedId} exists — skipped`);
      skipped++;
      continue;
    }

    const appointment = {
      resourceType: 'Appointment',
      identifier: [{ system: SEED_SYSTEM, value: appointmentSeedId }],
      status: 'booked',
      serviceType: [
        {
          coding: [
            {
              system: 'http://snomed.info/sct',
              display: specialty,
            },
          ],
        },
      ],
      specialty: [
        {
          coding: [
            {
              system: 'http://snomed.info/sct',
              display: specialty,
            },
          ],
        },
      ],
      appointmentType: {
        coding: [
          {
            system: 'http://terminology.hl7.org/CodeSystem/v2-0276',
            code: 'FOLLOWUP',
            display: 'Followup appointment',
          },
        ],
      },
      description: `Outpatient ${specialty} appointment`,
      start: appointmentStart,
      end: appointmentEnd,
      comment: location,
      participant: [
        {
          actor: { reference: `Patient/${patientId}`, display: `${firstName} ${lastName}` },
          status: 'accepted',
        },
      ],
    };

    const result = await fhirPost('/Appointment', appointment);
    console.log(`appointment ${appointmentSeedId} created (${result.id})`);
    created++;
  }

  console.log('');
  console.log(`Done. Created: ${created}  Skipped: ${skipped}  Total: ${TOTAL}`);
}

main().catch(err => {
  console.error('Seed failed:', err.message);
  process.exit(1);
});
