"use client";

import { useEffect, useRef, useState } from "react";
import type { ActionResult } from "@/lib/action-result";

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

  // The form or button only exists once the change has rendered.
  useEffect(() => {
    if (!pending.current) return;
    const { attribute, key } = pending.current;
    pending.current = null;
    const found = [...(cardRef.current?.querySelectorAll<HTMLElement>(`[data-${attribute}]`) ?? [])].find(
      (el) => el.dataset[attribute] === key,
    );
    const target = attribute === "form" ? found?.querySelector<HTMLElement>("input, select, textarea") : found;
    target?.focus();
  }, [openKeys]);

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
      pending.current = { attribute: "opens", key };
      setOpenKeys((keys) => keys.filter((k) => k !== key));
    },
    /** For after a delete, when the button that was pressed is about to go. */
    focusHeading: () => headingRef.current?.focus(),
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
