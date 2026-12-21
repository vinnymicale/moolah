import { describe, expect, it } from "vitest";
import { daySlotsFor } from "./useDaySlots";

describe("daySlotsFor", () => {
  it("keeps three chips on phones and tablets however tall they are", () => {
    expect(daySlotsFor(390, 844)).toBe(3);
    expect(daySlotsFor(820, 1400)).toBe(3);
  });

  it("never drops below three on short desktop windows", () => {
    expect(daySlotsFor(1280, 600)).toBe(3);
  });

  it("shows more chips as the window gets taller", () => {
    expect(daySlotsFor(1920, 1080)).toBe(3);
    expect(daySlotsFor(2560, 1440)).toBe(5);
    expect(daySlotsFor(3840, 2160)).toBeGreaterThan(8);
  });
});
