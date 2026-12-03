import { useEffect, useState } from 'react';

const RESULT_BADGES = {
  SUCCESS: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300',
  APPROVAL_REQUIRED: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  ACTION_BLOCKED: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  BLOCKED: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  EXECUTION_FAILED: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  VERIFICATION_FAILED: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  FAILED: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  STALE_ELEMENT: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  ELEMENT_NOT_VISIBLE: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  ELEMENT_DISABLED: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  ELEMENT_OBSTRUCTED: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  TARGET_NOT_FOUND: 'bg-zinc-800 border-zinc-700 text-zinc-300',
  AMBIGUOUS_TARGET: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  INVALID_ACTION: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  INVALID_PARAMETERS: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  INVALID_TARGET: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  INVALID_URL: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  NAVIGATION_TIMEOUT: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  TAB_NOT_FOUND: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  CONTENT_SCRIPT_UNAVAILABLE: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  MESSAGE_TIMEOUT: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  MESSAGE_DELIVERY_FAILED: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  SCROLL_NOT_POSSIBLE: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  UNKNOWN_ERROR: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
};

export default function ActionExecutorPanel({
  elements = [],
  isBusy,
  onScanElements,
  onExecute,
  result,
  history = [],
}) {
  const [open, setOpen] = useState(false);
  const [selectedElementId, setSelectedElementId] = useState('');
  const [actionType, setActionType] = useState('click');
  const [textValue, setTextValue] = useState('');
  const [navUrl, setNavUrl] = useState('https://www.wikipedia.org/');

  useEffect(() => {
    if (elements.length > 0 && !elements.some((el) => el.elementId === selectedElementId)) {
      setSelectedElementId(elements[0].elementId);
    }
  }, [elements, selectedElementId]);

  const dispatchAction = (type, target = null, parameters = {}) => {
    if (isBusy) return;
    onExecute({
      actionId: `action-${Date.now()}`,
      type,
      target,
      parameters,
    });
  };

  const handleElementActionSubmit = (e) => {
    e.preventDefault();
    if (isBusy || !selectedElementId) return;

    const parameters =
      actionType === 'type'
        ? { text: textValue }
        : actionType === 'scrollIntoView'
          ? { block: 'center' }
          : {};

    dispatchAction(actionType, { elementId: selectedElementId }, parameters);
  };

  const handleNavigateSubmit = (e) => {
    e.preventDefault();
    dispatchAction('navigate', null, { url: navUrl });
  };

  const details = result?.details || result?.data;

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800/50 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
          Action Executor (Test)
        </span>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`w-3.5 h-3.5 text-zinc-400 transition-transform ${open ? 'rotate-180' : ''}`}
          aria-hidden="true"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {open && (
        <div className="border-t border-zinc-800 p-3 space-y-3">
          {/* Page Scrolling Controls */}
          <div className="space-y-1.5">
            <span className="block text-[10px] font-medium text-zinc-400 uppercase tracking-wider">
              Page Scrolling
            </span>
            <div className="grid grid-cols-4 gap-1.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => dispatchAction('scroll', null, { direction: 'up', amount: 500 })}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 hover:bg-zinc-800 px-2 py-1 text-[10px] text-zinc-200 cursor-pointer disabled:opacity-50"
              >
                Up
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => dispatchAction('scroll', null, { direction: 'down', amount: 500 })}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 hover:bg-zinc-800 px-2 py-1 text-[10px] text-zinc-200 cursor-pointer disabled:opacity-50"
              >
                Down
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => dispatchAction('scroll', null, { direction: 'top' })}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 hover:bg-zinc-800 px-2 py-1 text-[10px] text-zinc-200 cursor-pointer disabled:opacity-50"
              >
                Top
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => dispatchAction('scroll', null, { direction: 'bottom' })}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 hover:bg-zinc-800 px-2 py-1 text-[10px] text-zinc-200 cursor-pointer disabled:opacity-50"
              >
                Bottom
              </button>
            </div>
          </div>

          {/* Browser Navigation Controls */}
          <div className="space-y-1.5 pt-2 border-t border-zinc-800/70">
            <span className="block text-[10px] font-medium text-zinc-400 uppercase tracking-wider">
              Navigation
            </span>
            <form onSubmit={handleNavigateSubmit} className="flex gap-1.5">
              <input
                type="text"
                value={navUrl}
                onChange={(e) => setNavUrl(e.target.value)}
                placeholder="https://example.com"
                disabled={isBusy}
                className="flex-1 min-w-0 rounded-lg border border-zinc-800 bg-zinc-950/70 px-2 py-1 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500/80 focus:outline-none select-text"
              />
              <button
                type="submit"
                disabled={isBusy}
                className="rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 px-2.5 py-1 text-[10px] font-medium text-zinc-100 cursor-pointer disabled:opacity-50"
              >
                Go
              </button>
            </form>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => dispatchAction('back', null, {})}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 hover:bg-zinc-800 px-2 py-1 text-[10px] text-zinc-200 cursor-pointer disabled:opacity-50"
              >
                Back
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => dispatchAction('forward', null, {})}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 hover:bg-zinc-800 px-2 py-1 text-[10px] text-zinc-200 cursor-pointer disabled:opacity-50"
              >
                Forward
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => dispatchAction('reload', null, {})}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 hover:bg-zinc-800 px-2 py-1 text-[10px] text-zinc-200 cursor-pointer disabled:opacity-50"
              >
                Reload
              </button>
            </div>
          </div>

          {/* Element-Targeted Actions */}
          <div className="space-y-1.5 pt-2 border-t border-zinc-800/70">
            <span className="block text-[10px] font-medium text-zinc-400 uppercase tracking-wider">
              Element Action
            </span>
            {elements.length === 0 ? (
              <div className="space-y-2 text-[11px] text-zinc-400">
                <p>Scan interactive elements to target a specific element.</p>
                <button
                  type="button"
                  onClick={onScanElements}
                  disabled={isBusy}
                  className="w-full rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 px-3 py-1.5 text-[11px] font-medium text-zinc-100 transition-colors cursor-pointer disabled:opacity-50"
                >
                  Scan Interactive Elements
                </button>
              </div>
            ) : (
              <form onSubmit={handleElementActionSubmit} className="space-y-2">
                <select
                  value={selectedElementId}
                  onChange={(e) => setSelectedElementId(e.target.value)}
                  disabled={isBusy}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950/70 px-2 py-1.5 text-[11px] text-zinc-100 focus:border-indigo-500/80 focus:outline-none"
                >
                  {elements.map((el) => {
                    const label =
                      el.label || el.placeholder || el.name || el.tagName.toLowerCase();
                    return (
                      <option key={el.elementId} value={el.elementId}>
                        {el.elementId} · [{el.category}] {label}
                      </option>
                    );
                  })}
                </select>

                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={actionType}
                    onChange={(e) => setActionType(e.target.value)}
                    disabled={isBusy}
                    className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-2 py-1.5 text-[11px] text-zinc-100 focus:border-indigo-500/80 focus:outline-none"
                  >
                    <option value="click">click</option>
                    <option value="type">type</option>
                    <option value="clear">clear</option>
                    <option value="focus">focus</option>
                    <option value="scrollIntoView">scrollIntoView</option>
                  </select>

                  <button
                    type="submit"
                    disabled={isBusy || !selectedElementId}
                    className="rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-[11px] font-medium text-white transition-colors cursor-pointer disabled:bg-zinc-800 disabled:text-zinc-500 disabled:cursor-not-allowed"
                  >
                    Execute Action
                  </button>
                </div>

                {actionType === 'type' && (
                  <input
                    type="text"
                    value={textValue}
                    onChange={(e) => setTextValue(e.target.value)}
                    placeholder="Enter text to type..."
                    disabled={isBusy}
                    className="w-full rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-1.5 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500/80 focus:outline-none select-text"
                  />
                )}
              </form>
            )}
          </div>

          {result && (
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 p-2.5 space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span
                    className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                      RESULT_BADGES[result.status] || RESULT_BADGES.FAILED
                    }`}
                  >
                    {result.status}
                  </span>
                  {(result.actionType || details?.actionType) && (
                    <span className="font-mono text-[10px] text-zinc-400">
                      {result.actionType || details?.actionType}
                    </span>
                  )}
                </div>
                {result.actionId && (
                  <span className="font-mono text-[10px] text-zinc-500">
                    {result.actionId}
                  </span>
                )}
              </div>

              {details && (
                <div className="text-zinc-300 space-y-0.5 text-[10px]">
                  <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-zinc-400">
                    <span>
                      Verified:{' '}
                      <strong className="text-zinc-200">
                        {result.verified ?? details.verified ? 'Yes' : 'No'}
                      </strong>
                    </span>
                    <span>
                      Recovery:{' '}
                      <strong className="text-zinc-200">
                        {result.recoveryAttempted
                          ? result.recoverySucceeded
                            ? 'Yes (succeeded)'
                            : 'Yes (failed)'
                          : 'No'}
                      </strong>
                    </span>
                    {typeof result.durationMs === 'number' && (
                      <span>
                        Duration:{' '}
                        <strong className="text-zinc-200 tabular-nums">
                          {result.durationMs}ms
                        </strong>
                      </span>
                    )}
                  </div>
                  {details.targetElementId && (
                    <div>
                      Target:{' '}
                      <span className="font-mono text-indigo-300">
                        {details.targetElementId}
                      </span>
                    </div>
                  )}
                  {details.previousPosition && details.currentPosition && (
                    <div>
                      Scroll: ({details.previousPosition.x}, {details.previousPosition.y}) → (
                      {details.currentPosition.x}, {details.currentPosition.y})
                    </div>
                  )}
                  {(details.previousUrl || details.currentUrl) && (
                    <div className="space-y-0.5 break-all">
                      {details.previousUrl && (
                        <div className="text-zinc-400">From: {details.previousUrl}</div>
                      )}
                      {details.currentUrl && (
                        <div className="text-emerald-300">To: {details.currentUrl}</div>
                      )}
                      {typeof details.contentScriptReady === 'boolean' && (
                        <div className="text-zinc-400">
                          Content script ready:{' '}
                          {details.contentScriptReady ? 'Yes' : 'No'}
                          {details.navigationMode ? ` (${details.navigationMode})` : ''}
                        </div>
                      )}
                    </div>
                  )}
                  {details.observation && (
                    <div className="text-zinc-400">{details.observation}</div>
                  )}
                </div>
              )}

              {result.error && (
                <div className="text-[11px] text-rose-300 space-y-0.5">
                  {typeof result.error === 'object' && result.error.code && (
                    <div className="font-mono text-[10px] text-rose-400">
                      Error code: {result.error.code}
                      {result.error.retryable ? ' (retryable)' : ''}
                    </div>
                  )}
                  <p>
                    {typeof result.error === 'string'
                      ? result.error
                      : result.error.message || 'Action failed.'}
                  </p>
                </div>
              )}
            </div>
          )}

          {history.length > 0 && (
            <div className="pt-2 border-t border-zinc-800/70 space-y-1.5">
              <span className="block text-[10px] font-medium text-zinc-400 uppercase tracking-wider">
                Session Action History ({history.length})
              </span>
              <ul className="space-y-1 max-h-28 overflow-y-auto pr-0.5">
                {history.map((item) => (
                  <li
                    key={item.actionId}
                    className="flex items-center justify-between gap-2 rounded bg-zinc-950/70 border border-zinc-800/80 px-2 py-1 text-[10px]"
                  >
                    <span className="truncate text-zinc-300 font-mono">
                      {item.actionType} · {item.actionId}
                    </span>
                    <span className="shrink-0 flex items-center gap-1.5">
                      {typeof item.durationMs === 'number' && (
                        <span className="text-zinc-500 tabular-nums">
                          {item.durationMs}ms
                        </span>
                      )}
                      <span
                        className={`rounded border px-1 py-0.5 text-[9px] font-medium ${
                          RESULT_BADGES[item.status] || RESULT_BADGES.EXECUTION_FAILED
                        }`}
                      >
                        {item.status}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
