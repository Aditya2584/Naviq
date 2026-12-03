import mongoose from 'mongoose';
import { ALL_TASK_STATES, TASK_LIFECYCLE_STATES } from '../services/taskStateMachine.js';

const transitionRecordSchema = new mongoose.Schema(
  {
    fromState: { type: String, enum: ALL_TASK_STATES, required: true },
    toState: { type: String, enum: ALL_TASK_STATES, required: true },
    timestamp: { type: String, required: true },
    reason: { type: String, required: true, maxlength: 300 },
  },
  { _id: false }
);

const clarificationTurnSchema = new mongoose.Schema(
  {
    turnNumber: { type: Number, required: true },
    questions: { type: [String], default: [] },
    userResponse: { type: String, default: null, maxlength: 2000 },
    timestamp: { type: String, required: true },
  },
  { _id: false }
);

const taskSchema = new mongoose.Schema(
  {
    taskId: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
      maxlength: 80,
    },
    sessionId: {
      type: String,
      default: null,
      index: true,
      trim: true,
      maxlength: 64,
    },
    originalInstruction: {
      type: String,
      required: true,
      maxlength: 2000,
    },
    currentState: {
      type: String,
      enum: ALL_TASK_STATES,
      default: TASK_LIFECYCLE_STATES.RECEIVED,
      required: true,
      index: true,
    },
    intentUnderstanding: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    clarificationHistory: {
      type: [clarificationTurnSchema],
      default: [],
    },
    validatedActionPlan: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    riskAssessment: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    completeness: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    approvalStatus: {
      type: String,
      enum: ['NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED'],
      default: 'NOT_REQUIRED',
      required: true,
    },
    approvalRecord: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    currentActionIndex: {
      type: Number,
      default: 0,
    },
    pauseRequested: {
      type: Boolean,
      default: false,
    },
    executionProgress: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    activeExecution: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    executedActions: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    recoveryHistory: {
      type: [mongoose.Schema.Types.Mixed],
      default: [],
    },
    recoveryStats: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({ replanCount: 0, retriesByAction: {} }),
    },
    transitionHistory: {
      type: [transitionRecordSchema],
      default: [],
    },
    assistantMessage: {
      type: String,
      default: null,
      maxlength: 1000,
    },
    error: {
      type: new mongoose.Schema(
        {
          code: { type: String, maxlength: 80 },
          message: { type: String, maxlength: 500 },
        },
        { _id: false }
      ),
      default: null,
    },
    completedAt: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

export const TaskModel =
  mongoose.models.Task || mongoose.model('Task', taskSchema);
