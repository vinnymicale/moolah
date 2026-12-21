// Backups taken before timestamps were dumped as UTC had every one shifted by
// the exporting server's UTC offset. The file doesn't say which zone that was,
// but it can be worked out: calendar days are always stored at UTC midnight, so
// the right zone is the one that puts them back there.

const DAY_COLUMNS: Record<string, string[]> = {
  Transaction: ["date"],
  AccountSnapshot: ["date"],
  Budget: ["month"],
};
const MAX_SAMPLES = 400;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(zone, f);
  }
  return f;
}

/** The wall-clock time of an instant in `zone`, written as a UTC timestamp. */
export function wallClockISO(iso: string, zone: string): string {
  if (zone === "UTC") return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = Object.fromEntries(formatter(zone).formatToParts(d).map((x) => [x.type, x.value]));
  const ms = String(d.getUTCMilliseconds()).padStart(3, "0");
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}.${ms}Z`;
}

/** The zone an unmarked backup was exported in. "UTC" means nothing to correct. */
export function detectDumpZone(
  tables: { table: string; rows: Record<string, unknown>[] }[],
  localZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  const days = new Set<string>();
  for (const { table, rows } of tables) {
    for (const col of DAY_COLUMNS[table] ?? []) {
      for (const row of rows) if (typeof row[col] === "string") days.add(row[col]);
    }
  }
  const all = [...days];
  const step = Math.max(1, Math.ceil(all.length / MAX_SAMPLES));
  const samples = all.filter((_, i) => i % step === 0);
  if (samples.length === 0) return "UTC";

  const score = (zone: string) =>
    samples.filter((d) => wallClockISO(d, zone).slice(11, 19) === "00:00:00").length;

  // UTC and this server's zone come first so they win ties.
  let best = "UTC";
  let bestScore = score("UTC");
  for (const zone of [localZone, ...Intl.supportedValuesOf("timeZone")]) {
    if (bestScore === samples.length) break;
    const s = score(zone);
    if (s > bestScore) [best, bestScore] = [zone, s];
  }
  return best;
}
