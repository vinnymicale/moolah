import { z } from "zod";

// Shape produced by scripts/chase-offers-bookmarklet.js. Kept loose on purpose:
// the scraper reads whatever Chase renders, so anything unparseable lands in
// the raw `value` string rather than failing the whole import.
export const offerPayloadSchema = z.object({
  source: z.literal("chase-offers", { message: "That doesn't look like a Chase Offers export" }),
  exportedAt: z.string().min(1, "Export is missing its timestamp"),
  offers: z
    .array(
      z.object({
        merchant: z.string().min(1, "An offer is missing its merchant"),
        value: z.string().min(1, "An offer is missing its value"),
        card: z.string().min(1, "An offer is missing its card"),
        expires: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/, "Expiration dates must look like 2026-12-31")
          .nullable(),
      }),
    )
    .max(2000, "That's more offers than Chase has"),
});

export type OfferPayload = z.infer<typeof offerPayloadSchema>;
export type OfferPayloadItem = OfferPayload["offers"][number];

export interface ParsedValue {
  valuePercent: number | null;
  valueAmount: number | null;
  minSpend: number | null;
}

// "10% cash back" -> percent, "$15 cash back" -> amount,
// "$20 back on $100+" -> amount plus a minimum spend.
export function parseOfferValue(raw: string): ParsedValue {
  const text = raw.replace(/,/g, "");
  const percent = /(\d+(?:\.\d+)?)\s*%/.exec(text);
  const dollars = /\$\s*(\d+(?:\.\d+)?)/g;
  const amounts = [...text.matchAll(dollars)].map((m) => Number(m[1]));
  const minSpend = /\$\s*(\d+(?:\.\d+)?)\s*\+|on\s*\$\s*(\d+(?:\.\d+)?)/i.exec(text);
  const min = minSpend ? Number(minSpend[1] ?? minSpend[2]) : null;

  return {
    valuePercent: percent ? Number(percent[1]) : null,
    // The first dollar figure is the reward; a later one is the spend threshold.
    valueAmount: !percent && amounts.length > 0 ? amounts[0] : null,
    minSpend: min !== null && Number.isFinite(min) ? min : null,
  };
}

export function parseExpiresOn(raw: string | null): Date | null {
  if (!raw) return null;
  const date = new Date(`${raw}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

// Chase shows cards as "CREDIT CARD (...1234)" or just a product name. Pull the
// last four when it's there so we can tie the offer to a real account.
export function cardLast4(label: string): string | null {
  const match = /(\d{4})\s*\)?\s*$/.exec(label.trim());
  return match ? match[1] : null;
}

export function normalizeCardName(label: string): string {
  return label
    .toLowerCase()
    .replace(/\(?\.*\d{4}\)?/g, " ")
    .replace(/[^a-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}
