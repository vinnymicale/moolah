import { z } from "zod";

const ids = z.array(z.string().max(64)).max(200);

/** A named set of transaction filters. Older ones lack the keys with defaults. */
export const savedFilterSchema = z.object({
  name: z.string().trim().min(1, "Give the filter a name").max(60, "Keep the name under 60 characters"),
  search: z.string().max(200),
  types: z.array(z.enum(["INCOME", "EXPENSE"])),
  statuses: z.array(z.enum(["CLEARED", "PENDING"])),
  cats: ids,
  accts: ids,
  tags: ids.default([]),
  recurring: ids.default([]),
  amountMin: z.string().max(20).default(""),
  amountMax: z.string().max(20).default(""),
});

export type SavedFilter = z.infer<typeof savedFilterSchema>;
export type SavedFilterInput = z.input<typeof savedFilterSchema>;
