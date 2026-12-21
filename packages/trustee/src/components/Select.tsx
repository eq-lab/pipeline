// spec: issue #2999 — shared native <select> with an inset chevron.
import type { SelectHTMLAttributes } from "react";

const BOXED_CLASS =
  "rounded-pipeline-card border-pipeline-line bg-pipeline-surface focus:border-pipeline-brand border py-3 pr-9 pl-3 focus:outline-none";
// For a select that sits inside an already bordered field box (label + control):
// no own border or fill, so the box is not drawn twice.
const BARE_CLASS = "bg-transparent pr-6 outline-none";

export function Select({
  className = "",
  bare = false,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { bare?: boolean }) {
  return (
    <span className={`relative block ${className}`}>
      <select
        {...props}
        className={`text-pipeline-ink w-full appearance-none font-[family-name:var(--font-body)] text-[15px] disabled:cursor-not-allowed disabled:opacity-50 ${bare ? BARE_CLASS : BOXED_CLASS}`}
      />
      <svg
        aria-hidden="true"
        viewBox="0 0 12 8"
        className={`text-pipeline-ink pointer-events-none absolute top-1/2 h-2 w-3 -translate-y-1/2 ${bare ? "right-0" : "right-3"}`}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M1 1.5l5 5 5-5" />
      </svg>
    </span>
  );
}
