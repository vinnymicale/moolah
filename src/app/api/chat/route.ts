import { NextResponse } from "next/server";
import { z } from "zod";
import { householdForRoute } from "@/lib/household";
import { prisma } from "@/lib/prisma";
import { decryptSecret } from "@/lib/crypto";
import { checkRateLimit } from "@/lib/rate-limit";
import { userTodayISO } from "@/lib/user-tz";
import type { StagedWrite } from "@/lib/chat-writes";
import { isAiProvider, resolveModel } from "@/lib/ai-models";
import { runChat, UpstreamError, type ChatMessage } from "@/lib/chat/providers";
import { executeTool, toolsFor } from "@/lib/chat/tools";

export async function POST(request: Request) {
  const { ctx, response } = await householdForRoute("USE_CHAT");
  if (response) return response;

  // Each request can fan out into many paid model calls - keep a per-user lid on it.
  const limit = checkRateLimit(`chat:${ctx.userId}`, 20, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Try again shortly." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }

  // The key is the household's, set by an admin; the name is just for the prompt.
  const [household, user] = await Promise.all([
    prisma.household.findUnique({
      where: { id: ctx.householdId },
      select: { aiProvider: true, aiApiKey: true, aiModel: true },
    }),
    prisma.user.findUnique({ where: { id: ctx.userId }, select: { name: true } }),
  ]);
  if (!household || !user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!household.aiProvider || !household.aiApiKey) {
    return NextResponse.json(
      { error: "AI assistant not configured. Add your API key in Settings." },
      { status: 422 },
    );
  }

  const provider = household.aiProvider;
  if (!isAiProvider(provider)) {
    return NextResponse.json({ error: "Unknown AI provider" }, { status: 422 });
  }

  const bodySchema = z.object({
    messages: z.array(z.object({
      role: z.enum(["user", "assistant"]),
      content: z.string().max(8000),
    })).min(1).max(50),
  });
  let body: { messages: ChatMessage[] };
  try {
    body = bodySchema.parse(await request.json());
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  const today = await userTodayISO();
  const systemPrompt = `You are a helpful personal finance assistant for ${user.name ?? "the user"}'s finances. Today is ${today}.

You have access to tools to read and write their financial data. Use them proactively to answer questions with real numbers rather than giving generic advice.

Guidelines:
- When asked about spending, budgets, or balances, always call the relevant tool first to get current data.
- When the user asks you to add a transaction, create a recurring expense, or set a budget, call the appropriate tool. These tools do not save anything on their own: they prepare the change and the user gets a confirm button. Say what you have prepared and that it needs their confirmation. Never claim you saved, created or updated something.
- Format money as dollar amounts (e.g. $1,234.56).
- Be concise and direct. Don't pad answers with financial disclaimers unless the question is genuinely about professional financial advice.
- Don't repeat the full details of a prepared change back to the user - the confirmation card already shows them. One short sentence is enough.`;

  try {
    const staged: StagedWrite[] = [];
    const reply = await runChat(
      provider,
      {
        apiKey: decryptSecret(household.aiApiKey),
        model: resolveModel(provider, household.aiModel),
        systemPrompt,
        messages: body.messages,
        tools: toolsFor(ctx),
      },
      (name, args) => executeTool(name, args, { ctx, today, staged }),
    );
    return NextResponse.json({ reply, staged });
  } catch (err) {
    // Whatever went wrong, the details stay in the server log. Anything thrown
    // in here can carry provider response bodies, connection strings or stack
    // frames, and none of that belongs in a chat bubble.
    console.error("[chat] request failed:", err);
    if (err instanceof UpstreamError) {
      console.error(`[chat] ${err.provider} responded ${err.status}:`, err.detail);
      return NextResponse.json({ error: err.userMessage() }, { status: 502 });
    }
    return NextResponse.json({ error: "Something went wrong handling that message." }, { status: 500 });
  }
}
