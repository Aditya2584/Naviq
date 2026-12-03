import { useEffect, useRef, useState } from 'react';
import Header from '../components/Header.jsx';
import Footer from '../components/Footer.jsx';
import InspectionSummary from '../components/InspectionSummary.jsx';
import InteractiveElementsPanel from '../components/InteractiveElementsPanel.jsx';
import TargetResolverPanel from '../components/TargetResolverPanel.jsx';
import ActionExecutorPanel from '../components/ActionExecutorPanel.jsx';
import BackendStatusPanel from '../components/BackendStatusPanel.jsx';
import TaskResultPanel from '../components/TaskResultPanel.jsx';
import { MESSAGE_TYPES } from '../shared/messages.js';
import {
  checkBackendHealthStatus,
  checkBackendReadinessStatus,
  connectBackendSocketClient,
  detectInteractiveElements,
  disconnectBackendSocketClient,
  endBackendTestSession,
  executeBrowserAction,
  fetchActiveTabInfo,
  getAiTaskState,
  getBackendStatus,
  inspectCurrentPage,
  resetAiTaskState,
  cancelAiTask,
  executeNextTaskAction,
  executeTaskPlan,
  pauseTaskExecution,
  resumeTaskExecution,
  resolveTargetElement,
  startBackendTestSession,
  submitAiTaskClarification,
  submitAiTaskInstruction,
} from '../services/browserMessaging.js';

function SpinnerIcon() {
  return (
    <svg
      className="w-4 h-4 animate-spin"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <circle
        className="opacity-25"
        cx="12"
        cy="12"
        r="10"
        stroke="currentColor"
        strokeWidth="3"
      />
      <path
        className="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z"
      />
    </svg>
  );
}

