import { useState } from 'react';

function StatusDot({ state }) {
  const color =
    state === 'connected' || state === 'ready'
      ? 'bg-emerald-400'
      : state === 'connecting'
        ? 'bg-amber-400 animate-pulse'
        : state === 'unavailable' || state === 'disconnected'
          ? 'bg-rose-400'
          : 'bg-zinc-500';

  return <span className={`inline-block w-1.5 h-1.5 rounded-full ${color}`} aria-hidden="true" />;
}

function formatLabel(value) {
  if (!value) return 'Unknown';
  return value.charAt(0).toUpperCase() + value.slice(1);
}

export default function BackendStatusPanel({
  backendSnapshot,
  isBackendBusy,
  onCheckHealth,
  onConnectSocket,
  onDisconnectSocket,
  onStartSession,
  onEndSession,
}) {
  const [open, setOpen] = useState(false);

  const snapshot = backendSnapshot || {
    backendStatus: 'disconnected',
    databaseStatus: 'unknown',
    socketStatus: 'disconnected',
    session: { sessionId: null, active: false },
    lastError: null,
  };

  const isSocketConnected = snapshot.socketStatus === 'connected';
  const isSessionActive = Boolean(snapshot.session?.active && snapshot.session?.sessionId);

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="w-full flex items-center justify-between px-3 py-2 text-xs font-medium text-zinc-300 hover:bg-zinc-800/50 transition-colors cursor-pointer"
      >
        <span className="flex items-center gap-2">
          <StatusDot state={snapshot.backendStatus} />
          <span>Backend Connection</span>
          <span className="text-[10px] text-zinc-500 font-normal">
            {formatLabel(snapshot.backendStatus)} · Socket {formatLabel(snapshot.socketStatus)}
          </span>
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
          <div className="grid grid-cols-3 gap-1.5 text-[10px]">
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-2 py-1.5">
              <div className="text-zinc-500">Backend</div>
              <div className="mt-0.5 flex items-center gap-1.5 font-medium text-zinc-200">
                <StatusDot state={snapshot.backendStatus} />
                {formatLabel(snapshot.backendStatus)}
              </div>
            </div>
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-2 py-1.5">
              <div className="text-zinc-500">Database</div>
              <div className="mt-0.5 flex items-center gap-1.5 font-medium text-zinc-200">
                <StatusDot state={snapshot.databaseStatus} />
                {formatLabel(snapshot.databaseStatus)}
              </div>
            </div>
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-2 py-1.5">
              <div className="text-zinc-500">Socket</div>
              <div className="mt-0.5 flex items-center gap-1.5 font-medium text-zinc-200">
                <StatusDot state={snapshot.socketStatus} />
                {formatLabel(snapshot.socketStatus)}
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 px-2.5 py-1.5 text-[10px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-zinc-400">Dev Session (unauthenticated)</span>
              <span
                className={`font-medium ${
                  isSessionActive ? 'text-emerald-400' : 'text-zinc-500'
                }`}
              >
                {isSessionActive ? 'Active' : 'Inactive'}
              </span>
            </div>
            {snapshot.session?.sessionId && (
              <div className="mt-0.5 font-mono text-[10px] text-indigo-300 truncate" title={snapshot.session.sessionId}>
                {snapshot.session.sessionId}
              </div>
            )}
          </div>

          {snapshot.lastError && (
            <p className="rounded-lg border border-rose-500/25 bg-rose-500/10 px-2.5 py-1.5 text-[10px] text-rose-300 break-words">
              {snapshot.lastError}
            </p>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              disabled={isBackendBusy}
              onClick={onCheckHealth}
              className="rounded-lg border border-zinc-800 bg-zinc-950/70 hover:bg-zinc-800 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 transition-colors cursor-pointer disabled:opacity-50"
            >
              Check Backend Health
            </button>

            <button
              type="button"
              disabled={isBackendBusy}
              onClick={isSocketConnected ? onDisconnectSocket : onConnectSocket}
              className="rounded-lg border border-zinc-800 bg-zinc-950/70 hover:bg-zinc-800 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 transition-colors cursor-pointer disabled:opacity-50"
            >
              {isSocketConnected ? 'Disconnect Socket' : 'Connect / Reconnect'}
            </button>

            <button
              type="button"
              disabled={isBackendBusy || isSessionActive}
              onClick={onStartSession}
              className="rounded-lg bg-indigo-600/90 hover:bg-indigo-500 px-2.5 py-1.5 text-[11px] font-medium text-white transition-colors cursor-pointer disabled:bg-zinc-800 disabled:text-zinc-500 disabled:cursor-not-allowed"
            >
              Start Test Session
            </button>

            <button
              type="button"
              disabled={isBackendBusy || !isSessionActive}
              onClick={onEndSession}
              className="rounded-lg border border-zinc-800 bg-zinc-950/70 hover:bg-zinc-800 px-2.5 py-1.5 text-[11px] font-medium text-zinc-200 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              End Test Session
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
