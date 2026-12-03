import { useState } from 'react';

const TASK_STATUS_BADGES = {
  SUBMITTING: 'bg-indigo-500/10 border-indigo-500/25 text-indigo-300',
  NEEDS_CLARIFICATION: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  AWAITING_APPROVAL: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  COMPLETED: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300',
  FAILED: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
};

const RISK_BADGES = {
  LOW: 'text-emerald-400 bg-emerald-500/10',
  MEDIUM: 'text-sky-300 bg-sky-500/10',
  HIGH: 'text-amber-300 bg-amber-500/10',
  CRITICAL: 'text-rose-300 bg-rose-500/10',
};

export default function TaskResultPanel({
  taskState,
  onClarify,
  onReset,
}) {
  const [clarificationInput, setClarificationInput] = useState('');

  if (!taskState || taskState.status === 'IDLE') {
    return null;
  }

  const isSubmitting = taskState.status === 'SUBMITTING';
  const needsClarification = taskState.status === 'NEEDS_CLARIFICATION';

  const handleClarifySubmit = (e) => {
    e.preventDefault();
    const trimmed = clarificationInput.trim();
    if (!trimmed || isSubmitting) return;
    onClarify(trimmed);
    setClarificationInput('');
  };

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/70 p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
              TASK_STATUS_BADGES[taskState.status] || TASK_STATUS_BADGES.FAILED
            }`}
          >
            {taskState.status}
          </span>
          {taskState.taskId && (
            <span className="truncate font-mono text-[10px] text-zinc-500" title={taskState.taskId}>
              {taskState.taskId}
            </span>
          )}
        </div>
        {!isSubmitting && (
          <button
            type="button"
            onClick={onReset}
            className="shrink-0 text-[10px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            Clear
          </button>
        )}
      </div>

      {taskState.instruction && (
        <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 px-2.5 py-1.5 text-[11px] text-zinc-300">
          <span className="text-zinc-500 mr-1">Task:</span>
          {taskState.instruction}
        </div>
      )}

      {isSubmitting && (
        <p className="text-[11px] text-indigo-300 animate-pulse">
          Processing instruction with Naviq AI...
        </p>
      )}

      {taskState.assistantMessage && !isSubmitting && (
        <p className="text-xs text-zinc-100 leading-relaxed">
          {taskState.assistantMessage}
        </p>
      )}

      {taskState.intent && !isSubmitting && (
        <div className="flex flex-wrap gap-1.5 text-[10px]">
          <span className="rounded bg-zinc-800 px-1.5 py-0.5 text-indigo-300 font-medium">
            {taskState.intent.category}
          </span>
          <span className="rounded bg-zinc-800/80 px-1.5 py-0.5 text-zinc-300">
            Goal: {taskState.intent.goal}
          </span>
        </div>
      )}

      {needsClarification && (
        <div className="space-y-2 pt-1.5 border-t border-zinc-800/80">
          {Array.isArray(taskState.clarificationQuestions) &&
            taskState.clarificationQuestions.length > 0 && (
              <ul className="space-y-1 text-[11px] text-amber-200/90 list-disc pl-4">
                {taskState.clarificationQuestions.map((q, idx) => (
                  <li key={idx}>{q}</li>
                ))}
              </ul>
            )}

          <form onSubmit={handleClarifySubmit} className="flex gap-1.5">
            <input
              type="text"
              value={clarificationInput}
              onChange={(e) => setClarificationInput(e.target.value)}
              placeholder="Provide clarification..."
              disabled={isSubmitting}
              className="flex-1 min-w-0 rounded-lg border border-zinc-700 bg-zinc-950/80 px-2.5 py-1.5 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500/80 focus:outline-none select-text"
            />
            <button
              type="submit"
              disabled={isSubmitting || !clarificationInput.trim()}
              className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-2.5 py-1.5 text-[11px] font-medium text-white cursor-pointer disabled:bg-zinc-800 disabled:text-zinc-500 disabled:cursor-not-allowed"
            >
              Reply
            </button>
          </form>
        </div>
      )}

      {taskState.plan && Array.isArray(taskState.plan.actions) && !isSubmitting && (
        <div className="space-y-1.5 pt-1.5 border-t border-zinc-800/80">
          <div className="flex items-center justify-between text-[10px] text-zinc-400">
            <span className="font-medium uppercase tracking-wider">
              Proposed Plan ({taskState.plan.totalActions} steps · preview only)
            </span>
            {taskState.validation?.status && (
              <span className="font-mono text-zinc-300">
                {taskState.validation.status}
              </span>
            )}
          </div>
          <ol className="space-y-1 max-h-40 overflow-y-auto pr-0.5">
            {taskState.plan.actions.map((step) => (
              <li
                key={step.actionId}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-1.5 text-[11px] space-y-0.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-zinc-200">
                    {step.stepNumber}. {step.actionType}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[9px] font-medium ${
                      RISK_BADGES[step.riskLevel] || RISK_BADGES.LOW
                    }`}
                  >
                    {step.riskLevel}
                    {step.requiresApproval ? ' · Approval Req' : ''}
                  </span>
                </div>
                <p className="text-[10px] text-zinc-400">{step.description}</p>
              </li>
            ))}
          </ol>
        </div>
      )}

      {taskState.error && !isSubmitting && (
        <p className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
          {taskState.error}
        </p>
      )}
    </div>
  );
}
