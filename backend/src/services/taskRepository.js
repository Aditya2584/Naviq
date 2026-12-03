import mongoose from 'mongoose';
import { TaskModel } from '../models/Task.js';

/**
 * Task persistence repository.
 * Uses MongoDB (Mongoose TaskModel) when connected, and falls back to an
 * in-memory store during isolated unit tests where MongoDB is not connected.
 */
export function createTaskRepository(deps = {}) {
  const memoryStore = deps.memoryStore || new Map();

  function isDatabaseConnected() {
    return (
      typeof deps.useDatabase === 'boolean'
        ? deps.useDatabase
        : mongoose.connection.readyState === 1
    );
  }

  function toPlainTask(doc) {
    if (!doc) return null;
    const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
    delete obj._id;
    return {
      ...obj,
      createdAt:
        obj.createdAt instanceof Date
          ? obj.createdAt.toISOString()
          : obj.createdAt || null,
      updatedAt:
        obj.updatedAt instanceof Date
          ? obj.updatedAt.toISOString()
          : obj.updatedAt || null,
    };
  }

  async function create(taskData) {
    if (isDatabaseConnected()) {
      const created = await TaskModel.create(taskData);
      return toPlainTask(created);
    }

    if (memoryStore.has(taskData.taskId)) {
      const err = new Error(`Duplicate taskId "${taskData.taskId}".`);
      err.code = 11000;
      throw err;
    }

    const now = new Date().toISOString();
    const record = {
      ...structuredClone(taskData),
      createdAt: taskData.createdAt || now,
      updatedAt: taskData.updatedAt || now,
    };
    memoryStore.set(record.taskId, record);
    return structuredClone(record);
  }

  async function findByTaskId(taskId) {
    if (isDatabaseConnected()) {
      const found = await TaskModel.findOne({ taskId }).lean();
      return toPlainTask(found);
    }

    const found = memoryStore.get(taskId);
    return found ? structuredClone(found) : null;
  }

  async function save(taskData) {
    if (isDatabaseConnected()) {
      const updated = await TaskModel.findOneAndUpdate(
        { taskId: taskData.taskId },
        {
          $set: {
            sessionId: taskData.sessionId ?? null,
            originalInstruction: taskData.originalInstruction,
            currentState: taskData.currentState,
            intentUnderstanding: taskData.intentUnderstanding ?? null,
            clarificationHistory: taskData.clarificationHistory || [],
            validatedActionPlan: taskData.validatedActionPlan ?? null,
            riskAssessment: taskData.riskAssessment ?? null,
            completeness: taskData.completeness ?? null,
            approvalStatus: taskData.approvalStatus || 'NOT_REQUIRED',
            approvalRecord: taskData.approvalRecord ?? null,
            currentActionIndex: taskData.currentActionIndex ?? 0,
            pauseRequested: Boolean(taskData.pauseRequested),
            executionProgress: taskData.executionProgress ?? null,
            activeExecution: taskData.activeExecution ?? null,
            executedActions: taskData.executedActions || [],
            recoveryHistory: taskData.recoveryHistory || [],
            recoveryStats: taskData.recoveryStats || {
              replanCount: 0,
              retriesByAction: {},
            },
            transitionHistory: taskData.transitionHistory || [],
            assistantMessage: taskData.assistantMessage ?? null,
            error: taskData.error ?? null,
            completedAt: taskData.completedAt ?? null,
          },
        },
        { new: true, runValidators: true }
      ).lean();
      return toPlainTask(updated);
    }

    const existing = memoryStore.get(taskData.taskId);
    const now = new Date().toISOString();
    const next = {
      ...structuredClone(taskData),
      createdAt: existing?.createdAt || taskData.createdAt || now,
      updatedAt: now,
    };
    memoryStore.set(next.taskId, next);
    return structuredClone(next);
  }

  return {
    create,
    findByTaskId,
    save,
  };
}
