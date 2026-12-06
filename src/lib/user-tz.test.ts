import { describe, it, expect, vi, afterEach } from "vitest";
import { todayInZone } from "./user-tz";

const cookiesMock = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({ cookies: cookiesMock }));

afterEach(() => {
  vi.useRealTimers();
});

describe("todayInZone", () => {
  it("returns YYYY-MM-DD for a valid zone", () => {
    expect(todayInZone("America/New_York")).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("disagrees with UTC across the date line (the bug this fixes)", () => {
    // 2 AM UTC on June 10 is still June 9 in New York.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-10T02:00:00Z"));
    expect(todayInZone("UTC")).toBe("2026-06-10");
    expect(todayInZone("America/New_York")).toBe("2026-06-09");
    expect(todayInZone("Asia/Tokyo")).toBe("2026-06-10");
  });

  it("falls back to UTC for missing or invalid zones", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-10T02:00:00Z"));
    expect(todayInZone(undefined)).toBe("2026-06-10");
    expect(todayInZone("Not/AZone")).toBe("2026-06-10");
  });
});

describe("userTodayISO", () => {
  afterEach(() => {
    vi.resetModules();
    cookiesMock.mockReset();
    delete process.env.DEMO_MODE;
  });

  it("reads the tz cookie outside demo mode", async () => {
    cookiesMock.mockResolvedValue({ get: () => ({ value: "Asia%2FTokyo" }) });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-09T20:00:00Z"));
    const { userTodayISO } = await import("./user-tz");
    expect(await userTodayISO()).toBe("2026-06-10");
  });

  // Demo pages must stay prerenderable: touching cookies() opts them into
  // dynamic rendering, so every crawler hit costs an invocation and a transfer.
  it("skips the cookie in demo mode so pages can be prerendered", async () => {
    process.env.DEMO_MODE = "true";
    cookiesMock.mockResolvedValue({ get: () => ({ value: "Asia%2FTokyo" }) });
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-09T20:00:00Z"));
    const { userTodayISO } = await import("./user-tz");
    expect(await userTodayISO()).toBe("2026-06-09");
    expect(cookiesMock).not.toHaveBeenCalled();
  });
});
