import { z } from 'zod';
import { intentRepresentationSchema } from './intentSchemas.js';

export const PLAN_ACTION_TYPES = [
  'CLICK',
  'TYPE',
  'CLEAR',
  'FOCUS',
  'SCROLL',
  'SCROLL_INTO_VIEW',
  'NAVIGATE',
  'BACK',
  'FORWARD',
  'RELOAD',
];

export const PLAN_ACTION_STATUSES = [
  'PENDING',
  'READY',
  'BLOCKED',
  'APPROVAL_REQUIRED',
  'INVALID',
];

export const PLAN_STATUSES = [
  'READY',
  'AWAITING_APPROVAL',
  'NEEDS_CONTEXT',
  'BLOCKED',
  'INVALID',
];

export const RISK_LEVELS = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

export const COMPLETENESS_STATUSES = [
  'VALID_COMPLETE',
  'VALID_WITH_LIMITATIONS',
  'INCOMPLETE',
  'INVALID',
  'NEEDS_CLARIFICATION',
];

function emptyStringToNull(val) {
  return typeof val === 'string' && val.trim() === '' ? null : val;
}

function optionalNullableString(maxLen) {
  return z.preprocess(
    emptyStringToNull,
    z.string().trim().min(1).max(maxLen).nullable().optional()
  );
}

export const semanticTargetSchema = z
  .object({
    role: optionalNullableString(60),
    tagName: optionalNullableString(30),
    accessibleName: optionalNullableString(160),
    text: optionalNullableString(160),
    placeholder: optionalNullableString(160),
    inputType: optionalNullableString(40),
    name: optionalNullableString(100),
    category: z.preprocess(
      emptyStringToNull,
      z
        .enum([
          'clickable',
          'text-input',
          'select',
          'checkbox',
          'radio',
          'other-control',
        ])
        .nullable()
        .optional()
    ),
    contextDescription: optionalNullableString(240),
    urlHint: optionalNullableString(240),
    domainHint: optionalNullableString(120),
  })
  .strict();

export const actionInputSchema = z
  .object({
    text: z.string().max(2000).nullable().optional(),
    url: optionalNullableString(2000),
    direction: z.preprocess(
      emptyStringToNull,
      z.enum(['up', 'down', 'top', 'bottom']).nullable().optional()
    ),
    amount: z.number().int().min(1).max(10000).nullable().optional(),
    block: z.preprocess(
      emptyStringToNull,
      z.enum(['start', 'center', 'end', 'nearest']).nullable().optional()
    ),
    bypassCache: z.boolean().nullable().optional(),
  })
  .strict();

export const plannedActionSchema = z
  .object({
    actionId: z.string().trim().min(1).max(64),
    stepNumber: z.number().int().min(1).max(50),
    actionType: z.enum(PLAN_ACTION_TYPES),
    description: z.string().trim().min(1).max(300),
    target: semanticTargetSchema.nullable().default(null),
    input: actionInputSchema.nullable().default(null),
    preconditions: z.array(z.string().trim().min(1).max(240)).min(1).max(10),
    expectedOutcome: z.string().trim().min(1).max(240),
    verificationRequirement: z.string().trim().min(1).max(240),
    riskLevel: z.enum(RISK_LEVELS),
    requiresApproval: z.boolean(),
    approvalReason: z.string().trim().min(1).max(240).nullable().default(null),
    status: z.enum(PLAN_ACTION_STATUSES).default('PENDING'),
  })
  .strict();

export const modelPlanOutputSchema = z
  .object({
    explanation: z.string().trim().min(1).max(1000),
    expectedFinalOutcome: z.string().trim().min(1).max(500).nullable().optional().default(null),
    limitations: z.array(z.string().trim().min(1).max(300)).max(10).default([]),
    planStatusHint: z.enum(['READY', 'NEEDS_CONTEXT']).default('READY'),
    actions: z.array(plannedActionSchema).min(1).max(25),
  })
  .strict();

export const actionPlanSchema = z
  .object({
    planId: z.string().trim().min(1).max(80),
    goal: z.string().trim().min(1).max(300),
    status: z.enum(PLAN_STATUSES),
    createdAt: z.string().trim().min(1),
    explanation: z.string().trim().min(1).max(1000),
    expectedFinalOutcome: z.string().trim().min(1).max(500).nullable().default(null),
    limitations: z.array(z.string().trim().min(1).max(300)).max(10).default([]),
    totalActions: z.number().int().min(0).max(25),
    stoppedAtApprovalBoundary: z.boolean(),
    actions: z.array(plannedActionSchema).max(25),
  })
  .strict();

export const pageContextSchema = z
  .object({
    page: z
      .object({
        title: z.string().max(300).optional(),
        url: z.string().max(2000),
        hostname: z.string().max(255).optional(),
        description: z.string().max(500).optional(),
      })
      .strict(),
    headings: z.array(z.any()).max(50).optional(),
    text: z.array(z.any()).max(50).optional(),
    links: z.array(z.any()).max(100).optional(),
    buttons: z.array(z.any()).max(100).optional(),
    inputs: z.array(z.any()).max(100).optional(),
    forms: z.array(z.any()).max(50).optional(),
    dialogs: z.array(z.any()).max(20).optional(),
    searchInterfaces: z.any().optional(),
    observedAt: z.string().max(64).optional(),
    observationEpoch: z.number().int().min(0).optional(),
  })
  .strict();

export const planTestRequestSchema = z
  .object({
    intent: intentRepresentationSchema,
    pageContext: pageContextSchema.nullable().optional().default(null),
  })
  .strict();

export const validatePlanTestRequestSchema = z
  .object({
    plan: z.record(z.any()),
    pageContext: pageContextSchema.nullable().optional().default(null),
  })
  .strict();
