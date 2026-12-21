"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireCapability } from "@/lib/household";
import { run, UserError, type ActionResult } from "@/lib/action-result";
import { isDemoMode } from "@/lib/demo-guard";
import { savedFilterSchema, type SavedFilterInput } from "@/lib/saved-filters";

const MAX_FILTERS = 100;

/** Save a filter under its name, replacing one already called that. */
export async function saveFilterAction(input: SavedFilterInput): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { userId } = await requireCapability("VIEW_TRANSACTIONS");
    const { name, ...filter } = savedFilterSchema.parse(input);
    const others = await prisma.savedFilter.count({ where: { userId, NOT: { name } } });
    if (others >= MAX_FILTERS) throw new UserError("That's a lot of saved filters. Delete one first.");
    await prisma.savedFilter.upsert({
      where: { userId_name: { userId, name } },
      create: { userId, name, filter },
      update: { filter },
    });
    revalidatePath("/transactions");
  });
}

export async function deleteFilterAction(name: string): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { userId } = await requireCapability("VIEW_TRANSACTIONS");
    await prisma.savedFilter.deleteMany({ where: { userId, name } });
    revalidatePath("/transactions");
  });
}

/**
 * Take in filters a browser saved before they were kept on the account. Ones
 * that don't read as a filter are skipped, and a saved name isn't replaced.
 */
export async function importFiltersAction(filters: unknown[]): Promise<ActionResult> {
  if (isDemoMode()) return { ok: true };
  return run(async () => {
    const { userId } = await requireCapability("VIEW_TRANSACTIONS");
    const data = filters.slice(0, MAX_FILTERS).flatMap((f) => {
      const parsed = savedFilterSchema.safeParse(f);
      if (!parsed.success) return [];
      const { name, ...filter } = parsed.data;
      return [{ userId, name, filter }];
    });
    await prisma.savedFilter.createMany({ data, skipDuplicates: true });
    revalidatePath("/transactions");
  });
}
