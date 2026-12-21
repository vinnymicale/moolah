import { prisma } from "@/lib/prisma";
import { savedFilterSchema, type SavedFilter } from "@/lib/saved-filters";

export async function getSavedFilters(userId: string): Promise<SavedFilter[]> {
  const rows = await prisma.savedFilter.findMany({ where: { userId }, orderBy: { name: "asc" } });
  return rows.flatMap((r) => {
    const parsed = savedFilterSchema.safeParse({ ...(r.filter as object), name: r.name });
    return parsed.success ? [parsed.data] : [];
  });
}
