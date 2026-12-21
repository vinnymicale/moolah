"use client";

import { useEffect } from "react";
import { deleteFilterAction, importFiltersAction, saveFilterAction } from "@/actions/saved-filters";
import type { SavedFilter } from "@/lib/saved-filters";
import { usePersistentState } from "@/lib/usePersistentState";

// Where filters lived before they were kept on the account. The demo, which
// has no accounts, still uses it.
const STORAGE_KEY = "txnSavedFilters";
const NONE: SavedFilter[] = [];

/** `onAccount` is null in the demo. Save and remove resolve to an error, if any. */
export function useSavedFilters(onAccount: SavedFilter[] | null) {
  const [inBrowser, setInBrowser] = usePersistentState<SavedFilter[]>(STORAGE_KEY, NONE);

  // Move this browser's filters to the account, once.
  const pending = onAccount !== null && inBrowser.length > 0;
  useEffect(() => {
    if (!pending) return;
    void importFiltersAction(inBrowser).then((res) => {
      if (res.ok) setInBrowser([]);
    });
  }, [pending, inBrowser, setInBrowser]);

  const save = async (filter: SavedFilter): Promise<string | null> => {
    if (onAccount === null) {
      setInBrowser([...inBrowser.filter((f) => f.name !== filter.name), filter]);
      return null;
    }
    const res = await saveFilterAction(filter);
    return res.ok ? null : res.error;
  };

  const remove = async (name: string): Promise<string | null> => {
    if (onAccount === null) {
      setInBrowser(inBrowser.filter((f) => f.name !== name));
      return null;
    }
    const res = await deleteFilterAction(name);
    return res.ok ? null : res.error;
  };

  return { filters: onAccount ?? inBrowser, save, remove };
}
