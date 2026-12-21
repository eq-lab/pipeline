// spec: issue #2999 — shared native <select> with an inset chevron.
import type { SelectHTMLAttributes } from "react";

export function Select({
  className = "",
  ...props
}: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={`relative block ${className}`}>
      <select
        {...props}
        className="rounded-pipeline-card border-pipeline-line bg-pipeline-surface text-pipeline-ink focus:border-pipeline-brand w-full appearance-none border py-3 pr-9 pl-3 font-[family-name:var(--font-body)] text-[15px] focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
      />
      <svg
        aria-hidden="true"
        viewBox="0 0 12 8"
        className="text-pipeline-ink pointer-events-none absolute top-1/2 right-3 h-2 w-3 -translate-y-1/2"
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
