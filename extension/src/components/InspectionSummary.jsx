import { useState } from 'react';

function StatTile({ label, count }) {
  return (
    <div className="rounded-lg border border-zinc-800 bg-zinc-900/70 px-2.5 py-2 text-center">
      <div className="text-sm font-semibold text-zinc-100 tabular-nums">{count}</div>
      <div className="text-[10px] text-zinc-400 uppercase tracking-wider">{label}</div>
    </div>
  );
}

function StructuredSection({ title, items, renderItem }) {
  if (!items || items.length === 0) return null;

  return (
    <div className="space-y-1.5">
      <h4 className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider">
        {title} ({items.length})
      </h4>
      <ul className="space-y-1 max-h-28 overflow-y-auto pr-1">
        {items.slice(0, 12).map((item, idx) => (
          <li
            key={idx}
            className="rounded-md bg-zinc-900/90 border border-zinc-800/80 px-2 py-1 text-[11px] text-zinc-300 break-words"
          >
            {renderItem(item)}
          </li>
        ))}
        {items.length > 12 && (
          <li className="text-[10px] text-zinc-500 italic pl-1">
            + {items.length - 12} more items extracted
          </li>
        )}
      </ul>
    </div>
  );
}

export default function InspectionSummary({ data }) {
  const [expanded, setExpanded] = useState(false);

  if (!data) return null;

  const { page = {}, headings = [], links = [], buttons = [], inputs = [], forms = [], text = [] } = data;

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-zinc-100 truncate" title={page.title}>
            {page.title || 'Untitled Page'}
          </p>
          <p className="text-[11px] text-indigo-400 truncate" title={page.hostname}>
            {page.hostname || 'Unknown host'}
          </p>
        </div>
        <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-[10px] font-medium text-zinc-400">
          Read-only
        </span>
      </div>

      <div className="grid grid-cols-4 gap-1.5">
        <StatTile label="Headings" count={headings.length} />
        <StatTile label="Links" count={links.length} />
        <StatTile label="Buttons" count={buttons.length} />
        <StatTile label="Inputs" count={inputs.length} />
      </div>

      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        className="w-full flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950/60 px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 hover:bg-zinc-800/70 transition-colors cursor-pointer"
      >
        <span>{expanded ? 'Hide structured details' : 'View structured details'}</span>
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className={`w-3.5 h-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
          aria-hidden="true"
        >
          <polyline points="6 9 12 15 18 9" />
        </svg>
      </button>

      {expanded && (
        <div className="space-y-3 pt-1 border-t border-zinc-800/80 max-h-56 overflow-y-auto pr-1">
          {page.description && (
            <div>
              <h4 className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider mb-1">
                Description
              </h4>
              <p className="text-[11px] text-zinc-300 leading-relaxed">
                {page.description}
              </p>
            </div>
          )}

          <StructuredSection
            title="Headings"
            items={headings}
            renderItem={(h) => (
              <span>
                <span className="text-indigo-400 font-mono uppercase mr-1.5">{h.level}</span>
                {h.text}
              </span>
            )}
          />

          <StructuredSection
            title="Inputs"
            items={inputs}
            renderItem={(inp) => (
              <span>
                <span className="text-emerald-400 font-mono mr-1.5">[{inp.type}]</span>
                {inp.label || inp.placeholder || inp.name || 'Unnamed input'}
                {inp.required && <span className="text-rose-400 ml-1">*</span>}
              </span>
            )}
          />

          <StructuredSection
            title="Buttons"
            items={buttons}
            renderItem={(btn) => (
              <span>
                {btn.text}
                {btn.disabled && (
                  <span className="ml-1.5 text-zinc-500">(disabled)</span>
                )}
              </span>
            )}
          />

          <StructuredSection
            title="Links"
            items={links}
            renderItem={(lnk) => (
              <span className="block truncate" title={lnk.href}>
                {lnk.text} <span className="text-zinc-500">→ {lnk.href}</span>
              </span>
            )}
          />

          <StructuredSection
            title="Forms"
            items={forms}
            renderItem={(f) => (
              <span>
                <span className="font-mono text-zinc-400 mr-1.5">[{f.method}]</span>
                {f.id || f.name || 'Form'} ({f.labels.length} labels)
              </span>
            )}
          />

          <StructuredSection
            title="Text Sections"
            items={text}
            renderItem={(snippet) => <span>{snippet}</span>}
          />
        </div>
      )}
    </div>
  );
}
