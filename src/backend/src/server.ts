import express, { Request, Response, Application } from 'express';
import cors from 'cors';
import * as dotenv from 'dotenv';
import { v4 as uuidv4 } from 'uuid';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { MCPSessionManager } from './mcp-session.js';
import { FhirClient } from './fhir-client.js';
import { AppointmentScheduler } from './appointment-scheduler.js';
import { initDb } from './db.js';
import { appointmentsRouter } from './routes/appointments.js';
import { statusRouter } from './routes/status.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const PORT = parseInt(process.env.PORT || '3001', 10);
const DB_PATH = process.env.GUARDIAN_DB_PATH || resolve(__dirname, '../../../data/appointment-guardian.db');
const MCP_SERVER_PATH = process.env.MCP_SERVER_PATH || resolve(__dirname, '../../mcp-server/src/server.ts');
const HAPI_FHIR_BASE_URL = process.env.HAPI_FHIR_BASE_URL || 'http://localhost:8080/fhir';
const REMINDER_POLL_INTERVAL_MS = parseInt(process.env.REMINDER_POLL_INTERVAL_MS || '3600000', 10);
const NON_RESPONSE_HOURS = parseInt(process.env.NON_RESPONSE_HOURS || '48', 10);
const N8N_ESCALATION_URL = process.env.N8N_ESCALATION_WEBHOOK_URL || '';

// ── App factory (exported for tests) ─────────────────────────────────────────
export function createApp(
  mcp: MCPSessionManager,
  fhirClient: FhirClient
): Application {
  const app = express();
  app.use(cors());
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));

  app.use((req: Request, res: Response, next) => {
    const cid = (req.headers['x-correlation-id'] as string) || uuidv4();
    res.setHeader('x-correlation-id', cid);
    next();
  });

  app.use('/api/appointments', appointmentsRouter(mcp, fhirClient));
  app.use('/api/status', statusRouter(mcp, fhirClient));

  app.use((req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found', path: req.path });
  });

  return app;
}

// ── Startup ───────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  console.log('[Guardian] Starting...');
  console.log(`[Guardian] DB path        : ${DB_PATH}`);
  console.log(`[Guardian] MCP path       : ${MCP_SERVER_PATH}`);
  console.log(`[Guardian] FHIR base URL  : ${HAPI_FHIR_BASE_URL}`);
  console.log(`[Guardian] Poll interval  : ${REMINDER_POLL_INTERVAL_MS}ms`);

  await initDb(DB_PATH);

  const fhirClient = new FhirClient(HAPI_FHIR_BASE_URL);
  const mcp = new MCPSessionManager(MCP_SERVER_PATH);
  await mcp.connect();

  const scheduler = new AppointmentScheduler({
    fhirClient,
    mcp,
    pollIntervalMs: REMINDER_POLL_INTERVAL_MS,
    nonResponseHours: NON_RESPONSE_HOURS,
    n8nEscalationUrl: N8N_ESCALATION_URL,
  });
  scheduler.start();

  const app = createApp(mcp, fhirClient);
  const httpServer = app.listen(PORT, () => {
    console.log(`[Guardian] Running on http://localhost:${PORT}`);
  });

  httpServer.headersTimeout = 0;
  httpServer.requestTimeout = 0;

  process.on('SIGTERM', async () => {
    scheduler.stop();
    await mcp.disconnect();
    httpServer.close(() => process.exit(0));
  });
}

const isEntryPoint = process.argv[1] === fileURLToPath(import.meta.url);
if (isEntryPoint) {
  main().catch(err => { console.error('[Guardian] Fatal:', err); process.exit(1); });
}
