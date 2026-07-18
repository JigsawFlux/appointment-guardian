import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

// ── Mock heavy dependencies before importing server ───────────────────────────

vi.mock('../db.js', () => ({
  initDb: vi.fn().mockResolvedValue(undefined),
  listAppointments: vi.fn().mockReturnValue([]),
  getAppointment: vi.fn().mockReturnValue(null),
  updateAppointmentStatus: vi.fn(),
  insertMessage: vi.fn(),
  insertAuditEvent: vi.fn(),
  insertTask: vi.fn().mockReturnValue({ id: 'task-001', status: 'open' }),
  listMessages: vi.fn().mockReturnValue([]),
  listTasks: vi.fn().mockReturnValue([]),
  listAuditEvents: vi.fn().mockReturnValue([]),
  getDbFileSizeBytes: vi.fn().mockReturnValue(1024),
}));

vi.mock('../appointment-session.js', () => ({
  transition: vi.fn().mockReturnValue('CONFIRMED'),
  isTerminalState: vi.fn().mockReturnValue(false),
  canReceivePatientReply: vi.fn().mockReturnValue(true),
}));

import { createApp } from '../server.js';

const mockMcp = {
  connect: vi.fn().mockResolvedValue(undefined),
  disconnect: vi.fn().mockResolvedValue(undefined),
  getHealth: vi.fn().mockReturnValue({ connected: true, serverName: 'test-mcp', tools: [] }),
  generateReminderMessage: vi.fn().mockResolvedValue('Test reminder'),
  generateRecoveryMessage: vi.fn().mockResolvedValue('Test recovery'),
  parsePatientResponse: vi.fn().mockResolvedValue({ intent: 'confirm', durationMs: 100 }),
  classifyBarrier: vi.fn().mockResolvedValue({ type: 'transport', routing: 'navigator', durationMs: 100 }),
  healthCheck: vi.fn().mockResolvedValue({ status: 'ok' }),
};

const mockFhirClient = {
  getUpcomingAppointments: vi.fn().mockResolvedValue([]),
  updateAppointmentStatus: vi.fn().mockResolvedValue(undefined),
  healthCheck: vi.fn().mockResolvedValue(true),
};

let app: express.Express;

beforeEach(() => {
  app = createApp(mockMcp as any, mockFhirClient as any);
});

describe('GET /api/status', () => {
  it('returns 200 with service info', async () => {
    const res = await request(app).get('/api/status');
    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('service');
    expect(res.body).toHaveProperty('timestamp');
    expect(res.body).toHaveProperty('mcp');
    expect(res.body).toHaveProperty('fhir');
    expect(res.body).toHaveProperty('db');
  });
});

describe('GET /api/appointments', () => {
  it('returns 200 with empty array when no appointments', async () => {
    const res = await request(app).get('/api/appointments');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });
});

describe('GET /api/appointments/queue', () => {
  it('returns 200', async () => {
    const res = await request(app).get('/api/appointments/queue');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });
});

describe('GET /api/appointments/:id', () => {
  it('returns 404 for unknown id', async () => {
    const { getAppointment } = await import('../db.js');
    vi.mocked(getAppointment).mockReturnValueOnce(null);
    const res = await request(app).get('/api/appointments/does-not-exist');
    expect(res.status).toBe(404);
  });

  it('returns 200 with appointment detail', async () => {
    const { getAppointment } = await import('../db.js');
    vi.mocked(getAppointment).mockReturnValueOnce({
      id: 'appt-001', fhir_id: 'fhir-001', patient_phone: '+15005550001',
      patient_language: 'en', specialty: 'Cardiology',
      scheduled_at: '2026-08-01T10:00:00.000Z', reminder_text: null,
      status: 'AWAITING_RESPONSE', created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    } as any);
    const res = await request(app).get('/api/appointments/appt-001');
    expect(res.status).toBe(200);
    expect(res.body.id).toBe('appt-001');
    expect(res.body).toHaveProperty('messages');
    expect(res.body).toHaveProperty('tasks');
    expect(res.body).toHaveProperty('audit');
  });
});

describe('POST /api/appointments/:id/confirm', () => {
  it('returns 404 for unknown appointment', async () => {
    const { getAppointment } = await import('../db.js');
    vi.mocked(getAppointment).mockReturnValueOnce(null);
    const res = await request(app).post('/api/appointments/bad-id/confirm');
    expect(res.status).toBe(404);
  });
});

describe('POST /api/appointments/:id/simulate-reply', () => {
  it('returns 400 for missing intent', async () => {
    const { getAppointment } = await import('../db.js');
    vi.mocked(getAppointment).mockReturnValueOnce({
      id: 'appt-002', status: 'AWAITING_RESPONSE',
    } as any);
    const res = await request(app)
      .post('/api/appointments/appt-002/simulate-reply')
      .send({});
    expect(res.status).toBe(400);
  });
});

describe('404 handler', () => {
  it('returns 404 JSON for unknown routes', async () => {
    const res = await request(app).get('/api/this-does-not-exist');
    expect(res.status).toBe(404);
    expect(res.body).toHaveProperty('error');
  });
});
