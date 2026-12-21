import { NextResponse } from "next/server";
import { z } from "zod";
import { householdForRoute } from "@/lib/household";
import { isDemoMode } from "@/lib/demo-guard";
import { checkRateLimit } from "@/lib/rate-limit";
import { commitWrite, stagedWriteSchema, WRITE_CAPABILITY } from "@/lib/chat-writes";

// POST /api/chat/confirm - commit a write the assistant staged.
//
// The descriptor arrives from the browser, so it gets the full validation
// treatment: schema parse here, ownership checks on every id in commitWrite.
// This is where an assistant write actually lands, so it needs the same
// capability the equivalent hand-edit would - /api/chat only stages. It needs
// USE_CHAT as well: committing a write you were never allowed to stage would
// route around the assistant gate.
export async function POST(request: Request) {
  const { ctx, response } = await householdForRoute("USE_CHAT");
  if (response) return response;

  if (isDemoMode()) {
    return NextResponse.json({ error: "This is a read-only demo. Changes are disabled." }, { status: 403 });
  }

  const limit = checkRateLimit(`chat-confirm:${ctx.userId}`, 30, 60_000);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many requests. Try again shortly." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSec) } },
    );
  }

  let staged;
  try {
    staged = z.object({ staged: stagedWriteSchema }).parse(await request.json()).staged;
  } catch {
    return NextResponse.json({ error: "Invalid request body" }, { status: 400 });
  }

  if (!ctx.can(WRITE_CAPABILITY[staged.tool])) {
    return NextResponse.json({ error: "You don't have permission to make that change." }, { status: 403 });
  }

  try {
    const message = await commitWrite(staged, ctx.householdId);
    return NextResponse.json({ message });
  } catch (err) {
    console.error("[chat/confirm] commit failed:", err);
    return NextResponse.json({ error: "Couldn't save that change." }, { status: 500 });
  }
}
