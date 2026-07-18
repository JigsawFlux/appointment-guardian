import { Router, Request, Response } from 'express';
import type { MCPSessionManager } from '../mcp-session.js';
import type { FhirClient } from '../fhir-client.js';
import { getDbFileSizeBytes } from '../db.js';

export function statusRouter(mcp: MCPSessionManager, fhirClient: FhirClient): Router {
  const router = Router();

  router.get('/', async (_req: Request, res: Response) => {
    const mcpHealth = mcp.getHealth();

    let ollamaStatus = 'unknown';
    if (mcpHealth.healthy) {
      try {
        const h = await mcp.healthCheck();
        ollamaStatus = h.status;
      } catch {
        ollamaStatus = 'unreachable';
      }
    }

    const fhirReachable = await fhirClient.healthCheck();

    res.json({
      service: 'appointment-guardian',
      timestamp: new Date().toISOString(),
      mcp: mcpHealth,
      ollama: { status: ollamaStatus },
      fhir: { reachable: fhirReachable },
      db: { sizeBytes: getDbFileSizeBytes() },
    });
  });

  return router;
}
