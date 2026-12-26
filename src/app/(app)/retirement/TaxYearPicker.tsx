"use client";

import { useRouter } from "next/navigation";

// The year lives in the URL rather than component state so the server can
// work out the contribution log and the account advice for the same year.
export function TaxYearPicker({ year, years }: { year: number; years: number[] }) {
  const router = useRouter();
  if (years.length < 2) return null;
  return (
    <label className="flex items-center gap-2 text-xs text-muted">
      <span className="sr-only">Tax year</span>
      <select
        className="input py-1 text-xs"
        value={year}
        onChange={(e) => router.push(`/retirement?tab=details&year=${e.target.value}`)}
      >
        {years.map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </select>
    </label>
  );
}