export default function Popup() {
  const [instruction, setInstruction] = useState('');
  const [status, setStatus] = useState('ready');
  const [feedback, setFeedback] = useState(null);
  const [inspectionData, setInspectionData] = useState(null);
  const [interactiveData, setInteractiveData] = useState(null);
  const [targetResult, setTargetResult] = useState(null);
  const [actionResult, setActionResult] = useState(null);
  const [actionHistory, setActionHistory] = useState([]);
  const [activeTabInfo, setActiveTabInfo] = useState(null);
  const [backendSnapshot, setBackendSnapshot] = useState(null);
  const [isBackendBusy, setIsBackendBusy] = useState(false);
  const [taskState, setTaskState] = useState(null);
  const isBusyRef = useRef(false);
  const latestActionRequestIdRef = useRef(null);

  const refreshActiveTabInfo = async () => {
    const res = await fetchActiveTabInfo();
    if (res.success && res.data) {
      setActiveTabInfo(res.data);
    }
  };

  useEffect(() => {
    refreshActiveTabInfo();
    getBackendStatus().then((res) => {
      if (res.success && res.data) {
        setBackendSnapshot(res.data);
      }
    });
    getAiTaskState().then((res) => {
      if (res.success && res.data) {
        setTaskState(res.data);
      }
    });

    if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
      const onStatusMessage = (msg) => {
        if (msg?.type === MESSAGE_TYPES.BACKEND_STATUS_UPDATED && msg.payload) {
          setBackendSnapshot(msg.payload);
        }
        if (msg?.type === MESSAGE_TYPES.TASK_STATE_UPDATED && msg.payload) {
          setTaskState(msg.payload);
        }
      };
      chrome.runtime.onMessage.addListener(onStatusMessage);
      return () => chrome.runtime.onMessage.removeListener(onStatusMessage);
    }
  }, []);

  const trimmedInstruction = instruction.trim();
  const isSubmittingTask = status === 'submitting' || taskState?.status === 'SUBMITTING';
  const isInspecting = status === 'inspecting';
  const isDetecting = status === 'detecting';
  const isResolving = status === 'resolving';
  const isExecuting = status === 'executing';
  const isBusy =
    isSubmittingTask || isInspecting || isDetecting || isResolving || isExecuting;
  const isStartDisabled = trimmedInstruction.length === 0 || isBusy;

  const handleInputChange = (e) => {
    setInstruction(e.target.value);
    if (status !== 'ready') {
      setStatus('ready');
      setFeedback(null);
    }
  };

  const handleStartTask = async () => {
    if (isBusyRef.current || isBusy) return;

    if (trimmedInstruction.length === 0) {
      setStatus('error');
      setFeedback({
        title: 'Task instruction required',
        detail: 'Please enter a task instruction before starting.',
      });
      return;
    }

    isBusyRef.current = true;
    setStatus('submitting');
    setFeedback(null);

    try {
      const response = await submitAiTaskInstruction(
        trimmedInstruction,
        inspectionData || null
      );

      if (response.data) {
        setTaskState(response.data);
      }

      if (response.success) {
        setStatus('success');
      } else {
        setStatus('error');
      }
    } finally {
      isBusyRef.current = false;
    }
  };

  const handleClarifyTask = async (clarificationText) => {
    if (isBusyRef.current || isBusy) return;

    isBusyRef.current = true;
    setStatus('submitting');
    setFeedback(null);

    try {
      const response = await submitAiTaskClarification(
        clarificationText,
        inspectionData || null
      );
      if (response.data) {
        setTaskState(response.data);
      }
      setStatus(response.success ? 'success' : 'error');
    } finally {
      isBusyRef.current = false;
    }
  };

  const handleResetTask = async () => {
    const res = await resetAiTaskState();
    if (res.success && res.data) {
      setTaskState(res.data);
    } else {
      setTaskState(null);
    }
    setStatus('ready');
    setFeedback(null);
  };

  const handleCancelTask = async () => {
    const res = await cancelAiTask('Cancelled by user.');
    if (res.data) {
      setTaskState(res.data);
    }
    setStatus('ready');
  };

  const handleExecuteNextAction = async () => {
    if (isBusyRef.current || isBusy) return;
    isBusyRef.current = true;
    setStatus('executing');
    setFeedback(null);
    try {
      const res = await executeTaskPlan();
      if (res.data) {
        setTaskState(res.data);
      }
      setStatus(res.success ? 'success' : 'error');
    } finally {
      isBusyRef.current = false;
    }
  };

  const handlePauseExecution = async () => {
    const res = await pauseTaskExecution('Execution paused by user.');
    if (res.data) {
      setTaskState(res.data);
    }
  };

  const handleResumeExecution = async () => {
    if (isBusyRef.current || isBusy) return;
    isBusyRef.current = true;
    setStatus('executing');
    setFeedback(null);
    try {
      const res = await resumeTaskExecution();
      if (res.data) {
        setTaskState(res.data);
      }
      setStatus(res.success ? 'success' : 'error');
    } finally {
      isBusyRef.current = false;
    }
  };

  const handleInspectPage = async () => {
    if (isBusyRef.current || isBusy) return;

    isBusyRef.current = true;
    setStatus('inspecting');
    setFeedback(null);
    setInspectionData(null);
    setInteractiveData(null);

    try {
      const response = await inspectCurrentPage();

      if (response.success && response.data) {
        setStatus('success');
        setInspectionData(response.data);
      } else {
        setStatus('error');
        setFeedback({
          title: 'Failed to inspect page',
          detail: response.error || 'Unable to inspect the current page.',
        });
      }
    } finally {
      isBusyRef.current = false;
    }
  };

  const handleDetectInteractive = async () => {
    if (isBusyRef.current || isBusy) return;

    isBusyRef.current = true;
    setStatus('detecting');
    setFeedback(null);
    setInspectionData(null);
    setInteractiveData(null);

    try {
      const response = await detectInteractiveElements();

      if (response.success && response.data) {
        setStatus('success');
        setInteractiveData(response.data);
      } else {
        setStatus('error');
        setFeedback({
          title: 'Failed to detect interactive elements',
          detail: response.error || 'Unable to scan interactive elements on this page.',
        });
      }
    } finally {
      isBusyRef.current = false;
    }
  };

  const handleResolveTarget = async (target) => {
    if (isBusyRef.current || isBusy) return;

    isBusyRef.current = true;
    setStatus('resolving');
    setFeedback(null);
    setTargetResult(null);

    try {
      const response = await resolveTargetElement(target);
      setTargetResult(response);
      setStatus(response.success ? 'success' : 'error');
    } finally {
      isBusyRef.current = false;
    }
  };

  const handleExecuteAction = async (action) => {
    if (isBusyRef.current || isBusy) return;

    const requestId =
      action?.requestId ||
      (typeof crypto !== 'undefined' && crypto.randomUUID
        ? `req-${crypto.randomUUID()}`
        : `req-${Date.now()}`);

    latestActionRequestIdRef.current = requestId;
    isBusyRef.current = true;
    setStatus('executing');
    setFeedback(null);
    setActionResult(null);

    try {
      const response = await executeBrowserAction({ ...action, requestId });

      // Prevent stale results from overwriting newer action results
      if (latestActionRequestIdRef.current !== requestId) {
        return;
      }

      setActionResult(response);
      setActionHistory((prev) => [
        {
          actionId: response.actionId || action.actionId,
          actionType: response.actionType || action.type,
          status: response.status || (response.success ? 'SUCCESS' : 'EXECUTION_FAILED'),
          verified: Boolean(response.verified ?? response.details?.verified),
          recoveryAttempted: Boolean(response.recoveryAttempted),
          durationMs: response.durationMs ?? null,
          errorCode: response.error?.code || null,
        },
        ...prev.slice(0, 9),
      ]);
      setStatus(response.success ? 'success' : 'error');
      if (
        response.success &&
        ['navigate', 'back', 'forward', 'reload'].includes(action.type)
      ) {
        refreshActiveTabInfo();
      }
    } finally {
      isBusyRef.current = false;
    }
  };

  const runBackendAction = async (fn) => {
    if (isBackendBusy) return;
    setIsBackendBusy(true);
    try {
      const res = await fn();
      if (res.success && res.data?.snapshot) {
        setBackendSnapshot(res.data.snapshot);
      }
    } finally {
      setIsBackendBusy(false);
    }
  };

  const handleCheckBackendHealth = () =>
    runBackendAction(async () => {
      await checkBackendHealthStatus();
      return checkBackendReadinessStatus();
    });

  const handleConnectSocket = () => runBackendAction(connectBackendSocketClient);
  const handleDisconnectSocket = () => runBackendAction(disconnectBackendSocketClient);
  const handleStartSession = () => runBackendAction(startBackendTestSession);
  const handleEndSession = () => runBackendAction(endBackendTestSession);

  return (
    <main className="w-[380px] p-4 bg-zinc-950 text-zinc-100 select-none">
      <Header status={status} />

      <section className="mt-4">
        <h2 className="text-[15px] font-semibold text-zinc-100 tracking-tight">
          What can I help you do?
        </h2>
        <p className="mt-1 text-xs text-zinc-400 leading-relaxed">
          Tell Naviq what you want to accomplish on the web.
        </p>
        {activeTabInfo && (
          <div className="mt-2.5 rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-2.5 py-1.5 text-[10px] space-y-0.5">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-medium text-zinc-200" title={activeTabInfo.title}>
                {activeTabInfo.title || 'Active Tab'}
              </span>
              <span className="shrink-0 text-zinc-500">
                {inspectionData ? 'DOM Inspected' : 'Not inspected'}
                {interactiveData
                  ? ` · ${interactiveData.summary?.total ?? interactiveData.interactiveElements?.length ?? 0} elements`
                  : ''}
              </span>
            </div>
            <div className="truncate text-zinc-500" title={activeTabInfo.url}>
              {activeTabInfo.url || 'Restricted or unavailable URL'}
            </div>
          </div>
        )}
      </section>

      <section className="mt-4 space-y-2.5">
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label
              htmlFor="task-input"
              className="text-xs font-medium text-zinc-300"
            >
              Task instruction
            </label>
            <span className="text-[11px] text-zinc-500 tabular-nums">
              {instruction.length} chars
            </span>
          </div>
          <textarea
            id="task-input"
            rows={3}
            value={instruction}
            onChange={handleInputChange}
            disabled={isBusy}
            placeholder="e.g. Find the cheapest flight from Bengaluru to Patna..."
            className="w-full rounded-xl border border-zinc-800 bg-zinc-900/90 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 shadow-inner focus:border-indigo-500/80 focus:bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/25 transition-colors resize-none select-text disabled:opacity-60"
          />
        </div>

        <button
          type="button"
          onClick={handleStartTask}
          disabled={isStartDisabled}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition-all focus:outline-none focus:ring-2 focus:ring-indigo-500/40 bg-indigo-600 text-white shadow-sm hover:bg-indigo-500 active:bg-indigo-700 active:scale-[0.99] cursor-pointer disabled:bg-zinc-800 disabled:text-zinc-500 disabled:shadow-none disabled:cursor-not-allowed disabled:active:scale-100"
        >
          {isSubmittingTask ? (
            <>
              <SpinnerIcon />
              Processing task...
            </>
          ) : (
            <>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="w-4 h-4"
                aria-hidden="true"
              >
                <polygon points="5 3 19 12 5 21 5 3" />
              </svg>
              Start Task
            </>
          )}
        </button>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={handleInspectPage}
            disabled={isBusy}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/80 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800/80 hover:border-zinc-700 active:scale-[0.99] focus:outline-none focus:ring-2 focus:ring-indigo-500/30 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100"
          >
            {isInspecting ? (
              <>
                <SpinnerIcon />
                Inspecting...
              </>
            ) : (
              <>
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="w-3.5 h-3.5 text-indigo-400 shrink-0"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                Inspect Page
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleDetectInteractive}
            disabled={isBusy}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900/80 px-3 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800/80 hover:border-zinc-700 active:scale-[0.99] focus:outline-none focus:ring-2 focus:ring-indigo-500/30 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100"
          >
            {isDetecting ? (
              <>
                <SpinnerIcon />
                Detecting...
              </>
            ) : (
              <>
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="w-3.5 h-3.5 text-emerald-400 shrink-0"
                  aria-hidden="true"
                >
                  <rect x="3" y="3" width="7" height="7" rx="1" />
                  <rect x="14" y="3" width="7" height="7" rx="1" />
                  <rect x="3" y="14" width="7" height="7" rx="1" />
                  <path d="M14 17h7" />
                  <path d="M17.5 13.5v7" />
                </svg>
                Interactive Elements
              </>
            )}
          </button>
        </div>

        {feedback && (
          <div
            role="status"
            className={`rounded-xl border px-3.5 py-2.5 text-xs leading-relaxed ${
              status === 'success'
                ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                : 'border-rose-500/25 bg-rose-500/10 text-rose-300'
            }`}
          >
            <p className="font-medium">{feedback.title}</p>
            {feedback.detail && (
              <p className="mt-0.5 text-[11px] opacity-85">{feedback.detail}</p>
            )}
          </div>
        )}

        <TaskResultPanel
          taskState={taskState}
          onClarify={handleClarifyTask}
          onExecuteNext={handleExecuteNextAction}
          onPause={handlePauseExecution}
          onResume={handleResumeExecution}
          onCancel={handleCancelTask}
          onReset={handleResetTask}
        />

        <InspectionSummary data={inspectionData} />
        <InteractiveElementsPanel data={interactiveData} />
        <TargetResolverPanel
          isBusy={isBusy}
          onResolve={handleResolveTarget}
          result={targetResult}
        />
        <ActionExecutorPanel
          elements={interactiveData?.interactiveElements || []}
          isBusy={isBusy}
          onScanElements={handleDetectInteractive}
          onExecute={handleExecuteAction}
          result={actionResult}
          history={actionHistory}
        />
        <BackendStatusPanel
          backendSnapshot={backendSnapshot}
          isBackendBusy={isBackendBusy}
          onCheckHealth={handleCheckBackendHealth}
          onConnectSocket={handleConnectSocket}
          onDisconnectSocket={handleDisconnectSocket}
          onStartSession={handleStartSession}
          onEndSession={handleEndSession}
        />
      </section>

      <Footer />
    </main>
  );
}
