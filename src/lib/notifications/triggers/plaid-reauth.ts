import { z } from "zod";
import { prisma } from "@/lib/prisma";
import type { TriggerDef } from "../types";

export const plaidReauth: TriggerDef = {
  id: "plaid-reauth",
  label: "Bank connection needs re-authorization",
  description: "A bank wants you to sign in again before it will share new data.",
  group: "connection",
  modes: ["sweep", "event"],
  severity: "critical",
  paramsSchema: z.object({}),
  paramFields: [],
  variables: [{ name: "institution", description: "Institution name" }],
  defaultTemplate: {
    title: "{{institution}} needs re-authorization",
    body: "The connection to {{institution}} lost access. Use Reconnect on the Accounts page.",
  },
  sampleVars: { institution: "Sample Bank" },
  async evaluate(ctx) {
    const items = await prisma.plaidItem.findMany({
      where: { householdId: ctx.householdId, errorCode: "ITEM_LOGIN_REQUIRED" },
      select: { id: true, institutionName: true },
    });
    return items.map((item) => ({
      dedupeKey: `plaid-reauth:${item.id}:${ctx.todayISO}`,
      vars: { institution: item.institutionName ?? "Bank connection" },
    }));
  },
};
