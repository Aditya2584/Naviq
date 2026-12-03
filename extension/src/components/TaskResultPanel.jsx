import { useState } from 'react';

const TASK_STATUS_BADGES = {
  SUBMITTING: 'bg-indigo-500/10 border-indigo-500/25 text-indigo-300',
  RECEIVED: 'bg-indigo-500/10 border-indigo-500/25 text-indigo-300',
  UNDERSTANDING: 'bg-indigo-500/10 border-indigo-500/25 text-indigo-300',
  NEEDS_CLARIFICATION: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  PLANNING: 'bg-indigo-500/10 border-indigo-500/25 text-indigo-300',
  VALIDATING: 'bg-indigo-500/10 border-indigo-500/25 text-indigo-300',
  AWAITING_APPROVAL: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  READY_FOR_EXECUTION: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300',
  INCOMPLETE: 'bg-orange-500/10 border-orange-500/25 text-orange-300',
  COMPLETED: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300',
  FAILED: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  CANCELLED: 'bg-zinc-500/10 border-zinc-500/25 text-zinc-300',
};

const COMPLETENESS_BADGES = {
  VALID_COMPLETE: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300',
  VALID_WITH_LIMITATIONS: 'bg-sky-500/10 border-sky-500/25 text-sky-300',
  INCOMPLETE: 'bg-orange-500/10 border-orange-500/25 text-orange-300',
  NEEDS_CLARIFICATION: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  INVALID: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
};

