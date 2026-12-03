import { useState } from 'react';

const CATEGORY_META = [
  { key: 'clickable', label: 'Clickable', badge: 'text-sky-300 bg-sky-500/10 border-sky-500/20' },
  { key: 'text-input', label: 'Text Inputs', badge: 'text-emerald-300 bg-emerald-500/10 border-emerald-500/20' },
  { key: 'select', label: 'Selects', badge: 'text-amber-300 bg-amber-500/10 border-amber-500/20' },
  { key: 'checkbox', label: 'Checkboxes', badge: 'text-violet-300 bg-violet-500/10 border-violet-500/20' },
  { key: 'radio', label: 'Radios', badge: 'text-pink-300 bg-pink-500/10 border-pink-500/20' },
  { key: 'other-control', label: 'Other Controls', badge: 'text-zinc-300 bg-zinc-700/40 border-zinc-600/40' },
];

function ElementRow({ element }) {
  const [showDetails, setShowDetails] = useState(false);

  const displayLabel =
    element.label || element.placeholder || element.name || element.tagName.toLowerCase();

  return (
    <li className="rounded-lg border border-zinc-800/80 bg-zinc-950/60 overflow-hidden">
      <button
        type="button"
        onClick={() => setShowDetails((prev) => !prev)}
        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-left hover:bg-zinc-900/80 transition-colors cursor-pointer"
      >
        <div className="min-w-0 flex items-center gap-1.5">
          <span className="shrink-0 font-mono text-[10px] text-indigo-400">
            {element.tagName}
          </span>
          <span className="truncate text-[11px] text-zinc-200" title={displayLabel}>
            {displayLabel}
          </span>
        </div>

        <div className="shrink-0 flex items-center gap-1">
          <span
            className={`rounded px-1.5 py-0.5 text-[9px] font-medium ${
              element.enabled
                ? 'bg-emerald-500/10 text-emerald-400'
                : 'bg-rose-500/10 text-rose-400'
            }`}
          >
            {element.enabled ? 'Enabled' : 'Disabled'}
          </span>
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={`w-3 h-3 text-zinc-500 transition-transform ${
              showDetails ? 'rotate-180' : ''
            }`}
            aria-hidden="true"
          >
            <polyline points="6 9 12 15 18 9" />
          </svg>
        </div>
      </button>

      {showDetails && (
        <div className="border-t border-zinc-800/70 bg-zinc-900/50 px-2.5 py-2 space-y-1 text-[10px] text-zinc-400">
          <div className="flex flex-wrap gap-1.5">
            <span>ID: <strong className="text-zinc-200">{element.elementId}</strong></span>
            <span>Visible: <strong className="text-zinc-200">{element.visible ? 'Yes' : 'No'}</strong></span>
            <span>Form: <strong className="text-zinc-200">{element.inForm ? 'Yes' : 'No'}</strong></span>
            {element.required && (
              <span className="text-rose-400 font-medium">Required</span>
            )}
            {element.checked !== null && (
              <span>Checked: <strong className="text-zinc-200">{String(element.checked)}</strong></span>
            )}
          </div>
          {element.role && (
            <div>
              Role: <span className="font-mono text-zinc-300">{element.role}</span>
            </div>
          )}
          {element.selector && (
            <div className="break-all">
              Selector ({element.selector.strategy}
              {element.selector.unique ? ', unique' : ''}):{' '}
              <code className="font-mono text-indigo-300">{element.selector.value}</code>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

function CategorySection({ meta, items }) {
  const [expanded, setExpanded] = useState(false);

  if (!items || items.length === 0) return null;

  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/50 overflow-hidden">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between px-2.5 py-2 text-left hover:bg-zinc-800/50 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-2">
          <span
            className={`rounded-md border px-1.5 py-0.5 text-[10px] font-medium ${meta.badge}`}
          >
            {meta.label}
          </span>
          <span className="text-[11px] text-zinc-400 tabular-nums">
            {items.length}
          </span>
        </div>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`w-3.5 h-3.5 text-zinc-400 transition-transform ${
            expanded ? 'rotate-180' : ''
          }`}
          aria-hidden="true"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {expanded && (
        <ul className="p-2 pt-0 space-y-1.5 max-h-44 overflow-y-auto">
          {items.slice(0, 25).map((el) => (
            <ElementRow key={el.elementId} element={el} />
          ))}
          {items.length > 25 && (
            <li className="text-[10px] text-zinc-500 italic pl-1">
              + {items.length - 25} more in this category
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

export default function InteractiveElementsPanel({ data }) {
  if (!data) return null;

  const { interactiveElements = [], summary = {} } = data;
  const grouped = interactiveElements.reduce((acc, el) => {
    if (!acc[el.category]) acc[el.category] = [];
    acc[el.category].push(el);
    return acc;
  }, {});

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 space-y-2.5">
      <div className="flex items-center justify-between">
        <div>
          <p className="text-xs font-semibold text-zinc-100">
            Interactive Elements
          </p>
          <p className="text-[11px] text-zinc-400">
            {summary.total ?? interactiveElements.length} detected on active page
          </p>
        </div>
        <span className="rounded-full bg-indigo-500/10 border border-indigo-500/20 px-2 py-0.5 text-[10px] font-medium text-indigo-300">
          Detection only
        </span>
      </div>

      <div className="grid grid-cols-3 gap-1.5 text-center">
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-2 py-1.5">
          <div className="text-xs font-semibold text-zinc-100 tabular-nums">
            {summary.clickable ?? 0}
          </div>
          <div className="text-[9px] text-zinc-400 uppercase">Clickable</div>
        </div>
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-2 py-1.5">
          <div className="text-xs font-semibold text-zinc-100 tabular-nums">
            {summary.textInputs ?? 0}
          </div>
          <div className="text-[9px] text-zinc-400 uppercase">Inputs</div>
        </div>
        <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 px-2 py-1.5">
          <div className="text-xs font-semibold text-zinc-100 tabular-nums">
            {(summary.selects ?? 0) +
              (summary.checkboxes ?? 0) +
              (summary.radioButtons ?? 0) +
              (summary.otherControls ?? 0)}
          </div>
          <div className="text-[9px] text-zinc-400 uppercase">Controls</div>
        </div>
      </div>

      <div className="space-y-1.5 max-h-60 overflow-y-auto pr-0.5">
        {CATEGORY_META.map((meta) => (
          <CategorySection
            key={meta.key}
            meta={meta}
            items={grouped[meta.key]}
          />
        ))}
      </div>
    </div>
  );
}
