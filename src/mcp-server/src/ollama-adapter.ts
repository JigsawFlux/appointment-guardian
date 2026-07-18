import axios from 'axios';
import { createLLMProvider, type ILLMProvider, type LLMProviderType } from './llm-provider.js';

export interface AdapterConfig {
  host: string;
  model: string;
  timeout?: number;
  riskTimeout?: number;
  provider?: LLMProviderType;
  apiKey?: string;
}

export interface Message {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface HealthCheckResponse {
  status: 'healthy' | 'unhealthy';
  model: string;
  message: string;
  timestamp: string;
}

export interface ChatResponse {
  response: string;
  model: string;
  durationMs: number;
}

export interface SummarizeResponse {
  summary: string;
  model: string;
  durationMs: number;
}

// ── Appointment-domain types ──────────────────────────────────────────────────

export type PatientIntent = 'confirm' | 'cancel' | 'change' | 'help' | 'unknown';

export type BarrierType = 'transport' | 'language' | 'caring' | 'work' | 'accessibility' | 'other';

export type RoutingTarget = 'navigator' | 'booking_team' | 'clinical';

export interface ParsePatientResponseResult {
  intent: PatientIntent;
  extracted_barriers?: string[];
  durationMs: number;
}

export interface ClassifyBarrierResult {
  type: BarrierType;
  routing: RoutingTarget;
  durationMs: number;
}

export interface AppointmentContext {
  specialty: string;
  scheduledAt: string;
  location?: string;
  patientName?: string;
}

// ── Adapter ───────────────────────────────────────────────────────────────────

export class OllamaAdapter {
  private provider: ILLMProvider;
  private llmProvider: ILLMProvider;
  private config: Required<AdapterConfig>;

  constructor(config: AdapterConfig) {
    this.config = {
      timeout: 30000,
      riskTimeout: 120000,
      provider: 'ollama',
      apiKey: '',
      ...config,
    };

    const base = {
      type: this.config.provider,
      baseUrl: this.config.host,
      model: this.config.model,
      apiKey: this.config.apiKey,
    };

    this.provider = createLLMProvider({ ...base, timeout: this.config.timeout });
    this.llmProvider = createLLMProvider({ ...base, timeout: this.config.riskTimeout });
  }

  async healthCheck(): Promise<HealthCheckResponse> {
    return this.provider.healthCheck(this.config.model);
  }

  async chat(prompt: string): Promise<ChatResponse> {
    const startTime = Date.now();
    try {
      const { content, durationMs } = await this.provider.chatWithMessages([
        { role: 'user', content: prompt },
      ]);
      return { response: content, model: this.config.model, durationMs };
    } catch (error) {
      throw new Error(`Chat failed: ${this.mapError(error)} (${Date.now() - startTime}ms)`);
    }
  }

  async summarize(text: string, style?: string): Promise<SummarizeResponse> {
    const startTime = Date.now();
    const prompt = style
      ? `Summarize the following text in ${style} style:\n\n${text}`
      : `Summarize the following text:\n\n${text}`;
    try {
      const { content, durationMs } = await this.provider.chatWithMessages([
        { role: 'user', content: prompt },
      ]);
      return { summary: content, model: this.config.model, durationMs };
    } catch (error) {
      throw new Error(`Summarize failed: ${this.mapError(error)} (${Date.now() - startTime}ms)`);
    }
  }

  async chatWithHistory(
    messages: Message[],
    systemPrompt?: string
  ): Promise<{ content: string; durationMs: number }> {
    try {
      return await this.llmProvider.chatWithMessages(messages, systemPrompt);
    } catch (error) {
      throw new Error(`chatWithHistory failed: ${this.mapError(error)}`);
    }
  }

  // ── Appointment-domain methods ────────────────────────────────────────────────

  async parsePatientResponse(message: string): Promise<ParsePatientResponseResult> {
    const startTime = Date.now();

    const systemPrompt = `You are an NHS appointment management assistant. A patient has replied to their appointment reminder.

Classify their intent as exactly one of: confirm | cancel | change | help | unknown

- confirm: patient wants to attend (yes, will come, see you then, 1, etc.)
- cancel: patient cannot attend and wants to cancel (no, can't make it, cancel, 2, etc.)
- change: patient wants to reschedule to a different date/time (reschedule, different day, 3, etc.)
- help: patient has a barrier or needs assistance (can't get there, transport, interpreter, caring, 4, etc.)
- unknown: cannot determine intent

Also extract any barrier descriptions if intent is help.

Respond ONLY with valid JSON:
{"intent":"confirm|cancel|change|help|unknown","extracted_barriers":["barrier1"]}

Respond ONLY with valid JSON. No prose outside the JSON object.`;

    try {
      const { content, durationMs } = await this.llmProvider.chatWithMessages(
        [{ role: 'user', content: message }],
        systemPrompt
      );
      return { ...this.parsePatientResponseJSON(content), durationMs };
    } catch {
      return { intent: 'unknown', durationMs: Date.now() - startTime };
    }
  }

  async classifyBarrier(barrierText: string): Promise<ClassifyBarrierResult> {
    const startTime = Date.now();

    const systemPrompt = `You are an NHS patient access coordinator. A patient has described a barrier to attending their appointment.

Classify the barrier type as exactly one of: transport | language | caring | work | accessibility | other

Determine the most appropriate NHS team to route this to:
- navigator: patient navigator or community link worker (transport, caring, accessibility, general support)
- booking_team: appointment booking team (work schedule, rescheduling requests)
- clinical: clinical team involvement needed (medical reasons, complex accessibility needs)

Respond ONLY with valid JSON:
{"type":"transport|language|caring|work|accessibility|other","routing":"navigator|booking_team|clinical"}

Respond ONLY with valid JSON. No prose outside the JSON object.`;

    try {
      const { content, durationMs } = await this.llmProvider.chatWithMessages(
        [{ role: 'user', content: barrierText }],
        systemPrompt
      );
      return { ...this.parseClassifyBarrierJSON(content), durationMs };
    } catch {
      return { type: 'other', routing: 'navigator', durationMs: Date.now() - startTime };
    }
  }

