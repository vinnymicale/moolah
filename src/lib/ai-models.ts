/**
 * Model selection for the AI assistant.
 *
 * Providers retire model IDs on their own schedule - calling a retired one
 * fails at request time (Gemini answers 404), which is invisible until someone
 * opens the chat. Keeping the IDs here means a retirement is a one-line change,
 * and the env override lets a self-hosted instance move off a dead model
 * without waiting on a release.
 *
 * Retirement is not always all-at-once: Google closed the gemini-2.5 family to
 * new API keys months before its published shutdown date, so the same model ID
 * kept working for existing projects while 404ing for anyone who had just
 * signed up. The docs still list those models as stable, so a default that
 * looks fine is worth re-checking against a fresh key.
 *
 * Precedence: user setting > env override > default below.
 */

export const AI_PROVIDERS = ["anthropic", "openai", "gemini"] as const;

export type AiProvider = (typeof AI_PROVIDERS)[number];

export function isAiProvider(value: string): value is AiProvider {
  return (AI_PROVIDERS as readonly string[]).includes(value);
}

const DEFAULT_MODELS: Record<AiProvider, string> = {
  anthropic: "claude-haiku-4-5-20251001",
  openai: "gpt-4o-mini",
  gemini: "gemini-4-hydrogen",
};

const ENV_OVERRIDES: Record<AiProvider, string> = {
  anthropic: "ANTHROPIC_MODEL",
  openai: "OPENAI_MODEL",
  gemini: "GEMINI_MODEL",
};

/**
 * Suggested models per provider, shown in Settings. Not a whitelist: a user can
 * type any model string, so a newly released model works without a code change.
 */
export const MODEL_SUGGESTIONS: Record<AiProvider, { value: string; label: string }[]> = {
  anthropic: [
    { value: "claude-haiku-4-5-20251001", label: "Haiku 4.5 — fastest, cheapest" },
    { value: "claude-sonnet-5", label: "Sonnet 5 — balanced" },
    { value: "claude-opus-5", label: "Opus 5 — most capable" },
  ],
  openai: [
    { value: "gpt-4o-mini", label: "GPT-4o mini — fastest, cheapest" },
    { value: "gpt-4o", label: "GPT-4o — balanced" },
  ],
  gemini: [
    { value: "gemini-4-hydrogen", label: "4 Hydrogen - best on the free plan" },
    { value: "gemini-helium", label: "Helium - about as good" },
    { value: "gemini-3.8-flash", label: "3.8 Flash - previous generation" },
    { value: "gemini-3.5-flash-lite", label: "3.5 Flash-Lite - fastest" },
  ],
};

export function resolveModel(provider: AiProvider, userModel?: string | null): string {
  const configured = userModel?.trim();
  if (configured) return configured;
  const fromEnv = process.env[ENV_OVERRIDES[provider]]?.trim();
  if (fromEnv) return fromEnv;
  return DEFAULT_MODELS[provider];
}

/**
 * Gemini models on the free plan that can call tools, best first. Each has its
 * own daily limit of about 20 requests, so together they last much longer than
 * one. The last is the quickest and the least often busy. 3.5 Flash is left out
 * because it counts against 3.6 Flash's limit.
 */
const GEMINI_FALLBACKS = [
  DEFAULT_MODELS.gemini,
  "gemini-helium",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3-flash-preview",
  "gemini-3.5-flash-lite",
];

/** The Gemini models asked, in order: the chosen one, then each of the others. */
export function geminiModelOrder(chosen: string): string[] {
  return [...new Set([chosen, ...GEMINI_FALLBACKS])];
}
