import { useRef, useState } from 'react';
import Header from '../components/Header.jsx';
import Footer from '../components/Footer.jsx';
import {
  DEFAULT_TARGET_URL,
  MESSAGE_TYPES,
  createErrorResponse,
} from '../shared/messages.js';

/**
 * Sends a structured message to the Naviq background service worker.
 * Always resolves with the standard { success, data, error } envelope.
 *
 * @param {string} type
 * @param {object} payload
 * @returns {Promise<{ success: boolean, data: object | null, error: string | null }>}
 */
function sendMessageToBackground(type, payload) {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
      resolve(
        createErrorResponse('Chrome extension runtime is unavailable in this context.')
      );
      return;
    }

    try {
      chrome.runtime.sendMessage({ type, payload }, (response) => {
        if (chrome.runtime.lastError) {
          resolve(
            createErrorResponse(
              chrome.runtime.lastError.message || 'Background communication error.'
            )
          );
          return;
        }

        if (
          !response ||
          typeof response !== 'object' ||
          typeof response.success !== 'boolean'
        ) {
          resolve(
            createErrorResponse(
              'No valid response received from background service worker.'
            )
          );
          return;
        }

        resolve(response);
      });
    } catch (error) {
      resolve(
        createErrorResponse(
          error?.message || 'Failed to send message to background service worker.'
        )
      );
    }
  });
}

export default function Popup() {
  const [instruction, setInstruction] = useState('');
  const [status, setStatus] = useState('ready');
  const [feedback, setFeedback] = useState(null);
  const isSubmittingRef = useRef(false);

  const trimmedInstruction = instruction.trim();
  const isOpening = status === 'opening';
  const isButtonDisabled = trimmedInstruction.length === 0 || isOpening;

  const handleInputChange = (e) => {
    setInstruction(e.target.value);
    if (status !== 'ready') {
      setStatus('ready');
      setFeedback(null);
    }
  };

  const handleStartTask = async () => {
    if (isSubmittingRef.current || isOpening) return;

    if (trimmedInstruction.length === 0) {
      setStatus('error');
      setFeedback({
        title: 'Failed to open browser',
        detail: 'Please enter a task instruction before starting.',
      });
      return;
    }

    isSubmittingRef.current = true;
    setStatus('opening');
    setFeedback(null);

    try {
      const response = await sendMessageToBackground(
        MESSAGE_TYPES.OPEN_BROWSER_TAB,
        {
          url: DEFAULT_TARGET_URL,
          task: trimmedInstruction,
        }
      );

      if (response.success) {
        setStatus('success');
        setFeedback({
          title: 'Browser opened successfully',
          detail: `Opened ${response.data?.url || DEFAULT_TARGET_URL} (Tab #${response.data?.tabId}). Task execution will be available in later phases.`,
        });
      } else {
        setStatus('error');
        setFeedback({
          title: 'Failed to open browser',
          detail: response.error || 'An unexpected error occurred.',
        });
      }
    } finally {
      isSubmittingRef.current = false;
    }
  };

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
      </section>

      <section className="mt-4 space-y-3">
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
            rows={4}
            value={instruction}
            onChange={handleInputChange}
            disabled={isOpening}
            placeholder="e.g. Find the cheapest flight from Bengaluru to Patna..."
            className="w-full rounded-xl border border-zinc-800 bg-zinc-900/90 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-500 shadow-inner focus:border-indigo-500/80 focus:bg-zinc-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/25 transition-colors resize-none select-text disabled:opacity-60"
          />
        </div>

        <button
          type="button"
          onClick={handleStartTask}
          disabled={isButtonDisabled}
          className="w-full inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition-all focus:outline-none focus:ring-2 focus:ring-indigo-500/40 bg-indigo-600 text-white shadow-sm hover:bg-indigo-500 active:bg-indigo-700 active:scale-[0.99] cursor-pointer disabled:bg-zinc-800 disabled:text-zinc-500 disabled:shadow-none disabled:cursor-not-allowed disabled:active:scale-100"
        >
          {isOpening ? (
            <>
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
              Opening browser...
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
      </section>

      <Footer />
    </main>
  );
}
