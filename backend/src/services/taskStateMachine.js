/**
 * Centralized Task State Machine for Naviq (Phase 5.1).
 * Defines all valid lifecycle states, allowed transitions, terminal-state protection,
 * and immutable transition history recording.
 */

export const TASK_LIFECYCLE_STATES = {
  RECEIVED: 'RECEIVED',
  UNDERSTANDING: 'UNDERSTANDING',
  NEEDS_CLARIFICATION: 'NEEDS_CLARIFICATION',
  PLANNING: 'PLANNING',
  VALIDATING: 'VALIDATING',
  AWAITING_APPROVAL: 'AWAITING_APPROVAL',
  READY_FOR_EXECUTION: 'READY_FOR_EXECUTION',
  EXECUTING: 'EXECUTING',
  VERIFYING: 'VERIFYING',
  RECOVERING: 'RECOVERING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
};

export const ALL_TASK_STATES = Object.values(TASK_LIFECYCLE_STATES);

export const TERMINAL_TASK_STATES = new Set([
  TASK_LIFECYCLE_STATES.COMPLETED,
  TASK_LIFECYCLE_STATES.FAILED,
  TASK_LIFECYCLE_STATES.CANCELLED,
]);

export const VALID_STATE_TRANSITIONS = Object.freeze({
  [TASK_LIFECYCLE_STATES.RECEIVED]: new Set([
    TASK_LIFECYCLE_STATES.UNDERSTANDING,
    TASK_LIFECYCLE_STATES.FAILED,
    TASK_LIFECYCLE_STATES.CANCELLED,
  ]),
  [TASK_LIFECYCLE_STATES.UNDERSTANDING]: new Set([
    TASK_LIFECYCLE_STATES.NEEDS_CLARIFICATION,
    TASK_LIFECYCLE_STATES.PLANNING,
    TASK_LIFECYCLE_STATES.FAILED,
    TASK_LIFECYCLE_STATES.CANCELLED,
  ]),
  [TASK_LIFECYCLE_STATES.NEEDS_CLARIFICATION]: new Set([
    TASK_LIFECYCLE_STATES.UNDERSTANDING,
    TASK_LIFECYCLE_STATES.PLANNING,
    TASK_LIFECYCLE_STATES.FAILED,
    TASK_LIFECYCLE_STATES.CANCELLED,
  ]),
  [TASK_LIFECYCLE_STATES.PLANNING]: new Set([
    TASK_LIFECYCLE_STATES.VALIDATING,
    TASK_LIFECYCLE_STATES.NEEDS_CLARIFICATION,
    TASK_LIFECYCLE_STATES.FAILED,
    TASK_LIFECYCLE_STATES.CANCELLED,
  ]),
  [TASK_LIFECYCLE_STATES.VALIDATING]: new Set([
    TASK_LIFECYCLE_STATES.AWAITING_APPROVAL,
    TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION,
    TASK_LIFECYCLE_STATES.NEEDS_CLARIFICATION,
    TASK_LIFECYCLE_STATES.FAILED,
    TASK_LIFECYCLE_STATES.CANCELLED,
  ]),
  [TASK_LIFECYCLE_STATES.AWAITING_APPROVAL]: new Set([
    TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION,
    TASK_LIFECYCLE_STATES.FAILED,
    TASK_LIFECYCLE_STATES.CANCELLED,
  ]),
  [TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION]: new Set([
    TASK_LIFECYCLE_STATES.EXECUTING,
    TASK_LIFECYCLE_STATES.AWAITING_APPROVAL,
    TASK_LIFECYCLE_STATES.FAILED,
    TASK_LIFECYCLE_STATES.CANCELLED,
  ]),
  [TASK_LIFECYCLE_STATES.EXECUTING]: new Set([
    TASK_LIFECYCLE_STATES.VERIFYING,
    TASK_LIFECYCLE_STATES.RECOVERING,
    TASK_LIFECYCLE_STATES.AWAITING_APPROVAL,
    TASK_LIFECYCLE_STATES.FAILED,
    TASK_LIFECYCLE_STATES.CANCELLED,
  ]),
  [TASK_LIFECYCLE_STATES.VERIFYING]: new Set([
    TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION,
    TASK_LIFECYCLE_STATES.EXECUTING,
    TASK_LIFECYCLE_STATES.COMPLETED,
    TASK_LIFECYCLE_STATES.RECOVERING,
    TASK_LIFECYCLE_STATES.FAILED,
    TASK_LIFECYCLE_STATES.CANCELLED,
  ]),
  [TASK_LIFECYCLE_STATES.RECOVERING]: new Set([
    TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION,
    TASK_LIFECYCLE_STATES.EXECUTING,
    TASK_LIFECYCLE_STATES.PLANNING,
    TASK_LIFECYCLE_STATES.NEEDS_CLARIFICATION,
    TASK_LIFECYCLE_STATES.AWAITING_APPROVAL,
    TASK_LIFECYCLE_STATES.FAILED,
    TASK_LIFECYCLE_STATES.CANCELLED,
  ]),
  [TASK_LIFECYCLE_STATES.COMPLETED]: new Set(),
  [TASK_LIFECYCLE_STATES.FAILED]: new Set(),
  [TASK_LIFECYCLE_STATES.CANCELLED]: new Set(),
});

