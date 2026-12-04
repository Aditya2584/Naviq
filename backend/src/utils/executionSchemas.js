import { z } from 'zod';
import {
  PLAN_ACTION_TYPES,
  RISK_LEVELS,
  actionInputSchema,
  semanticTargetSchema,
} from './planSchemas.js';
import { safeNonEmptyString, sessionIdSchema } from './validationSchemas.js';

export const EXECUTION_CONTRACT_VERSION = '1.0.0';

export const EXECUTION_RESULT_STATUSES = [
  'SUCCESS',
  'FAILED',
  'BLOCKED',
  'REJECTED',
  'TIMEOUT',
  'UNKNOWN',
];

export const executionActionRequestSchema = z
  .object({
    contractVersion: z.literal(EXECUTION_CONTRACT_VERSION),
    correlationId: safeNonEmptyString({ min: 4, max: 80, field: 'correlationId' }),
    taskId: safeNonEmptyString({ min: 4, max: 80, field: 'taskId' }),
    sessionId: sessionIdSchema,
    planId: safeNonEmptyString({ min: 4, max: 80, field: 'planId' }),
    planHash: z.string().regex(/^[a-f0-9]{64}$/i, 'planHash must be a SHA-256 hex string.'),
    actionId: safeNonEmptyString({ min: 1, max: 64, field: 'actionId' }),
    stepNumber: z.number().int().min(1).max(50),
    actionType: z.enum(PLAN_ACTION_TYPES),
    parameters: actionInputSchema.nullable().default(null),
    target: semanticTargetSchema.nullable().default(null),
    expectedOutcome: safeNonEmptyString({ min: 1, max: 240, field: 'expectedOutcome' }),
    verificationCriteria: safeNonEmptyString({
      min: 1,
      max: 240,
      field: 'verificationCriteria',
    }),
    riskLevel: z.enum(RISK_LEVELS),
    requiresApproval: z.boolean(),
    taskContext: z
      .object({
        originalInstruction: z.string().max(1000).nullable().optional(),
        goal: z.string().max(400).nullable().optional(),
        actionDescription: z.string().max(400).nullable().optional(),
        constraints: z.array(z.string().max(200)).max(20).optional().default([]),
      })
      .nullable()
      .optional()
      .default(null),
    timestamp: safeNonEmptyString({ min: 10, max: 40, field: 'timestamp' }),
    expiresAt: safeNonEmptyString({ min: 10, max: 40, field: 'expiresAt' }),
  })
  .strict();

export const executionActionAcceptedSchema = z
  .object({
    contractVersion: z.literal(EXECUTION_CONTRACT_VERSION),
    correlationId: safeNonEmptyString({ min: 4, max: 80, field: 'correlationId' }),
    taskId: safeNonEmptyString({ min: 4, max: 80, field: 'taskId' }),
    sessionId: sessionIdSchema,
    planId: safeNonEmptyString({ min: 4, max: 80, field: 'planId' }),
    actionId: safeNonEmptyString({ min: 1, max: 64, field: 'actionId' }),
    timestamp: safeNonEmptyString({ min: 10, max: 40, field: 'timestamp' }),
  })
  .strict();

export const executionActionRejectedSchema = z
  .object({
    contractVersion: z.literal(EXECUTION_CONTRACT_VERSION),
    correlationId: safeNonEmptyString({ min: 4, max: 80, field: 'correlationId' }),
    taskId: safeNonEmptyString({ min: 4, max: 80, field: 'taskId' }),
    sessionId: sessionIdSchema,
    planId: safeNonEmptyString({ min: 4, max: 80, field: 'planId' }),
    actionId: safeNonEmptyString({ min: 1, max: 64, field: 'actionId' }),
    reasonCode: safeNonEmptyString({ min: 2, max: 80, field: 'reasonCode' }),
    message: safeNonEmptyString({ min: 1, max: 500, field: 'message' }),
    timestamp: safeNonEmptyString({ min: 10, max: 40, field: 'timestamp' }),
  })
  .strict();

export const executionActionResultSchema = z
  .object({
    contractVersion: z.literal(EXECUTION_CONTRACT_VERSION),
    correlationId: safeNonEmptyString({ min: 4, max: 80, field: 'correlationId' }),
    taskId: safeNonEmptyString({ min: 4, max: 80, field: 'taskId' }),
    sessionId: sessionIdSchema,
    planId: safeNonEmptyString({ min: 4, max: 80, field: 'planId' }),
    planHash: z.string().regex(/^[a-f0-9]{64}$/i, 'planHash must be a SHA-256 hex string.'),
    actionId: safeNonEmptyString({ min: 1, max: 64, field: 'actionId' }),
    status: z.enum(EXECUTION_RESULT_STATUSES),
    verified: z.boolean(),
    durationMs: z.number().min(0).max(120000).default(0),
    details: z.record(z.any()).nullable().optional().default(null),
    error: z
      .object({
        code: safeNonEmptyString({ min: 2, max: 80, field: 'error.code' }),
        message: safeNonEmptyString({ min: 1, max: 500, field: 'error.message' }),
      })
      .strict()
      .nullable()
      .optional()
      .default(null),
    timestamp: safeNonEmptyString({ min: 10, max: 40, field: 'timestamp' }),
  })
  .strict();
