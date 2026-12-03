import { z } from 'zod';
import { safeNonEmptyString } from './validationSchemas.js';

export const INTENT_CATEGORIES = [
  'SEARCH',
  'NAVIGATE',
  'EXTRACT_INFORMATION',
  'COMPARE',
  'FORM_FILLING',
  'PURCHASE',
  'BOOKING',
  'COMMUNICATION',
  'DATA_MANAGEMENT',
  'OTHER',
];

export const CLARIFICATION_STATUSES = [
  'READY',
  'NEEDS_CLARIFICATION',
  'UNSUPPORTED',
  'INVALID',
];

export const CONSTRAINT_CATEGORIES = [
  'NUMERICAL',
  'CATEGORICAL',
  'TEMPORAL',
  'COMPARATIVE',
  'QUALITATIVE',
  'OPERATIONAL',
];

export const CONSTRAINT_OPERATORS = [
  'lt',
  'lte',
  'gt',
  'gte',
  'eq',
  'between',
  'contains',
  'top_n',
  'latest',
  'none',
];

export const EXPECTED_OUTCOME_TYPES = [
  'SEARCH_RESULTS',
  'NAVIGATION',
  'EXTRACTED_INFORMATION',
  'COMPARISON',
  'RECOMMENDATION',
  'SUMMARY',
  'COMPLETED_FORM',
  'BOOKING_PREPARATION',
  'ACTION_PREPARATION',
  'OTHER',
];

export const MISSING_INFO_SOURCES = [
  'USER_CLARIFICATION',
  'DISCOVERABLE_FROM_SITE',
  'OPTIONAL_PREFERENCE',
];

export const CONSTRAINT_POLARITIES = ['INCLUDE', 'EXCLUDE'];
export const REQUIREMENT_LEVELS = ['MANDATORY', 'PREFERRED'];
export const CONSTRAINT_COMBINATORS = ['AND', 'OR'];

function emptyStringToNull(val) {
  return typeof val === 'string' && val.trim() === '' ? null : val;
}

function optionalNullableString(maxLen) {
  return z.preprocess(
    emptyStringToNull,
    z.string().trim().min(1).max(maxLen).nullable().optional()
  );
}

export const intentCategorySchema = z.enum(INTENT_CATEGORIES);
export const clarificationStatusSchema = z.enum(CLARIFICATION_STATUSES);

export const intentEntitySchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    value: z.string().trim().min(1).max(200),
    confidence: z.number().min(0).max(1).default(0.8),
  })
  .strict();

export const intentConstraintSchema = z
  .object({
    type: z.string().trim().min(1).max(80),
    value: z.string().trim().min(1).max(200),
    explicit: z.boolean().default(true),
    category: z.preprocess(
      emptyStringToNull,
      z.enum(CONSTRAINT_CATEGORIES).nullable().optional()
    ),
    operator: z.preprocess(
      emptyStringToNull,
      z.enum(CONSTRAINT_OPERATORS).nullable().optional()
    ),
    numericValue: z.number().nullable().optional(),
    unit: optionalNullableString(40),
    originalText: optionalNullableString(200),
    polarity: z.preprocess(
      emptyStringToNull,
      z.enum(CONSTRAINT_POLARITIES).nullable().optional()
    ),
    requirementLevel: z.preprocess(
      emptyStringToNull,
      z.enum(REQUIREMENT_LEVELS).nullable().optional()
    ),
    combinator: z.preprocess(
      emptyStringToNull,
      z.enum(CONSTRAINT_COMBINATORS).nullable().optional()
    ),
    condition: optionalNullableString(200),
  })
  .strict();

export const missingInformationItemSchema = z
  .object({
    field: z.string().trim().min(1).max(80),
    reason: z.string().trim().min(1).max(240),
    blocksPlanning: z.boolean(),
    optional: z.boolean().default(false),
    source: z.preprocess(
      emptyStringToNull,
      z.enum(MISSING_INFO_SOURCES).nullable().optional()
    ),
  })
  .strict();

export const ambiguityItemSchema = z
  .object({
    description: z.string().trim().min(1).max(240),
    interpretations: z.array(z.string().trim().min(1).max(160)).min(2).max(5),
    reason: z.string().trim().min(1).max(240),
  })
  .strict();

/**
 * Schema for structured output returned directly by Gemini before deterministic clarification evaluation.
 */
export const intentModelOutputSchema = z
  .object({
    goal: z.string().trim().min(1).max(300),
    category: intentCategorySchema,
    expectedOutcome: z.preprocess(
      emptyStringToNull,
      z.enum(EXPECTED_OUTCOME_TYPES).nullable().optional()
    ),
    confidence: z.number().min(0).max(1),
    entities: z.array(intentEntitySchema).max(30),
    constraints: z.array(intentConstraintSchema).max(20),
    missingInformation: z.array(missingInformationItemSchema).max(20),
    ambiguities: z.array(ambiguityItemSchema).max(10),
    unsupportedReason: optionalNullableString(300).default(null),
  })
  .strict();

/**
 * Complete normalized Intent Representation schema used internally and by API callers.
 */
export const intentRepresentationSchema = z
  .object({
    originalInstruction: z.string().trim().min(1).max(2000),
    goal: z.string().trim().min(1).max(300),
    category: intentCategorySchema,
    expectedOutcome: z.preprocess(
      emptyStringToNull,
      z.enum(EXPECTED_OUTCOME_TYPES).nullable().optional()
    ),
    confidence: z.number().min(0).max(1),
    entities: z.array(intentEntitySchema).max(30),
    constraints: z.array(intentConstraintSchema).max(20),
    missingInformation: z.array(missingInformationItemSchema).max(20),
    ambiguities: z.array(ambiguityItemSchema).max(10),
    clarificationUpdates: z.array(z.string().trim().min(1).max(2000)).max(20).default([]),
    status: clarificationStatusSchema,
    clarificationQuestions: z.array(z.string().trim().min(1).max(300)).max(10),
    unsupportedReason: optionalNullableString(300).default(null),
  })
  .strict();

export const understandTestRequestSchema = z
  .object({
    task: safeNonEmptyString({ min: 1, max: 2000, field: 'task' }),
  })
  .strict();

export const clarifyTestRequestSchema = z
  .object({
    intent: intentRepresentationSchema,
    response: safeNonEmptyString({ min: 1, max: 2000, field: 'response' }),
  })
  .strict();
