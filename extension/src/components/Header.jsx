const STATUS_STYLES = {
  ready: {
    label: 'Ready',
    pill: 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400',
    dot: 'bg-emerald-400',
  },
  opening: {
    label: 'Opening browser',
    pill: 'bg-indigo-500/10 border-indigo-500/25 text-indigo-300',
    dot: 'bg-indigo-400 animate-pulse',
  },
  submitting: {
    label: 'Processing task',
    pill: 'bg-indigo-500/10 border-indigo-500/25 text-indigo-300',
    dot: 'bg-indigo-400 animate-pulse',
  },
  inspecting: {
    label: 'Inspecting page',
    pill: 'bg-indigo-500/10 border-indigo-500/25 text-indigo-300',
    dot: 'bg-indigo-400 animate-pulse',
  },
  detecting: {
    label: 'Detecting elements',
    pill: 'bg-indigo-500/10 border-indigo-500/25 text-indigo-300',
    dot: 'bg-indigo-400 animate-pulse',
  },
  resolving: {
    label: 'Resolving target',
    pill: 'bg-indigo-500/10 border-indigo-500/25 text-indigo-300',
    dot: 'bg-indigo-400 animate-pulse',
  },
  executing: {
    label: 'Executing action',
    pill: 'bg-indigo-500/10 border-indigo-500/25 text-indigo-300',
    dot: 'bg-indigo-400 animate-pulse',
  },
  success: {
    label: 'Ready',
    pill: 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400',
    dot: 'bg-emerald-400',
  },
  error: {
    label: 'Attention',
    pill: 'bg-rose-500/10 border-rose-500/25 text-rose-400',
    dot: 'bg-rose-400',
  },
};

export default function Header({ status = 'ready' }) {
  const currentStatus = STATUS_STYLES[status] || STATUS_STYLES.ready;

  return (
    <header className="flex items-center justify-between pb-3.5 border-b border-zinc-800">
      <div className="flex items-center gap-2.5">
        <div
          className="flex items-center justify-center w-8 h-8 rounded-lg bg-zinc-900 border border-zinc-700/80 text-indigo-400 shadow-sm"
          aria-hidden="true"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="w-4 h-4"
          >
            <polygon points="3 11 22 2 13 21 11 13 3 11" />
          </svg>
        </div>

        <div className="flex items-center gap-2">
          <h1 className="text-base font-semibold tracking-tight text-zinc-100">
            Naviq
          </h1>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium ${currentStatus.pill}`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${currentStatus.dot}`}
              aria-hidden="true"
            />
            {currentStatus.label}
          </span>
        </div>
      </div>

      <button
        type="button"
        aria-label="Settings"
        title="Settings (coming soon)"
        className="flex items-center justify-center w-8 h-8 rounded-lg text-zinc-400 hover:text-zinc-200 hover:bg-zinc-800/80 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 transition-colors cursor-pointer"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="w-4 h-4"
        >
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.4 1.09H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      </button>
    </header>
  );
}
