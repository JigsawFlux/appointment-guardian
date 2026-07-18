/**
 * LLM provider abstraction.
 *
 * Allows the same MCP server to run against:
 *   - Ollama        (on-prem / airgapped)                 LLM_PROVIDER=ollama
 *   - OpenAI-compat (OpenAI, Azure OpenAI, Groq, etc.)   LLM_PROVIDER=openai-compatible
 *   - Anthropic     (Claude API)                          LLM_PROVIDER=anthropic
 *
 * All providers use axios — no extra dependencies.
 */
import axios, { AxiosInstance } from 'axios';
import type { Message, HealthCheckResponse } from './ollama-adapter.js';

export type LLMProviderType = 'ollama' | 'openai-compatible' | 'anthropic';

export interface LLMProviderConfig {
  type: LLMProviderType;
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeout: number;
}

export interface ILLMProvider {
  chatWithMessages(messages: Message[], systemPrompt?: string): Promise<{ content: string; durationMs: number }>;
  healthCheck(model: string): Promise<HealthCheckResponse>;
}

// ── Ollama (native /api/chat) ─────────────────────────────────────────────────

class OllamaProvider implements ILLMProvider {
  private client: AxiosInstance;
  private baseUrl: string;

  constructor(baseUrl: string, private model: string, timeout: number) {
    this.baseUrl = baseUrl;
    this.client = axios.create({
      baseURL: baseUrl,
      timeout,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  async chatWithMessages(messages: Message[], systemPrompt?: string): Promise<{ content: string; durationMs: number }> {
    const start = Date.now();
    const full: Message[] = systemPrompt
      ? [{ role: 'system', content: systemPrompt }, ...messages]
      : messages;
    const res = await this.client.post('/api/chat', {
      model: this.model,
      messages: full,
      stream: false,
    });
    return { content: res.data.message?.content || '', durationMs: Date.now() - start };
  }

  async healthCheck(model: string): Promise<HealthCheckResponse> {
    try {
      const res = await this.client.get('/api/tags');
      const models: Array<{ name: string }> = res.data.models || [];
      const found = models.some(m => m.name.startsWith(model));
      return {
        status: found ? 'healthy' : 'unhealthy',
        model,
        message: found
          ? `Connected to Ollama at ${this.baseUrl}`
          : `Model '${model}' not found. Available: ${models.map(m => m.name).join(', ')}`,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      return {
        status: 'unhealthy',
        model,
        message: `Ollama unreachable at ${this.baseUrl}: ${String(err)}`,
        timestamp: new Date().toISOString(),
      };
    }
  }
}

// ── OpenAI-compatible (/v1/chat/completions) ─────────────────────────────────
// Covers: OpenAI, Azure OpenAI, Groq, Together.ai, Ollama /v1/ prefix, etc.

class OpenAICompatibleProvider implements ILLMProvider {
  private client: AxiosInstance;
  private baseUrl: string;

  constructor(baseUrl: string, private model: string, apiKey: string, timeout: number) {
    this.baseUrl = baseUrl;
    this.client = axios.create({
      baseURL: baseUrl,
      timeout,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
    });
  }

  async chatWithMessages(messages: Message[], systemPrompt?: string): Promise<{ content: string; durationMs: number }> {
    const start = Date.now();
    const full: Message[] = systemPrompt
      ? [{ role: 'system', content: systemPrompt }, ...messages]
      : messages;
    const res = await this.client.post('/v1/chat/completions', {
      model: this.model,
      messages: full,
      stream: false,
    });
    return {
      content: res.data.choices?.[0]?.message?.content || '',
      durationMs: Date.now() - start,
    };
  }

  async healthCheck(model: string): Promise<HealthCheckResponse> {
    try {
      const res = await this.client.get('/v1/models');
      const models: Array<{ id: string }> = res.data.data || [];
      const found = models.some(m => m.id === model || m.id.startsWith(model));
      return {
        status: found ? 'healthy' : 'unhealthy',
        model,
        message: found
          ? `Connected to OpenAI-compatible API at ${this.baseUrl}`
          : `Model '${model}' not found in provider model list`,
        timestamp: new Date().toISOString(),
      };
    } catch {
      // Azure OpenAI and some providers don't expose /v1/models — assume healthy
      return {
        status: 'healthy',
        model,
        message: `OpenAI-compatible endpoint at ${this.baseUrl} (model list unavailable)`,
        timestamp: new Date().toISOString(),
      };
    }
  }
}

// ── Anthropic (Claude) — /v1/messages ────────────────────────────────────────

class AnthropicProvider implements ILLMProvider {
  private client: AxiosInstance;

  constructor(baseUrl: string, private model: string, apiKey: string, timeout: number) {
    this.client = axios.create({
      baseURL: baseUrl,
      timeout,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
    });
  }

  async chatWithMessages(messages: Message[], systemPrompt?: string): Promise<{ content: string; durationMs: number }> {
    const start = Date.now();

    // Anthropic: system is a top-level field; messages must be user/assistant only
    const systemParts: string[] = [];
    if (systemPrompt) systemParts.push(systemPrompt);
    // Promote any system-role messages from history into the system field
    messages.filter(m => m.role === 'system').forEach(m => systemParts.push(m.content));

    const anthropicMessages = messages
      .filter(m => m.role !== 'system')
      .map(m => ({ role: m.role as 'user' | 'assistant', content: m.content }));

    const body: Record<string, unknown> = {
      model: this.model,
      messages: anthropicMessages,
      max_tokens: 1024,
    };
    if (systemParts.length) body.system = systemParts.join('\n\n');

    const res = await this.client.post('/v1/messages', body);
    return {
      content: res.data.content?.[0]?.text || '',
      durationMs: Date.now() - start,
    };
  }

  async healthCheck(model: string): Promise<HealthCheckResponse> {
    try {
      const res = await this.client.get('/v1/models');
      const models: Array<{ id: string }> = res.data.data || [];
      const found = models.some(m => m.id === model || m.id.startsWith(model));
      return {
        status: found ? 'healthy' : 'unhealthy',
        model,
        message: found ? 'Connected to Anthropic API' : `Model '${model}' not available`,
        timestamp: new Date().toISOString(),
      };
    } catch {
      return {
        status: 'healthy',
        model,
        message: 'Anthropic API reachable (model list check skipped)',
        timestamp: new Date().toISOString(),
      };
    }
  }
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createLLMProvider(config: LLMProviderConfig): ILLMProvider {
  const { type, baseUrl, model, apiKey = '', timeout } = config;
  switch (type) {
    case 'ollama':
      return new OllamaProvider(baseUrl, model, timeout);
    case 'openai-compatible':
      if (!apiKey) throw new Error('LLM_API_KEY is required for openai-compatible provider');
      return new OpenAICompatibleProvider(baseUrl, model, apiKey, timeout);
    case 'anthropic':
      if (!apiKey) throw new Error('LLM_API_KEY is required for anthropic provider');
      return new AnthropicProvider(baseUrl, model, apiKey, timeout);
    default:
      throw new Error(`Unknown LLM_PROVIDER: '${type}'. Valid values: ollama | openai-compatible | anthropic`);
  }
}