function formatTargetSummary(target) {
  if (!target || typeof target !== 'object') return null;
  const parts = [
    target.accessibleName,
    target.text,
    target.placeholder,
    target.role,
    target.name,
    target.contextDescription,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : target.category || null;
}

function formatInputSummary(input) {
  if (!input || typeof input !== 'object') return null;
  const entries = Object.entries(input).filter(
    ([, val]) => val !== undefined && val !== null && val !== ''
  );
  if (entries.length === 0) return null;
  return entries.map(([k, v]) => `${k}: ${String(v)}`).join(', ');
}

const RISK_BADGES = {
  LOW: 'text-emerald-400 bg-emerald-500/10',
  MEDIUM: 'text-sky-300 bg-sky-500/10',
  HIGH: 'text-amber-300 bg-amber-500/10',
  CRITICAL: 'text-rose-300 bg-rose-500/10',
};

export default function TaskResultPanel({
  taskState,
  onClarify,
  onExecuteNext,
  onPause,
  onResume,
  onCancel,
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
          <div className="flex items-center gap-2 shrink-0">
            {onCancel &&
              [
                'NEEDS_CLARIFICATION',
                'AWAITING_APPROVAL',
                'READY_FOR_EXECUTION',
                'EXECUTING',
                'VERIFYING',
              ].includes(taskState.status) && (
                <button
                  type="button"
                  onClick={onCancel}
                  className="text-[10px] text-rose-400 hover:text-rose-300 cursor-pointer"
                >
                  {['EXECUTING', 'VERIFYING'].includes(taskState.status)
                    ? 'Cancel Execution'
                    : 'Cancel'}
                </button>
              )}
            <button
              type="button"
              onClick={onReset}
              className="text-[10px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              Clear
            </button>
          </div>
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

      {taskState.plan && Array.isArray(taskState.plan.actions) && !isSubmitting && (() => {
        const completeness =
          taskState.completeness || taskState.validation?.completeness || null;
        const limitations =
          completeness?.limitations?.length > 0
            ? completeness.limitations
            : taskState.plan.limitations || [];

        return (
          <div className="space-y-2 pt-1.5 border-t border-zinc-800/80">
            <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400">
              <span className="font-medium uppercase tracking-wider">
                Proposed Plan ({taskState.plan.totalActions} step
                {taskState.plan.totalActions === 1 ? '' : 's'} · preview only)
              </span>
              {completeness?.status ? (
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[9px] font-semibold ${
                    COMPLETENESS_BADGES[completeness.status] || COMPLETENESS_BADGES.INVALID
                  }`}
                >
                  {completeness.status}
                </span>
              ) : (
                taskState.validation?.status && (
                  <span className="font-mono text-zinc-300">
                    {taskState.validation.status}
                  </span>
                )
              )}
            </div>

            {taskState.plan.expectedFinalOutcome && (
              <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 px-2.5 py-1.5 text-[10px] text-zinc-300">
                <span className="text-zinc-500 font-medium">Expected outcome: </span>
                {taskState.plan.expectedFinalOutcome}
              </div>
            )}

            {/* Sequential Agent Execution Panel (Phase 5.2 / 5.3) */}
            {(() => {
              const actions = taskState.plan.actions || [];
              const progress = taskState.executionProgress;
              const nextIndex =
                progress?.currentActionIndex ?? taskState.currentActionIndex ?? 0;
              const completedCount =
                progress?.completedCount ??
                (taskState.executedActions || []).filter(
                  (a) => a.status === 'SUCCESS' && a.verified
                ).length;
              const totalCount = progress?.totalActions ?? actions.length;
              const currentStepDisplay = Math.min(nextIndex + 1, totalCount);
              const nextAction = actions[nextIndex] || null;
              const isPaused =
                progress?.executionStatus === 'PAUSED' &&
                taskState.status === 'READY_FOR_EXECUTION';
              const isReadyToExecute =
                taskState.status === 'READY_FOR_EXECUTION' &&
                Boolean(nextAction) &&
                !isPaused;
              const isExecutingNow = ['EXECUTING', 'VERIFYING'].includes(
                taskState.status
              );
              const lastExec = taskState.lastExecutionResult;
              const pct =
                totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

              if (
                !isReadyToExecute &&
                !isPaused &&
                !isExecutingNow &&
                !lastExec &&
                taskState.status !== 'COMPLETED'
              ) {
                return null;
              }

              return (
                <div className="rounded-lg border border-indigo-500/25 bg-indigo-500/5 px-2.5 py-2 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[10px]">
                    <span className="font-semibold text-indigo-300">
                      Execution Progress ({completedCount}/{totalCount} verified)
                    </span>
                    <span className="font-mono text-[9px] text-zinc-400">
                      {progress?.executionStatus || taskState.status}
                    </span>
                  </div>

                  <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        taskState.status === 'FAILED'
                          ? 'bg-rose-500'
                          : taskState.status === 'COMPLETED'
                            ? 'bg-emerald-500'
                            : 'bg-indigo-500'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>

                  {nextAction && (isReadyToExecute || isPaused || isExecutingNow) && (
                    <p className="text-[10px] text-zinc-300">
                      <span className="text-zinc-500">
                        Step {currentStepDisplay} of {totalCount} ({nextAction.actionType}):{' '}
                      </span>
                      {nextAction.description}
                    </p>
                  )}

                  <div className="flex items-center gap-1.5">
                    {isReadyToExecute && onExecuteNext && (
                      <button
                        type="button"
                        onClick={onExecuteNext}
                        className="flex-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-2.5 py-1.5 text-[11px] font-medium text-white cursor-pointer transition-colors"
                      >
                        Start Execution ({totalCount} step{totalCount === 1 ? '' : 's'})
                      </button>
                    )}

                    {isPaused && onResume && (
                      <button
                        type="button"
                        onClick={onResume}
                        className="flex-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1.5 text-[11px] font-medium text-white cursor-pointer transition-colors"
                      >
                        Resume (Step {currentStepDisplay} of {totalCount})
                      </button>
                    )}

                    {isExecutingNow && onPause && (
                      <button
                        type="button"
                        onClick={onPause}
                        className="flex-1 rounded-lg border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 px-2.5 py-1.5 text-[11px] font-medium text-amber-200 cursor-pointer transition-colors"
                      >
                        Pause Execution
                      </button>
                    )}
                  </div>

                  {taskState.recoveryStatus?.message && (
                    <div
                      className={`rounded border px-2 py-1 text-[10px] ${
                        taskState.recoveryStatus.state === 'SUCCEEDED'
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                          : taskState.recoveryStatus.state === 'FAILED'
                            ? 'border-rose-500/30 bg-rose-500/10 text-rose-300'
                            : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                      }`}
                    >
                      <span className="font-semibold">Recovery: </span>
                      {taskState.recoveryStatus.message}
                    </div>
                  )}

                  {lastExec && (
                    <div className="rounded border border-zinc-800 bg-zinc-950/70 px-2 py-1 text-[10px] space-y-0.5">
                      <div className="flex items-center justify-between">
                        <span className="text-zinc-400">
                          Last result ({lastExec.actionId}):
                        </span>
                        <span
                          className={`font-mono text-[9px] font-semibold ${
                            lastExec.status === 'SUCCESS' && lastExec.verified
                              ? 'text-emerald-400'
                              : 'text-rose-400'
                          }`}
                        >
                          {lastExec.status}
                          {lastExec.verified ? ' · VERIFIED' : ' · UNVERIFIED'}
                        </span>
                      </div>
                      {lastExec.error?.message && (
                        <p className="text-[9px] text-rose-300">
                          {lastExec.error.message}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {completeness?.summary && (
              <p className="text-[10px] text-zinc-400 leading-relaxed">
                {completeness.summary}
              </p>
            )}

            {limitations.length > 0 && (
              <div className="rounded-lg border border-sky-500/25 bg-sky-500/10 px-2.5 py-1.5 space-y-1">
                <p className="text-[10px] font-semibold text-sky-300">
                  Execution Limitations
                </p>
                <ul className="list-disc pl-3.5 space-y-0.5 text-[10px] text-sky-200/90">
                  {limitations.map((item, idx) => (
                    <li key={idx}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            {Array.isArray(completeness?.requirementTraceability) &&
              completeness.requirementTraceability.length > 0 && (
                <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 px-2.5 py-1.5 space-y-1">
                  <p className="text-[10px] font-medium text-zinc-400">
                    Requirement Traceability ({completeness.requirementTraceability.length})
                  </p>
                  <ul className="space-y-0.5 text-[10px]">
                    {completeness.requirementTraceability.map((req, idx) => (
                      <li key={idx} className="flex items-center justify-between gap-2">
                        <span className="truncate text-zinc-300">
                          {req.name}: {req.originalText || req.value}
                        </span>
                        <span
                          className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] ${
                            req.status === 'LOST'
                              ? 'bg-rose-500/15 text-rose-300'
                              : req.status === 'UNSUPPORTED'
                                ? 'bg-sky-500/15 text-sky-300'
                                : req.status === 'REQUIRES_PAGE_OBSERVATION'
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : 'bg-emerald-500/15 text-emerald-300'
                          }`}
                        >
                          {req.status}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

            <ol className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
              {taskState.plan.actions.map((step) => {
                const targetText = formatTargetSummary(step.target);
                const inputText = formatInputSummary(step.input);

                return (
                  <li
                    key={step.actionId}
                    className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-2 text-[10px] space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[11px] text-zinc-200">
                        {step.stepNumber}. {step.actionType}
                        <span className="ml-1.5 font-mono text-[9px] text-zinc-500">
                          [{step.actionId}]
                        </span>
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

                    <p className="text-zinc-300">{step.description}</p>

                    {targetText && (
                      <p className="text-zinc-400">
                        <span className="text-zinc-500">Target: </span>
                        {targetText}
                      </p>
                    )}

                    {inputText && (
                      <p className="text-zinc-400 font-mono text-[9px] break-all">
                        <span className="font-sans text-[10px] text-zinc-500">Input: </span>
                        {inputText}
                      </p>
                    )}

                    {Array.isArray(step.preconditions) && step.preconditions.length > 0 && (
                      <p className="text-zinc-400">
                        <span className="text-zinc-500">Preconditions: </span>
                        {step.preconditions.join('; ')}
                      </p>
                    )}

                    <p className="text-zinc-400">
                      <span className="text-zinc-500">Outcome: </span>
                      {step.expectedOutcome}
                    </p>

                    <p className="text-zinc-400">
                      <span className="text-zinc-500">Verify: </span>
                      {step.verificationRequirement}
                    </p>

                    {step.requiresApproval && step.approvalReason && (
                      <p className="text-amber-300/90">
                        <span className="font-medium">Approval: </span>
                        {step.approvalReason}
                      </p>
                    )}
                  </li>
                );
              })}
            </ol>
          </div>
        );
      })()}

      {taskState.error && !isSubmitting && (
        <p className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[11px] text-rose-300">
          {taskState.error}
        </p>
      )}
    </div>
  );
}
