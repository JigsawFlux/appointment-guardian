import type { AppointmentStatus } from './db.js';

export type { AppointmentStatus };

export type TransitionEvent =
  | 'REMINDER_SENT'
  | 'CONFIRMED'
  | 'CANCELLED'
  | 'CHANGE_REQUESTED'
  | 'HELP_REQUESTED'
  | 'NON_RESPONSE'
  | 'TASK_CREATED'
  | 'TASK_RESOLVED'
  | 'DNA_MARKED'
  | 'SLOT_OFFERED'
  | 'RECOVERED';

type TransitionMap = Partial<Record<AppointmentStatus, Partial<Record<TransitionEvent, AppointmentStatus>>>>;

const TRANSITIONS: TransitionMap = {
  SCHEDULED: {
    REMINDER_SENT: 'REMINDER_QUEUED',
  },
  REMINDER_QUEUED: {
    REMINDER_SENT: 'AWAITING_RESPONSE',
  },
  REMINDER_SENT: {
    REMINDER_SENT: 'AWAITING_RESPONSE',
  },
  AWAITING_RESPONSE: {
    CONFIRMED: 'CONFIRMED',
    CANCELLED: 'CANCELLED',
    CHANGE_REQUESTED: 'CHANGE_REQUESTED',
    HELP_REQUESTED: 'HELP_REQUESTED',
    TASK_CREATED: 'TASK_OPEN',
    NON_RESPONSE: 'NON_RESPONSE',
    RECOVERED: 'RECOVERED',
  },
  CHANGE_REQUESTED: {
    SLOT_OFFERED: 'AWAITING_RESPONSE',
    TASK_CREATED: 'TASK_OPEN',
    CANCELLED: 'CANCELLED',
  },
  HELP_REQUESTED: {
    TASK_CREATED: 'TASK_OPEN',
    CONFIRMED: 'CONFIRMED',
  },
  TASK_OPEN: {
    TASK_RESOLVED: 'CONFIRMED',
    CANCELLED: 'CANCELLED',
  },
  NON_RESPONSE: {
    DNA_MARKED: 'DNA',
    SLOT_OFFERED: 'AWAITING_RESPONSE',
    CONFIRMED: 'CONFIRMED',
  },
};

const TERMINAL_STATES: ReadonlySet<AppointmentStatus> = new Set([
  'CONFIRMED',
  'CANCELLED',
  'DNA',
  'RECOVERED',
]);

const REPLY_STATES: ReadonlySet<AppointmentStatus> = new Set([
  'AWAITING_RESPONSE',
  'CHANGE_REQUESTED',
  'HELP_REQUESTED',
]);

export function transition(
  current: AppointmentStatus,
  event: TransitionEvent
): AppointmentStatus | null {
  return TRANSITIONS[current]?.[event] ?? null;
}

export function isTerminalState(status: AppointmentStatus): boolean {
  return TERMINAL_STATES.has(status);
}

export function canReceivePatientReply(status: AppointmentStatus): boolean {
  return REPLY_STATES.has(status);
}