  async generateReminderMessage(
    context: AppointmentContext,
    language: string
  ): Promise<string> {
    const startTime = Date.now();

    const date = new Date(context.scheduledAt).toLocaleDateString('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
    });
    const time = new Date(context.scheduledAt).toLocaleTimeString('en-GB', {
      hour: '2-digit', minute: '2-digit',
    });

    const locationPart = context.location ? ` at ${context.location}` : '';

    const systemPrompt = `You are an NHS appointment reminder service. Write a short WhatsApp message reminding the patient about their upcoming ${context.specialty} appointment on ${date} at ${time}${locationPart}.

The message must:
- Be in ${language === 'en' ? 'English' : `the language with BCP-47 code "${language}" (or English if you cannot produce that language)`}
- Be under 300 characters
- End with these exact response options on a new line: Reply: 1=Confirm 2=Cancel 3=Change date 4=Need help
- Be friendly and non-threatening

Respond with ONLY the message text. No JSON, no explanation.`;

    try {
      const { content } = await this.llmProvider.chatWithMessages(
        [{ role: 'user', content: 'Generate the reminder message.' }],
        systemPrompt
      );
      return this.cleanTextResponse(content, 300);
    } catch {
      return this.fallbackReminderText(context, date, time);
    }
  }

  async generateRecoveryMessage(
    context: AppointmentContext,
    language: string
  ): Promise<string> {
    const systemPrompt = `You are an NHS appointment booking team. A patient missed their ${context.specialty} appointment. Write a short, non-judgmental WhatsApp message offering to rebook.

The message must:
- Be in ${language === 'en' ? 'English' : `the language with BCP-47 code "${language}" (or English if you cannot produce that language)`}
- Be under 300 characters
- Be compassionate and not blame the patient
- Offer to rebook
- End with: Reply 1 to rebook or call us for help.

Respond with ONLY the message text. No JSON, no explanation.`;

    try {
      const { content } = await this.llmProvider.chatWithMessages(
        [{ role: 'user', content: 'Generate the recovery message.' }],
        systemPrompt
      );
      return this.cleanTextResponse(content, 300);
    } catch {
      return `We noticed you missed your ${context.specialty} appointment. We're here to help rebook. Reply 1 to rebook or call us for assistance.`;
    }
  }

  // ── Private helpers ──────────────────────────────────────────────────────────

  private parsePatientResponseJSON(
    content: string
  ): Omit<ParsePatientResponseResult, 'durationMs'> {
    const VALID_INTENTS: PatientIntent[] = ['confirm', 'cancel', 'change', 'help', 'unknown'];
    try {
      const cleaned = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      const parsed = JSON.parse(cleaned);
      const intent = VALID_INTENTS.includes(parsed.intent) ? parsed.intent : 'unknown';
      return {
        intent,
        extracted_barriers: Array.isArray(parsed.extracted_barriers)
          ? parsed.extracted_barriers
          : undefined,
      };
    } catch {
      return { intent: 'unknown' };
    }
  }

  private parseClassifyBarrierJSON(
    content: string
  ): Omit<ClassifyBarrierResult, 'durationMs'> {
    const VALID_TYPES: BarrierType[] = ['transport', 'language', 'caring', 'work', 'accessibility', 'other'];
    const VALID_ROUTING: RoutingTarget[] = ['navigator', 'booking_team', 'clinical'];
    try {
      const cleaned = content.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      const parsed = JSON.parse(cleaned);
      return {
        type: VALID_TYPES.includes(parsed.type) ? parsed.type : 'other',
        routing: VALID_ROUTING.includes(parsed.routing) ? parsed.routing : 'navigator',
      };
    } catch {
      return { type: 'other', routing: 'navigator' };
    }
  }

  private cleanTextResponse(content: string, maxLength: number): string {
    return content
      .replace(/^```[\w]*\s*/i, '')
      .replace(/\s*```$/, '')
      .trim()
      .slice(0, maxLength);
  }

  private fallbackReminderText(
    context: AppointmentContext,
    date: string,
    time: string
  ): string {
    return `NHS: You have a ${context.specialty} appointment on ${date} at ${time}. Reply: 1=Confirm 2=Cancel 3=Change date 4=Need help`.slice(0, 300);
  }

  private mapError(error: unknown): string {
    if (axios.isAxiosError(error)) {
      const e = error as { code?: string; message?: string; response?: { status: number; data: { error?: string } } };
      if (e.code === 'ECONNREFUSED') return `Cannot connect to LLM at ${this.config.host}`;
      if (e.code === 'ENOTFOUND') return `Host '${this.config.host}' not found`;
      if (e.code === 'ETIMEDOUT' || e.message?.includes('timeout')) return `Request timed out`;
      if (e.response?.status === 401) return `Authentication failed — check LLM_API_KEY`;
      if (e.response?.status === 404) return `LLM API endpoint not found`;
      if (e.response?.status === 500) return `LLM server error: ${e.response.data?.error ?? 'unknown'}`;
      return e.message || 'Unknown HTTP error';
    }
    return String(error);
  }
}
