import { useState } from 'react';

const STATUS_BADGES = {
  FOUND: 'bg-emerald-500/10 border-emerald-500/25 text-emerald-300',
  AMBIGUOUS: 'bg-amber-500/10 border-amber-500/25 text-amber-300',
  NOT_FOUND: 'bg-zinc-800 border-zinc-700 text-zinc-300',
  STALE_ELEMENT: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
  INVALID_TARGET: 'bg-rose-500/10 border-rose-500/25 text-rose-300',
};

export default function TargetResolverPanel({ isBusy, onResolve, result }) {
  const [open, setOpen] = useState(false);
  const [accessibleName, setAccessibleName] = useState('');
  const [placeholder, setPlaceholder] = useState('');
  const [role, setRole] = useState('');
  const [category, setCategory] = useState('');

  const handleSubmit = (e) => {
    e.preventDefault();
    if (isBusy) return;

    const target = {};
    if (accessibleName.trim()) target.accessibleName = accessibleName.trim();
    if (placeholder.trim()) target.placeholder = placeholder.trim();
    if (role.trim()) target.role = role.trim();
    if (category.trim()) target.category = category.trim();

    onResolve(target);
  };

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800/50 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" aria-hidden="true" />
          Target Resolver (Test)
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
          <form onSubmit={handleSubmit} className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={accessibleName}
                onChange={(e) => setAccessibleName(e.target.value)}
                placeholder="Label / Name (e.g. Search)"
                disabled={isBusy}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-1.5 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500/80 focus:outline-none select-text"
              />
              <input
                type="text"
                value={placeholder}
                onChange={(e) => setPlaceholder(e.target.value)}
                placeholder="Placeholder"
                disabled={isBusy}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-1.5 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500/80 focus:outline-none select-text"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={role}
                onChange={(e) => setRole(e.target.value)}
                placeholder="Role (e.g. button, textbox)"
                disabled={isBusy}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-2.5 py-1.5 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:border-indigo-500/80 focus:outline-none select-text"
              />
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                disabled={isBusy}
                className="rounded-lg border border-zinc-800 bg-zinc-950/70 px-2 py-1.5 text-[11px] text-zinc-200 focus:border-indigo-500/80 focus:outline-none"
              >
                <option value="">Any category</option>
                <option value="clickable">clickable</option>
                <option value="text-input">text-input</option>
                <option value="select">select</option>
                <option value="checkbox">checkbox</option>
                <option value="radio">radio</option>
                <option value="other-control">other-control</option>
              </select>
            </div>

            <button
              type="submit"
              disabled={isBusy}
              className="w-full rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 px-3 py-1.5 text-[11px] font-medium text-zinc-100 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Resolve Target
            </button>
          </form>

          {result && (
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/80 p-2.5 space-y-2 text-[11px]">
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${
                    STATUS_BADGES[result.status] || STATUS_BADGES.NOT_FOUND
                  }`}
                >
                  {result.status || (result.success ? 'FOUND' : 'ERROR')}
                </span>
                {result.data?.confidence !== undefined && (
                  <span className="text-zinc-300 font-medium tabular-nums">
                    {result.data.confidence}% confidence
                  </span>
                )}
              </div>

              {result.data && (
                <div className="space-y-1 text-zinc-300">
                  <div>
                    <span className="text-zinc-500">Element:</span>{' '}
                    <span className="font-mono text-indigo-300">{result.data.tagName}</span>{' '}
                    ({result.data.category}) — {result.data.accessibleName || result.data.text || result.data.placeholder || 'Unlabelled'}
                  </div>
                  {result.data.matchingReasons?.length > 0 && (
                    <div className="text-[10px] text-emerald-300/90">
                      Reasons: {result.data.matchingReasons.join(', ')}
                    </div>
                  )}
                  {result.data.selector && (
                    <div className="text-[10px] text-zinc-400 break-all">
                      Selector ({result.data.selector.strategy}):{' '}
                      <code className="text-indigo-300">{result.data.selector.value}</code>
                    </div>
                  )}
                </div>
              )}

              {result.error && (
                <p className="text-[11px] text-rose-300">{result.error}</p>
              )}

              {Array.isArray(result.candidates) && result.candidates.length > 0 && (
                <div className="pt-1 border-t border-zinc-800/80 space-y-1">
                  <p className="text-[10px] font-medium text-zinc-400">
                    {result.status === 'AMBIGUOUS'
                      ? 'Ambiguous candidates:'
                      : 'Alternative candidates:'}
                  </p>
                  <ul className="space-y-1 max-h-24 overflow-y-auto">
                    {result.candidates.map((cand) => (
                      <li
                        key={cand.elementId}
                        className="rounded bg-zinc-900 px-2 py-1 text-[10px] text-zinc-300 flex items-center justify-between gap-2"
                      >
                        <span className="truncate">
                          [{cand.category}] {cand.accessibleName || cand.text || cand.placeholder || cand.tagName}
                        </span>
                        <span className="shrink-0 text-zinc-400 tabular-nums">
                          {cand.confidence}%
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
