import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mock createLLMProvider before importing OllamaAdapter ─────────────────────
// vi.hoisted ensures variables are available at mock factory call time

const { mockChatWithMessages, mockHealthCheck } = vi.hoisted(() => ({
  mockChatWithMessages: vi.fn(),
  mockHealthCheck: vi.fn(),
}));

vi.mock('../llm-provider.js', () => ({
  createLLMProvider: vi.fn().mockReturnValue({
    chatWithMessages: mockChatWithMessages,
    healthCheck: mockHealthCheck,
  }),
}));

import { OllamaAdapter } from '../ollama-adapter.js';

const TEST_CONFIG = {
  host: 'http://localhost:11434',
  model: 'llama3.1:8b',
};

let adapter: OllamaAdapter;

beforeEach(() => {
  vi.clearAllMocks();
  adapter = new OllamaAdapter(TEST_CONFIG);
});

// ── generateReminderMessage ───────────────────────────────────────────────────

describe('generateReminderMessage', () => {
  it('returns LLM text stripped of fences', async () => {
    mockChatWithMessages.mockResolvedValueOnce({
      content: '```\nYou have a Cardiology appointment on Monday 3 August at 10:00.\n```',
      durationMs: 100,
    });
    const result = await adapter.generateReminderMessage(
      { specialty: 'Cardiology', scheduledAt: '2026-08-03T10:00:00Z' },
      'en'
    );
    expect(result).not.toContain('```');
    expect(result).toContain('Cardiology');
  });

  it('truncates to 300 characters', async () => {
    mockChatWithMessages.mockResolvedValueOnce({ content: 'A'.repeat(500), durationMs: 50 });
    const result = await adapter.generateReminderMessage(
      { specialty: 'Neurology', scheduledAt: '2026-08-04T10:00:00Z' },
      'en'
    );
    expect(result.length).toBeLessThanOrEqual(300);
  });

  it('returns fallback text on network error', async () => {
    mockChatWithMessages.mockRejectedValueOnce(new Error('network error'));
    const result = await adapter.generateReminderMessage(
      { specialty: 'Orthopaedics', scheduledAt: '2026-08-05T10:00:00Z' },
      'en'
    );
    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
  });
});

// ── generateRecoveryMessage ───────────────────────────────────────────────────

describe('generateRecoveryMessage', () => {
  it('returns a string message', async () => {
    mockChatWithMessages.mockResolvedValueOnce({
      content: 'We noticed you missed your appointment. A new slot is available.',
      durationMs: 80,
    });
    const result = await adapter.generateRecoveryMessage(
      { specialty: 'Cardiology', scheduledAt: '2026-08-03T10:00:00Z' },
      'en'
    );
    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
  });

  it('returns fallback on error', async () => {
    mockChatWithMessages.mockRejectedValueOnce(new Error('timeout'));
    const result = await adapter.generateRecoveryMessage(
      { specialty: 'Dermatology', scheduledAt: '2026-08-06T10:00:00Z' },
      'en'
    );
    expect(typeof result).toBe('string');
  });
});

// ── parsePatientResponse ──────────────────────────────────────────────────────

describe('parsePatientResponse', () => {
  it('parses confirm intent from JSON response', async () => {
    mockChatWithMessages.mockResolvedValueOnce({
      content: JSON.stringify({ intent: 'confirm' }),
      durationMs: 120,
    });
    const result = await adapter.parsePatientResponse('Yes I will attend');
    expect(result.intent).toBe('confirm');
    expect(typeof result.durationMs).toBe('number');
  });

  it('parses cancel intent with barrier', async () => {
    mockChatWithMessages.mockResolvedValueOnce({
      content: JSON.stringify({ intent: 'cancel', extracted_barriers: ["can't get there"] }),
      durationMs: 130,
    });
    const result = await adapter.parsePatientResponse("I can't make it");
    expect(result.intent).toBe('cancel');
    expect(result.extracted_barriers).toContain("can't get there");
  });

  it('falls back to unknown intent on malformed JSON', async () => {
    mockChatWithMessages.mockResolvedValueOnce({ content: 'not valid json {{{{', durationMs: 50 });
    const result = await adapter.parsePatientResponse('gibberish');
    expect(result.intent).toBe('unknown');
  });

  it('falls back to unknown intent on network error', async () => {
    mockChatWithMessages.mockRejectedValueOnce(new Error('LLM unavailable'));
    const result = await adapter.parsePatientResponse('Yes please');
    expect(result.intent).toBe('unknown');
  });
});

// ── classifyBarrier ───────────────────────────────────────────────────────────

describe('classifyBarrier', () => {
  it('classifies transport barrier correctly', async () => {
    mockChatWithMessages.mockResolvedValueOnce({
      content: JSON.stringify({ type: 'transport', routing: 'navigator' }),
      durationMs: 110,
    });
    const result = await adapter.classifyBarrier("I have no way to get there");
    expect(result.type).toBe('transport');
    expect(result.routing).toBe('navigator');
    expect(typeof result.durationMs).toBe('number');
  });

  it('falls back to other/navigator on malformed JSON', async () => {
    mockChatWithMessages.mockResolvedValueOnce({ content: '{ bad json', durationMs: 50 });
    const result = await adapter.classifyBarrier('some barrier text');
    expect(result.type).toBe('other');
    expect(result.routing).toBe('navigator');
  });

  it('falls back on network error', async () => {
    mockChatWithMessages.mockRejectedValueOnce(new Error('offline'));
    const result = await adapter.classifyBarrier('caring responsibilities');
    expect(result.type).toBe('other');
    expect(result.routing).toBe('navigator');
  });
});
