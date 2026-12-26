import { z } from "zod";
import type { RetirementItem } from "@/generated/prisma/client";
import { toNumber } from "@/lib/money";
import type { ItemEnd, ItemStart, SimItem } from "./types";

const itemKindSchema = z.enum(["income", "cost"]);
const itemStartSchema: z.ZodType<ItemStart> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("year"), year: z.number().int() }),
  z.object({ type: z.literal("age"), age: z.number().int() }),
  z.object({ type: z.literal("retirement") }),
]);
const itemEndSchema: z.ZodType<ItemEnd> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("year"), year: z.number().int() }),
  z.object({ type: z.literal("years"), count: z.number().int().min(1) }),
  z.object({ type: z.literal("never") }),
]);

/** A saved dated item as the plan uses it, or null when its dates can't be used. */
export function readItem(row: RetirementItem): SimItem | null {
  const kind = itemKindSchema.safeParse(row.kind);
  const start = itemStartSchema.safeParse(row.start);
  const end = itemEndSchema.safeParse(row.end);
  // An age or a retirement date means nothing without someone to take it from.
  const placed = start.success && (start.data.type === "year" || row.personId !== null);
  if (!kind.success || !placed || !end.success) return null;
  return {
    id: row.id,
    name: row.name,
    kind: kind.data,
    annualAmount: toNumber(row.annualAmount),
    personId: row.personId,
    start: start.data,
    end: end.data,
    inflationLinked: row.inflationLinked,
    affectsSavings: row.affectsSavings,
    enabled: true,
  };
}
