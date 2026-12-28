import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { geminiModelOrder } from "@/lib/ai-models";
import { forgetStalls, runChat, UpstreamError } from "./providers";

const ORDER = geminiModelOrder("gemini-4-hydrogen");

const reply = (...parts: unknown[]) =>
  Response.json({ candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }] });
const fail = (status: number, body = "") => new Response(body, { status });
const timeout = () => new DOMException("The operation timed out", "TimeoutError");

/** Answers each request by model name and records the order they were asked in. */
function stubGemini(answer: (model: string, call: number) => Response | Error) {
  const asked: string[] = [];
  const bodies: { contents: unknown[] }[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const model = /models\/(.+):generateContent/.exec(url)![1];
    asked.push(model);
    bodies.push(JSON.parse(init.body as string));
    const result = answer(model, asked.length);
    if (result instanceof Error) throw result;
    return result;
  });
  return { asked, bodies };
}

const chat = (model = "gemini-4-hydrogen") =>
  runChat(
    "gemini",
    { apiKey: "k", model, systemPrompt: "s", messages: [{ role: "user", content: "hi" }], tools: [] },
    async () => "42",
  );

beforeEach(() => {
  forgetStalls();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Gemini fallbacks", () => {
  it("asks only the chosen model while it works", async () => {
    const { asked } = stubGemini(() => reply({ text: "hello" }));
    expect(await chat("gemini-custom")).toBe("hello");
    expect(asked).toEqual(["gemini-custom"]);
  });

  it.each([429, 404, 503])("moves to the next model on a %i", async (status) => {
    const { asked } = stubGemini((model) => (model === ORDER[0] ? fail(status) : reply({ text: "hello" })));
    expect(await chat()).toBe("hello");
    expect(asked).toEqual(ORDER.slice(0, 2));
  });

  it.each([400, 401, 403])("doesn't try other models on a %i", async (status) => {
    const { asked } = stubGemini(() => fail(status));
    await expect(chat()).rejects.toMatchObject({ status });
    expect(asked).toHaveLength(1);
  });

  it("keeps going when a backup refuses the request", async () => {
    const { asked } = stubGemini((model) =>
      model === ORDER[0] ? fail(429) : model === ORDER[1] ? fail(400) : reply({ text: "hello" }),
    );
    expect(await chat()).toBe("hello");
    expect(asked).toEqual(ORDER.slice(0, 3));
  });

  it("reports the first failure once every model has failed", async () => {
    const { asked } = stubGemini((model) => fail(model === ORDER[0] ? 429 : 503));
    await expect(chat()).rejects.toMatchObject({ status: 429 });
    expect(asked).toEqual(ORDER);
  });

  it("stays with the model that answered, replaying its turn unchanged", async () => {
    const call = { functionCall: { name: "get_net_worth", args: {} }, thoughtSignature: "sig" };
    const { asked, bodies } = stubGemini((model, n) =>
      model === ORDER[0] ? fail(429) : n === 2 ? reply(call) : reply({ text: "done" }),
    );
    expect(await chat()).toBe("done");
    expect(asked).toEqual([ORDER[0], ORDER[1], ORDER[1]]);
    expect(bodies[2].contents[1]).toEqual({ role: "model", parts: [call] });
  });

  it("goes straight to the last model after two stalls, and rests the slow ones", async () => {
    const last = ORDER.at(-1)!;
    const { asked } = stubGemini((model) => (model === last ? reply({ text: "hello" }) : timeout()));
    expect(await chat()).toBe("hello");
    expect(asked).toEqual([ORDER[0], ORDER[1], last]);

    asked.length = 0;
    expect(await chat()).toBe("hello");
    expect(asked).toEqual([ORDER[2], ORDER[3], last]);
  });

  it("says when the free requests are used up for the day", () => {
    const daily = new UpstreamError("Gemini", 429, "GenerateRequestsPerDayPerProjectPerModel-FreeTier");
    expect(daily.userMessage()).toMatch(/midnight Pacific/);
    expect(new UpstreamError("Gemini", 429, "per minute").userMessage()).toMatch(/rate-limiting/);
  });
});
