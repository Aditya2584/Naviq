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

export const semanticTargetSchema = z
  .object({
    role: z.string().trim().min(1).max(60).nullable().optional(),
    tagName: z.string().trim().min(1).max(30).nullable().optional(),
    accessibleName: z.string().trim().min(1).max(160).nullable().optional(),
    text: z.string().trim().min(1).max(160).nullable().optional(),
    placeholder: z.string().trim().min(1).max(160).nullable().optional(),
    inputType: z.string().trim().min(1).max(40).nullable().optional(),
    name: z.string().trim().min(1).max(100).nullable().optional(),
    category: z
      .enum([
        'clickable',
        'text-input',
        'select',
        'checkbox',
        'radio',
        'other-control',
      ])
      .nullable()
      .optional(),
    contextDescription: z.string().trim().min(1).max(240).nullable().optional(),
  })
  .strict();

export const actionInputSchema = z
  .object({
    text: z.string().max(2000).optional(),
    url: z.string().trim().min(1).max(2000).optional(),
    direction: z.enum(['up', 'down', 'top', 'bottom']).optional(),
    amount: z.number().int().min(1).max(10000).optional(),
    block: z.enum(['start', 'center', 'end', 'nearest']).optional(),
    bypassCache: z.boolean().optional(),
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
    explanation: z.string().trim().min(1).max(500),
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
    explanation: z.string().trim().min(1).max(500),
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
