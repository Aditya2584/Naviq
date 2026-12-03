import { useEffect, useState } from 'react';

const RESULT_BADGES = {
  SUCCESS: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300',
  APPROVAL_REQUIRED: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  BLOCKED: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  FAILED: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  STALE_ELEMENT: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  TARGET_NOT_FOUND: 'bg-zinc-800 border-zinc-700 text-zinc-300',
  AMBIGUOUS_TARGET: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  INVALID_ACTION: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
};

export default function ActionExecutorPanel({
  elements = [],
  isBusy,
  onScanElements,
  onExecute,
  result,
}) {
  const [open, setOpen] = useState(false);
  const [selectedElementId, setSelectedElementId] = useState('');
  const [actionType, setActionType] = useState('click');
  const [textValue, setTextValue] = useState('');

  useEffect(() => {
    if (elements.length > 0 && !elements.some((el) => el.elementId === selectedElementId)) {
      setSelectedElementId(elements[0].elementId);
    }
  }, [elements, selectedElementId]);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (isBusy || !selectedElementId) return;

    onExecute({
      actionId: `action-${Date.now()}`,
      type: actionType,
      target: { elementId: selectedElementId },
      parameters: actionType === 'type' ? { text: textValue } : {},
    });
  };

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
        <div className="border-t border-zinc-800 p-3 space-y-2.5">
          {elements.length === 0 ? (
            <div className="space-y-2 text-[11px] text-zinc-400">
              <p>Scan interactive elements on the current page to select a target.</p>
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
            <form onSubmit={handleSubmit} className="space-y-2">
              <div>
                <label className="block text-[10px] text-zinc-400 mb-1">
                  Target element ({elements.length} detected)
                </label>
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
              </div>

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

          {result && (
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 p-2.5 space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                    RESULT_BADGES[result.status] || RESULT_BADGES.FAILED
                  }`}
                >
                  {result.status}
                </span>
                {result.actionId && (
                  <span className="font-mono text-[10px] text-zinc-500">
                    {result.actionId}
                  </span>
                )}
              </div>

              {result.data && (
                <div className="text-zinc-300 space-y-0.5">
                  <div>
                    Action: <strong className="text-zinc-100">{result.data.actionType}</strong> on{' '}
                    <span className="font-mono text-indigo-300">{result.data.targetElementId}</span>
                  </div>
                  <div className="text-[10px] text-zinc-400">
                    Verified: {result.data.verified ? 'Yes' : 'No'}
                    {result.data.observation ? ` — ${result.data.observation}` : ''}
                  </div>
                </div>
              )}

              {result.error && (
                <p className="text-[11px] text-rose-300">{result.error}</p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
