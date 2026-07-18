import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import type {
  ParsePatientResponseResult,
  ClassifyBarrierResult,
  AppointmentContext,
  HealthCheckResponse,
} from '../../mcp-server/src/ollama-adapter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export class MCPSessionManager {
  private client: Client | null = null;
  private serverPath: string;
  private isHealthy = false;

  constructor(serverPath: string) {
    this.serverPath = serverPath;
  }

  async connect(): Promise<void> {
    if (this.client) return;

    console.log(`[MCP] Connecting to: ${this.serverPath}`);
    try {
      const tsxBin = resolve(
        __dirname,
        '../node_modules/.bin/' + (process.platform === 'win32' ? 'tsx.cmd' : 'tsx')
      );

      const env: Record<string, string> = Object.fromEntries(
        Object.entries(process.env).filter(
          (e): e is [string, string] => e[1] !== undefined
        )
      );

      const transport = new StdioClientTransport({
        command: tsxBin,
        args: [this.serverPath],
        env,
      });

      this.client = new Client({ name: 'appointment-guardian-backend', version: '1.0.0' });
      await this.client.connect(transport);
      this.isHealthy = true;
      console.log('[MCP] Connected');
    } catch (error) {
      this.isHealthy = false;
      throw error;
    }
  }

  private async callTool<T>(name: string, args: Record<string, unknown>): Promise<T> {
    if (!this.client || !this.isHealthy) throw new Error('MCP client not connected');
    const result = await this.client.callTool({ name, arguments: args });
    const text = (result.content as Array<{ type: string; text: string }>)[0]?.text;
    if (!text) throw new Error(`No content returned from tool ${name}`);
    const parsed = JSON.parse(text);
    if (parsed.error) throw new Error(`MCP tool error (${name}): ${parsed.error}`);
    return parsed as T;
  }

  async healthCheck(): Promise<HealthCheckResponse> {
    return this.callTool('health_check', {});
  }

  async parsePatientResponse(message: string): Promise<ParsePatientResponseResult> {
    return this.callTool('parse_patient_response', { message });
  }

  async classifyBarrier(barrierText: string): Promise<ClassifyBarrierResult> {
    return this.callTool('classify_barrier', { barrier_text: barrierText });
  }

  async generateReminderMessage(
    context: AppointmentContext,
    language: string
  ): Promise<string> {
    const result = await this.callTool<{ message: string }>('generate_reminder_message', {
      context,
      language,
    });
    return result.message;
  }

  async generateRecoveryMessage(
    context: AppointmentContext,
    language: string
  ): Promise<string> {
    const result = await this.callTool<{ message: string }>('generate_recovery_message', {
      context,
      language,
    });
    return result.message;
  }

  getHealth(): { healthy: boolean; message: string } {
    if (!this.client || !this.isHealthy) {
      return { healthy: false, message: 'MCP client not connected' };
    }
    return { healthy: true, message: 'MCP session healthy' };
  }

  async disconnect(): Promise<void> {
    if (this.client) {
      await this.client.close();
      this.client = null;
    }
    this.isHealthy = false;
  }
}
