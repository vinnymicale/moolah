"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ActionResult } from "@/lib/action-result";

/** A save can take a while, and by then someone may be typing somewhere else. */
function focusIsLeaving(removed: Element | null | undefined): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || removed?.contains(active) === true;
}

type Marker = "form" | "opens" | "row";

function findMarked(card: HTMLElement | null, marker: Marker, key: string): HTMLElement | undefined {
  return [...(card?.querySelectorAll<HTMLElement>(`[data-${marker}]`) ?? [])].find(
    (el) => el.dataset[marker] === key,
  );
}

/**
 * Which forms are open in a card, and where keyboard focus goes as they open
 * and close. The button that opens a form carries `data-opens={key}`, and an
 * element around the form carries `data-form={key}`. A row that can be deleted
 * carries `data-row={key}`. Several can be open at
 * once, so opening one never discards what was typed in another.
 */
export function useCardForms() {
  const cardRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pending = useRef<{ marker: Marker; key: string } | null>(null);
  const [openKeys, setOpenKeys] = useState<readonly string[]>([]);

  // The form or button only exists once the change has rendered.
  useEffect(() => {
    if (!pending.current) return;
    const { marker, key } = pending.current;
    pending.current = null;
    const found = findMarked(cardRef.current, marker, key);
    const target = marker === "form" ? found?.querySelector<HTMLElement>("input, select, textarea") : found;
    target?.focus();
  }, [openKeys]);

  /**
   * For when a row is about to go, or has gone. Pass the row rather than whatever
   * was pressed: Safari doesn't focus a clicked button, so that can be the body.
   */
  const focusHeading = useCallback((row?: Element | null) => {
    if (focusIsLeaving(row)) headingRef.current?.focus();
  }, []);

  return {
    cardRef,
    /** Give the heading `tabIndex={-1}` so it can take focus. */
    headingRef,
    isOpen: (key: string) => openKeys.includes(key),
    openForm: (key: string) => {
      pending.current = { marker: "form", key };
      setOpenKeys((keys) => [...keys.filter((k) => k !== key), key]);
    },
    closeForm: (key: string) => {
      if (focusIsLeaving(findMarked(cardRef.current, "form", key))) {
        pending.current = { marker: "opens", key };
      }
      setOpenKeys((keys) => keys.filter((k) => k !== key));
    },
    focusHeading,
    findRow: (key: string) => findMarked(cardRef.current, "row", key),
  };
}

/**
 * What to call each row in its buttons' names. Rows whose label is the same get
 * their detail added, and a number when that matches too.
 */
export function distinctLabels(rows: { id: string; label: string; detail: string }[]): Map<string, string> {
  const labels = rows.map(({ label, detail }) =>
    rows.filter((r) => r.label === label).length > 1 ? `${label}, ${detail}` : label,
  );
  return new Map(
    rows.map(({ id }, i) => {
      const same = labels.filter((l) => l === labels[i]).length;
      const position = labels.slice(0, i + 1).filter((l) => l === labels[i]).length;
      return [id, same > 1 ? `${labels[i]}, ${position} of ${same}` : labels[i]];
    }),
  );
}

/** Runs a form's action, turning a refusal or a lost connection into a message. */
export function useRequest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** `onFailure` is for fetching what someone else may have changed. The message shows either way. */
  async function send<T>(
    request: () => Promise<ActionResult<T>>,
    onSuccess: (data: T) => void,
    onFailure?: () => void,
  ) {
    setBusy(true);
    setError(null);
    let result: ActionResult<T>;
    try {
      result = await request();
    } catch {
      result = { ok: false, error: "That didn't go through. Check your connection and try again." };
    }
    setBusy(false);
    if (result.ok) {
      onSuccess(result.data as T);
    } else {
      setError(result.error);
      onFailure?.();
    }
  }

  return { busy, error, send };
}
