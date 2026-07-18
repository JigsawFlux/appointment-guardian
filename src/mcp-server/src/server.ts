import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  Tool,
  TextContent,
} from '@modelcontextprotocol/sdk/types.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import * as dotenv from 'dotenv';
import { OllamaAdapter } from './ollama-adapter.js';
import type { LLMProviderType } from './llm-provider.js';
import type { AppointmentContext } from './ollama-adapter.js';

dotenv.config();

const LLM_PROVIDER = (process.env.LLM_PROVIDER || 'ollama') as LLMProviderType;
const LLM_BASE_URL = process.env.LLM_BASE_URL || 'http://localhost:11434';
const LLM_MODEL = process.env.LLM_MODEL || 'llama3.1:8b';
const LLM_API_KEY = process.env.LLM_API_KEY || '';
const LLM_TIMEOUT = parseInt(process.env.LLM_TIMEOUT || '30000', 10);
const LLM_RISK_TIMEOUT = parseInt(process.env.LLM_RISK_TIMEOUT || '120000', 10);

const ollamaAdapter = new OllamaAdapter({
  host: LLM_BASE_URL,
  model: LLM_MODEL,
  timeout: LLM_TIMEOUT,
  riskTimeout: LLM_RISK_TIMEOUT,
  provider: LLM_PROVIDER,
  apiKey: LLM_API_KEY,
});

const server = new Server(
  { name: 'appointment-guardian-mcp-server', version: '1.0.0' },
  { capabilities: { tools: {} } }
);

const tools: Tool[] = [
  {
    name: 'health_check',
    description: 'Check LLM server health and model availability',
    inputSchema: { type: 'object' as const, properties: {}, required: [] },
  },
  {
    name: 'generate_reminder_message',
    description:
      'Generate a WhatsApp appointment reminder message in the patient\'s preferred language. ' +
      'Returns a plain text message under 300 characters with 4 response options.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        context: {
          type: 'object',
          description: 'Appointment context',
          properties: {
            specialty: { type: 'string' },
            scheduledAt: { type: 'string', description: 'ISO 8601 datetime' },
            location: { type: 'string' },
            patientName: { type: 'string' },
          },
          required: ['specialty', 'scheduledAt'],
        },
        language: {
          type: 'string',
          description: 'BCP-47 language tag (e.g. en, bn, ur, pl)',
        },
      },
      required: ['context', 'language'],
    },
  },
  {
    name: 'generate_recovery_message',
    description:
      'Generate a non-judgmental WhatsApp re-engagement message for a patient who did not attend (DNA). ' +
      'Returns a plain text message under 300 characters.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        context: {
          type: 'object',
          properties: {
            specialty: { type: 'string' },
            scheduledAt: { type: 'string' },
            location: { type: 'string' },
          },
          required: ['specialty', 'scheduledAt'],
        },
        language: { type: 'string' },
      },
      required: ['context', 'language'],
    },
  },
  {
    name: 'parse_patient_response',
    description:
      'Parse a patient WhatsApp reply to determine intent (confirm/cancel/change/help/unknown). ' +
      'May also extract barrier descriptions. GOVERNANCE: does not make clinical decisions.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        message: { type: 'string', description: 'Raw patient WhatsApp message text' },
      },
      required: ['message'],
    },
  },
  {
    name: 'classify_barrier',
    description:
      'Classify a patient-described barrier into a type and route it to the correct NHS team. ' +
      'GOVERNANCE: does not make clinical decisions.',
    inputSchema: {
      type: 'object' as const,
      properties: {
        barrier_text: {
          type: 'string',
          description: 'Free-text barrier description from patient',
        },
      },
      required: ['barrier_text'],
    },
  },
];

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    let result: unknown;

    switch (name) {
      case 'health_check': {
        result = await ollamaAdapter.healthCheck();
        break;
      }

      case 'generate_reminder_message': {
        const { context, language = 'en' } = args as {
          context: AppointmentContext;
          language?: string;
        };
        if (!context?.specialty || !context?.scheduledAt) {
          throw new Error('context.specialty and context.scheduledAt are required');
        }
        const message = await ollamaAdapter.generateReminderMessage(context, language);
        result = { message };
        break;
      }

      case 'generate_recovery_message': {
        const { context, language = 'en' } = args as {
          context: AppointmentContext;
          language?: string;
        };
        if (!context?.specialty || !context?.scheduledAt) {
          throw new Error('context.specialty and context.scheduledAt are required');
        }
        const message = await ollamaAdapter.generateRecoveryMessage(context, language);
        result = { message };
        break;
      }

      case 'parse_patient_response': {
        const { message } = args as { message: string };
        if (!message) throw new Error('message is required');
        result = await ollamaAdapter.parsePatientResponse(message);
        break;
      }

      case 'classify_barrier': {
        const { barrier_text } = args as { barrier_text: string };
        if (!barrier_text) throw new Error('barrier_text is required');
        result = await ollamaAdapter.classifyBarrier(barrier_text);
        break;
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }

    const content: TextContent[] = [
      { type: 'text', text: JSON.stringify(result, null, 2) },
    ];
    return { content };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    const content: TextContent[] = [
      { type: 'text', text: JSON.stringify({ error: errorMessage, tool: name }, null, 2) },
    ];
    return { content, isError: true };
  }
});

async function main() {
  console.error('[MCP] Starting Appointment Guardian MCP server...');
  console.error(`[MCP] Provider: ${LLM_PROVIDER} | URL: ${LLM_BASE_URL} | Model: ${LLM_MODEL}`);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('[MCP] Server running on stdio');
}

main().catch((error) => {
  console.error('[MCP] Fatal error:', error);
  process.exit(1);
});
