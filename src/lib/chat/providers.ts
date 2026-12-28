// The assistant's three model providers. Each one wraps its own wire format in a
// Conversation; the loop that runs tools and asks again is shared.

import { geminiModelOrder, type AiProvider } from "@/lib/ai-models";
import type { ToolDef } from "./tools";

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

/**
 * A non-OK response from the AI provider. The provider's response body can
 * echo back request details (the URL it was called on, prompt fragments, parts
 * of the key in some auth errors), so it is logged server-side and never sent
 * to the client. The status is safe and genuinely useful - 401 means the key is
 * wrong, 429 means the account is throttled - so it survives into the message.
 */
export class UpstreamError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    readonly detail: string,
  ) {
    super(`${provider} API error ${status}`);
  }

  /** What the user sees. No upstream body, no stack, no URL. */
  userMessage(): string {
    if (this.status === 401 || this.status === 403) {
      return `Your ${this.provider} API key was rejected. Check it in Settings.`;
    }
    if (this.status === 429 && this.provider === "Gemini" && /per ?day/i.test(this.detail)) {
      return "You've used up today's free Gemini requests. They reset at midnight Pacific time.";
    }
    if (this.status === 429) {
      return `${this.provider} is rate-limiting this key. Try again in a moment.`;
    }
    if (this.status >= 500) {
      return `${this.provider} is having trouble right now. Try again in a moment.`;
    }
    return `${this.provider} rejected the request (${this.status}).`;
  }
}

interface ToolCall {
  id: string;
  name: string;
  /** Null when the provider sent something that wasn't a JSON object. */
  args: Record<string, unknown> | null;
}

interface Turn {
  text: string;
  calls: ToolCall[];
  /** The reply hit the provider's length limit. */
  cutShort: boolean;
}

interface Conversation {
  /** Send everything so far and read back one turn. */
  next(): Promise<Turn>;
  addResults(results: { call: ToolCall; content: string }[]): void;
}

export interface ChatSetup {
  apiKey: string;
  model: string;
  systemPrompt: string;
  messages: ChatMessage[];
  tools: ToolDef[];
}

async function postJson<T>(provider: string, url: string, headers: Record<string, string>, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) throw new UpstreamError(provider, res.status, await res.text());
  return (await res.json()) as T;
}

function anthropic({ apiKey, model, systemPrompt, messages, tools }: ChatSetup): Conversation {
  type Block = { type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> };
  const history: { role: "user" | "assistant"; content: unknown }[] = [...messages];

  return {
    async next() {
      const data = await postJson<{ stop_reason: string; content: Block[] }>(
        "Anthropic",
        "https://api.anthropic.com/v1/messages",
        { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        {
          model,
          max_tokens: 4096,
          system: systemPrompt,
          tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })),
          messages: history,
        },
      );
      history.push({ role: "assistant", content: data.content });
      const cutShort = data.stop_reason === "max_tokens";
      return {
        text: data.content.filter((b) => b.type === "text").map((b) => b.text).join("\n\n"),
        // A call cut off partway has incomplete arguments, so it isn't run.
        calls: cutShort
          ? []
          : data.content
              .filter((b) => b.type === "tool_use")
              .map((b) => ({ id: b.id!, name: b.name!, args: b.input ?? {} })),
        cutShort,
      };
    },
    addResults(results) {
      history.push({
        role: "user",
        content: results.map(({ call, content }) => ({ type: "tool_result", tool_use_id: call.id, content })),
      });
    },
  };
}

function parseArgs(json: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(json || "{}");
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function openai({ apiKey, model, systemPrompt, messages, tools }: ChatSetup): Conversation {
  type Message = {
    content: string | null;
    tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  };
  const history: unknown[] = [{ role: "system", content: systemPrompt }, ...messages];

  return {
    async next() {
      const data = await postJson<{ choices: { message: Message; finish_reason: string }[] }>(
        "OpenAI",
        "https://api.openai.com/v1/chat/completions",
        { Authorization: `Bearer ${apiKey}` },
        {
          model,
          messages: history,
          // OpenAI rejects an empty list.
          ...(tools.length > 0
            ? {
                tools: tools.map((t) => ({
                  type: "function",
                  function: { name: t.name, description: t.description, parameters: t.parameters },
                })),
                tool_choice: "auto",
              }
            : {}),
        },
      );
      const choice = data.choices[0];
      if (!choice) throw new Error("No response from OpenAI");
      const { content, tool_calls = [] } = choice.message;
      const cutShort = choice.finish_reason === "length";
      const calls = cutShort ? [] : tool_calls;
      // The assistant message must be replayed with its tool_calls intact, or
      // OpenAI rejects the tool results that follow.
      history.push({
        role: "assistant",
        content: content ?? "",
        ...(calls.length > 0
          ? { tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: c.function })) }
          : {}),
      });
      return {
        text: content ?? "",
        calls: calls.map((c) => ({ id: c.id, name: c.function.name, args: parseArgs(c.function.arguments) })),
        cutShort,
      };
    },
    addResults(results) {
      history.push(...results.map(({ call, content }) => ({ role: "tool", tool_call_id: call.id, content })));
    },
  };
}