export class InvalidStateTransitionError extends Error {
  constructor(fromState, toState, reason = null) {
    super(
      reason ||
        `Invalid task state transition from "${fromState}" to "${toState}".`
    );
    this.name = 'InvalidStateTransitionError';
    this.statusCode = 409;
    this.code = 'INVALID_STATE_TRANSITION';
    this.fromState = fromState;
    this.toState = toState;
    this.isOperational = true;
  }
}

export function isTerminalState(state) {
  return TERMINAL_TASK_STATES.has(state);
}

export function canTransition(fromState, toState) {
  const allowed = VALID_STATE_TRANSITIONS[fromState];
  if (!allowed) return false;
  return allowed.has(toState);
}

/**
 * Transitions a task record to `nextState` if valid.
 * Handles repeated identical transition requests idempotently.
 * Rejects transitions out of terminal states or disallowed transitions.
 *
 * @param {object} task
 * @param {string} nextState
 * @param {string} reason
 * @returns {{ task: object, changed: boolean, transition: object | null }}
 */
export function applyStateTransition(task, nextState, reason = 'State updated.') {
  if (!task || typeof task !== 'object') {
    throw new InvalidStateTransitionError('UNKNOWN', nextState, 'Task record is required.');
  }

  if (!ALL_TASK_STATES.includes(nextState)) {
    throw new InvalidStateTransitionError(
      task.currentState,
      nextState,
      `Unknown target task state "${nextState}".`
    );
  }

  const currentState = task.currentState;

  // Idempotent handling for repeated identical transition requests
  if (currentState === nextState) {
    return {
      task,
      changed: false,
      transition: null,
    };
  }

  if (isTerminalState(currentState)) {
    throw new InvalidStateTransitionError(
      currentState,
      nextState,
      `Cannot transition task from terminal state "${currentState}" to "${nextState}".`
    );
  }

  if (!canTransition(currentState, nextState)) {
    throw new InvalidStateTransitionError(currentState, nextState);
  }

  const now = new Date().toISOString();
  const transition = {
    fromState: currentState,
    toState: nextState,
    timestamp: now,
    reason: String(reason || 'State updated.').slice(0, 300),
  };

  const nextTask = {
    ...task,
    currentState: nextState,
    transitionHistory: [...(task.transitionHistory || []), transition],
    updatedAt: now,
    completedAt: isTerminalState(nextState) ? now : task.completedAt ?? null,
  };

  return {
    task: nextTask,
    changed: true,
    transition,
  };
}
