"use client";

import { useSyncExternalStore } from "react";

// Day cells stretch so six weeks fill the window (see DayCell's min-height).
// These mirror that layout to work out how many chips a cell has room for.
const LARGE_SCREEN = 1024;
const CHROME_HEIGHT = 304;
const MIN_CELL_HEIGHT = 112;
const CELL_OVERHEAD = 56;
const CHIP_HEIGHT = 23;
const MIN_SLOTS = 3;

export function daySlotsFor(width: number, height: number): number {
  if (width < LARGE_SCREEN) return MIN_SLOTS;
  const cellHeight = Math.max(MIN_CELL_HEIGHT, (height - CHROME_HEIGHT) / 6);
  return Math.max(MIN_SLOTS, Math.floor((cellHeight - CELL_OVERHEAD) / CHIP_HEIGHT));
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

export function useDaySlots(): number {
  return useSyncExternalStore(
    subscribe,
    () => daySlotsFor(window.innerWidth, window.innerHeight),
    () => MIN_SLOTS,
  );
}
