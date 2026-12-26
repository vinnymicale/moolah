"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ActionResult } from "@/lib/action-result";

/** A save can take a while, and by then someone may be typing somewhere else. */
function focusIsLeaving(removed: Element | null | undefined): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || removed?.contains(active) === true;
}

/**
 * Which forms are open in a card, and where keyboard focus goes as they open
 * and close. The button that opens a form carries `data-opens={key}`, and an
 * element around the form carries `data-form={key}`. Several can be open at
 * once, so opening one never discards what was typed in another.
 */
export function useCardForms() {
  const cardRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pending = useRef<{ attribute: "form" | "opens"; key: string } | null>(null);
  const [openKeys, setOpenKeys] = useState<readonly string[]>([]);

  const find = (attribute: "form" | "opens", key: string) =>
    [...(cardRef.current?.querySelectorAll<HTMLElement>(`[data-${attribute}]`) ?? [])].find(
      (el) => el.dataset[attribute] === key,
    );

  // The form or button only exists once the change has rendered.
  useEffect(() => {
    if (!pending.current) return;
    const { attribute, key } = pending.current;
    pending.current = null;
    const found = find(attribute, key);
    const target = attribute === "form" ? found?.querySelector<HTMLElement>("input, select, textarea") : found;
    target?.focus();
  }, [openKeys]);

  /**
   * For when a row is about to go, or has gone. `pressed` is what had focus when
   * the delete was sent; if focus has moved on since, it stays where it is.
   */
  const focusHeading = useCallback((pressed?: Element | null) => {
    if (focusIsLeaving(pressed)) headingRef.current?.focus();
  }, []);

  return {
    cardRef,
    /** Give the heading `tabIndex={-1}` so it can take focus. */
    headingRef,
    isOpen: (key: string) => openKeys.includes(key),
    openForm: (key: string) => {
      pending.current = { attribute: "form", key };
      setOpenKeys((keys) => [...keys.filter((k) => k !== key), key]);
    },
    closeForm: (key: string) => {
      if (focusIsLeaving(find("form", key))) pending.current = { attribute: "opens", key };
      setOpenKeys((keys) => keys.filter((k) => k !== key));
    },
    focusHeading,
  };
}

/** Runs a form's action, turning a refusal or a lost connection into a message. */
export function useRequest() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send<T>(request: () => Promise<ActionResult<T>>, onSuccess: () => void) {
    setBusy(true);
    setError(null);
    let failure: string | null;
    try {
      const r = await request();
      failure = r.ok ? null : r.error;
    } catch {
      failure = "That didn't go through. Check your connection and try again.";
    }
    setBusy(false);
    if (failure === null) onSuccess();
    else setError(failure);
  }

  return { busy, error, send };
}
