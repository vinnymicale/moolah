import { describe, expect, it } from "vitest";
import { detectDumpZone, wallClockISO } from "./legacy-dates";

const txns = (...dates: string[]) => [{ table: "Transaction", rows: dates.map((date) => ({ date })) }];

describe("detectDumpZone", () => {
  it("leaves a dump from a UTC server alone", () => {
    expect(detectDumpZone(txns("2026-01-15T00:00:00.000Z"), "America/New_York")).toBe("UTC");
  });

  it("prefers this server's zone when it explains the shift", () => {
    const t = txns("2026-01-15T05:00:00.000Z", "2026-07-15T04:00:00.000Z");
    expect(detectDumpZone(t, "America/New_York")).toBe("America/New_York");
  });

  it("finds the zone when restoring on a server elsewhere", () => {
    const t = txns("2026-01-14T23:00:00.000Z", "2026-07-14T22:00:00.000Z");
    const zone = detectDumpZone(t, "UTC");
    expect(wallClockISO("2026-01-14T23:00:00.000Z", zone)).toBe("2026-01-15T00:00:00.000Z");
    expect(wallClockISO("2026-07-14T22:00:00.000Z", zone)).toBe("2026-07-15T00:00:00.000Z");
  });

  it("assumes UTC when there are no dates to judge by", () => {
    expect(detectDumpZone([], "America/New_York")).toBe("UTC");
  });
});