/** How long to wait on one Gemini model before moving on. */
const GEMINI_TIMEOUT_MS = 30_000;

/** After this many models stall on one message, only the quickest is still tried. */
const MAX_STALLS = 2;

/**
 * Models that stalled lately, and when to try them again, so one slow spell is
 * waited out once and not on every message. Being out of quota is not kept:
 * Google says so at once, and asking is free.
 */
const STALL_REST_MS = 10 * 60_000;
const restingUntil = new Map<string, number>();

export function forgetStalls() {
  restingUntil.clear();
}

/** Out of quota, retired or overloaded: another model on the same key may still answer. */
const canSwitch = (status: number) => status === 429 || status === 404 || status >= 500;

/**
 * Asks the chosen model, then the others in turn while each is out of service.
 * A model that failed is not asked again for the rest of the message, so the
 * tool rounds after a switch stay with the model that answered.
 */
function geminiModels(chosen: string) {
  let left = geminiModelOrder(chosen);
  let stalls = 0;
  let first: UpstreamError | null = null;

  return async function ask<T>(send: (model: string, signal: AbortSignal) => Promise<T>): Promise<T> {
    while (left.length > 0) {
      const [model, ...rest] = left;
      const skip = stalls >= MAX_STALLS || (restingUntil.get(model) ?? 0) > Date.now();
      if (skip && rest.length > 0) {
        left = rest;
        continue;
      }
      try {
        return await send(model, AbortSignal.timeout(GEMINI_TIMEOUT_MS));
      } catch (err) {
        const stalled = err instanceof Error && err.name === "TimeoutError";
        const problem = stalled ? new UpstreamError("Gemini", 504, `${model} took too long`) : err;
        if (!(problem instanceof UpstreamError)) throw err;
        // A bad key or request fails the same way on any model. Once one model
        // has failed, though, a backup refusing isn't a reason to stop.
        if (!first && !canSwitch(problem.status)) throw problem;
        console.warn(`[chat] ${model} could not answer: ${problem.status}`);
        if (stalled) {
          stalls += 1;
          restingUntil.set(model, Date.now() + STALL_REST_MS);
        }
        first ??= problem;
        left = rest;
      }
    }
    // The earliest failure is about the model nearest the user's choice.
    throw first ?? new Error("No Gemini model to ask");
  };
}

function gemini({ apiKey, model: chosen, systemPrompt, messages, tools }: ChatSetup): Conversation {
  type Part = { text?: string; functionCall?: { name: string; args?: Record<string, unknown> } };
  type Reply = { candidates?: { content?: { role: string; parts?: Part[] }; finishReason?: string }[] };
  const ask = geminiModels(chosen);
  const history: { role: string; parts: unknown[] }[] = messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));

  return {
    async next() {
      const body = {
        system_instruction: { parts: [{ text: systemPrompt }] },
        contents: history,
        tools: [
          {
            functionDeclarations: tools.map((t) => ({
              name: t.name,
              description: t.description,
              parameters: t.parameters,
            })),
          },
        ],
      };
      const data = await ask((model, signal) =>
        postJson<Reply>(
          "Gemini",
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          // Key travels in a header, not the query string, so it can't land in
          // request logs or proxies.
          { "x-goog-api-key": apiKey },
          body,
          signal,
        ),
      );
      const candidate = data.candidates?.[0];
      if (!candidate) throw new Error("No response from Gemini");
      // A candidate stopped early can come back with no content at all.
      const parts = candidate.content?.parts ?? [];
      if (parts.length > 0) history.push({ role: "model", parts });
      return {
        text: parts.flatMap((p) => (p.text ? [p.text] : [])).join("\n\n"),
        calls: parts.flatMap((p, i) =>
          p.functionCall ? [{ id: String(i), name: p.functionCall.name, args: p.functionCall.args ?? {} }] : [],
        ),
        cutShort: candidate.finishReason === "MAX_TOKENS",
      };
    },
    addResults(results) {
      history.push({
        role: "user",
        parts: results.map(({ call, content }) => ({
          functionResponse: { name: call.name, response: { content } },
        })),
      });
    },
  };
}

const PROVIDERS: Record<AiProvider, (setup: ChatSetup) => Conversation> = { anthropic, openai, gemini };

const MAX_TOOL_ROUNDS = 10;
const TOOL_LOOP_EXHAUSTED =
  "I was unable to complete the request after several tool calls. Please try again.";
const CUT_SHORT = "(This reply was cut short because it got too long. Try asking for less at once.)";

/** Ask, run whatever tools the model wants, and repeat until it answers. */
export async function runChat(
  provider: AiProvider,
  setup: ChatSetup,
  runTool: (name: string, args: Record<string, unknown> | null) => Promise<string>,
): Promise<string> {
  const conversation = PROVIDERS[provider](setup);
  for (let i = 0; i < MAX_TOOL_ROUNDS; i++) {
    const { text, calls, cutShort } = await conversation.next();
    if (cutShort) return [text, CUT_SHORT].filter(Boolean).join("\n\n");
    if (calls.length === 0) return text;
    conversation.addResults(
      await Promise.all(calls.map(async (call) => ({ call, content: await runTool(call.name, call.args) }))),
    );
  }
  return TOOL_LOOP_EXHAUSTED;
}
