import { describe, it, expect } from 'vitest';
import {
  transition,
  isTerminalState,
  canReceivePatientReply,
  type TransitionEvent,
} from '../appointment-session.js';
import type { AppointmentStatus } from '../db.js';

describe('transition', () => {
  it('SCHEDULED + REMINDER_SENT → REMINDER_QUEUED (Phase 1 first step)', () => {
    expect(transition('SCHEDULED', 'REMINDER_SENT')).toBe('REMINDER_QUEUED');
  });

  it('REMINDER_QUEUED + REMINDER_SENT → AWAITING_RESPONSE', () => {
    expect(transition('REMINDER_QUEUED', 'REMINDER_SENT')).toBe('AWAITING_RESPONSE');
  });

  it('AWAITING_RESPONSE + CONFIRMED → CONFIRMED', () => {
    expect(transition('AWAITING_RESPONSE', 'CONFIRMED')).toBe('CONFIRMED');
  });

  it('AWAITING_RESPONSE + CANCELLED → CANCELLED', () => {
    expect(transition('AWAITING_RESPONSE', 'CANCELLED')).toBe('CANCELLED');
  });

  it('AWAITING_RESPONSE + CHANGE_REQUESTED → CHANGE_REQUESTED', () => {
    expect(transition('AWAITING_RESPONSE', 'CHANGE_REQUESTED')).toBe('CHANGE_REQUESTED');
  });

  it('AWAITING_RESPONSE + HELP_REQUESTED → HELP_REQUESTED', () => {
    expect(transition('AWAITING_RESPONSE', 'HELP_REQUESTED')).toBe('HELP_REQUESTED');
  });

  it('AWAITING_RESPONSE + NON_RESPONSE → NON_RESPONSE', () => {
    expect(transition('AWAITING_RESPONSE', 'NON_RESPONSE')).toBe('NON_RESPONSE');
  });

  it('AWAITING_RESPONSE + TASK_CREATED → TASK_OPEN', () => {
    expect(transition('AWAITING_RESPONSE', 'TASK_CREATED')).toBe('TASK_OPEN');
  });

  it('HELP_REQUESTED + TASK_CREATED → TASK_OPEN', () => {
    expect(transition('HELP_REQUESTED', 'TASK_CREATED')).toBe('TASK_OPEN');
  });

  it('CHANGE_REQUESTED + TASK_CREATED → TASK_OPEN', () => {
    expect(transition('CHANGE_REQUESTED', 'TASK_CREATED')).toBe('TASK_OPEN');
  });

  it('NON_RESPONSE + DNA_MARKED → DNA', () => {
    expect(transition('NON_RESPONSE', 'DNA_MARKED')).toBe('DNA');
  });

  it('NON_RESPONSE + SLOT_OFFERED → AWAITING_RESPONSE', () => {
    expect(transition('NON_RESPONSE', 'SLOT_OFFERED')).toBe('AWAITING_RESPONSE');
  });

  it('TASK_OPEN + TASK_RESOLVED → CONFIRMED', () => {
    expect(transition('TASK_OPEN', 'TASK_RESOLVED')).toBe('CONFIRMED');
  });

  it('NON_RESPONSE + CONFIRMED → CONFIRMED (staff override)', () => {
    expect(transition('NON_RESPONSE', 'CONFIRMED')).toBe('CONFIRMED');
  });

  it('CHANGE_REQUESTED + CANCELLED → CANCELLED', () => {
    expect(transition('CHANGE_REQUESTED', 'CANCELLED')).toBe('CANCELLED');
  });

  it('AWAITING_RESPONSE + RECOVERED → RECOVERED', () => {
    expect(transition('AWAITING_RESPONSE', 'RECOVERED')).toBe('RECOVERED');
  });

  it('invalid transition returns null', () => {
    expect(transition('CONFIRMED', 'REMINDER_SENT')).toBeNull();
  });

  it('invalid transition from terminal CANCELLED returns null', () => {
    expect(transition('CANCELLED', 'CONFIRMED')).toBeNull();
  });

  it('invalid transition from terminal DNA returns null', () => {
    expect(transition('DNA', 'SLOT_OFFERED')).toBeNull();
  });
});

describe('isTerminalState', () => {
  const terminals: AppointmentStatus[] = ['CONFIRMED', 'CANCELLED', 'DNA', 'RECOVERED'];
  const nonTerminals: AppointmentStatus[] = [
    'SCHEDULED', 'REMINDER_QUEUED', 'REMINDER_SENT', 'AWAITING_RESPONSE',
    'CHANGE_REQUESTED', 'HELP_REQUESTED', 'NON_RESPONSE', 'TASK_OPEN',
  ];

  it.each(terminals)('%s is terminal', (status) => {
    expect(isTerminalState(status)).toBe(true);
  });

  it.each(nonTerminals)('%s is not terminal', (status) => {
    expect(isTerminalState(status)).toBe(false);
  });
});

describe('canReceivePatientReply', () => {
  const replyable: AppointmentStatus[] = ['AWAITING_RESPONSE', 'CHANGE_REQUESTED', 'HELP_REQUESTED'];
  const notReplyable: AppointmentStatus[] = [
    'SCHEDULED', 'REMINDER_QUEUED', 'REMINDER_SENT',
    'NON_RESPONSE', 'TASK_OPEN', 'CONFIRMED', 'CANCELLED', 'DNA', 'RECOVERED',
  ];

  it.each(replyable)('%s can receive reply', (status) => {
    expect(canReceivePatientReply(status)).toBe(true);
  });

  it.each(notReplyable)('%s cannot receive reply', (status) => {
    expect(canReceivePatientReply(status)).toBe(false);
  });
});
