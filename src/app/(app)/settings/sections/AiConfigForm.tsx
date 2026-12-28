"use client";

import { useState, useTransition } from "react";
import { Check, Trash2 } from "lucide-react";
import { updateAiConfigAction, clearAiConfigAction } from "@/actions/settings";
import { MODEL_SUGGESTIONS, geminiModelOrder, isAiProvider, type AiProvider } from "@/lib/ai-models";

/** What gets asked, in order. Follows the model box as it is typed in. */
function ModelOrder({ models }: { models: string[] }) {
  return (
    <div>
      <p className="label" id="ai-model-order">Order models are used</p>
      <ol aria-labelledby="ai-model-order" className="divide-y divide-line rounded-lg border border-line">
        {models.map((name, i) => (
          <li key={name} className="flex items-baseline gap-3 px-3 py-2 text-sm">
            <span className="w-4 text-right text-muted tabular-nums">{i + 1}</span>
            <span className="min-w-0 flex-1 break-words font-mono">{name}</span>
            {i === 0 && <span className="text-xs text-muted">First choice</span>}
            {i > 0 && i === models.length - 1 && <span className="text-xs text-muted">Last resort</span>}
          </li>
        ))}
      </ol>
      <p className="mt-1 text-xs text-muted">
        If a model is out of free requests, overloaded or too slow, the next one is asked. Each has its own daily
        limit, which resets at midnight Pacific time.{" "}
        <a
          href="https://aistudio.google.com/rate-limit"
          target="_blank"
          rel="noreferrer noopener"
          className="underline underline-offset-2"
        >
          See your usage
        </a>
      </p>
    </div>
  );
}

export function AiConfigForm({
  currentProvider,
  currentModel,
  hasKey,
  defaultModels,
}: {
  currentProvider: string | null;
  currentModel: string | null;
  hasKey: boolean;
  /** Resolved on the server, where the env overrides are visible. */
  defaultModels: Record<AiProvider, string>;
}) {
  const [provider, setProvider] = useState(currentProvider ?? "anthropic");
  const [model, setModel] = useState(currentModel ?? "");
  const [apiKey, setApiKey] = useState("");
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();

  const save = () =>
    start(async () => {
      await updateAiConfigAction(provider, apiKey, model);
      setApiKey("");
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    });

  const clear = () =>
    start(async () => {
      await clearAiConfigAction();
      setProvider("anthropic");
      setModel("");
      setApiKey("");
    });

  const PROVIDERS = [
    { value: "anthropic", label: "Anthropic (Claude)" },
    { value: "openai", label: "OpenAI (ChatGPT)" },
    { value: "gemini", label: "Google Gemini" },
  ];

  const suggestions = isAiProvider(provider) ? MODEL_SUGGESTIONS[provider] : [];
  const placeholderModel = isAiProvider(provider) ? defaultModels[provider] : "";

  const keyPlaceholder =
    provider === "anthropic"
      ? "sk-ant-…"
      : provider === "openai"
      ? "sk-…"
      : "AIza…";

  return (
    <div className="space-y-3">
      <div>
        <label className="label">AI provider</label>
        <select
          className="input"
          value={provider}
          onChange={(e) => {
            setProvider(e.target.value);
            setModel("");
          }}
        >
          {PROVIDERS.map((p) => (
            <option key={p.value} value={p.value}>{p.label}</option>
          ))}
        </select>
      </div>
      <div>
        <label className="label">
          API key{hasKey && <span className="ml-2 text-xs text-income">Key saved — enter a new one to replace it</span>}
        </label>
        <input
          className="input font-mono text-sm"
          type="password"
          placeholder={keyPlaceholder}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          autoComplete="off"
        />
      </div>
      <div>
        <label className="label">Model</label>
        <input
          className="input font-mono text-sm"
          list="ai-model-suggestions"
          placeholder={placeholderModel}
          value={model}
          onChange={(e) => setModel(e.target.value)}
          autoComplete="off"
          spellCheck={false}
        />
        <datalist id="ai-model-suggestions">
          {suggestions.map((m) => (
            <option key={m.value} value={m.value}>{m.label}</option>
          ))}
        </datalist>
        <p className="mt-1 text-xs text-muted">
          Leave blank to use the default ({placeholderModel}). Any model name your key can access works here.
        </p>
      </div>
      {provider === "gemini" && <ModelOrder models={geminiModelOrder(model.trim() || placeholderModel)} />}
      <div className="flex items-center gap-2">
        <button
          onClick={save}
          disabled={pending || (!apiKey.trim() && !currentProvider)}
          className="btn-primary"
        >
          {saved ? <Check size={16} /> : null}
          {pending ? "Saving…" : saved ? "Saved" : "Save"}
        </button>
        {(currentProvider || hasKey) && (
          <button onClick={clear} disabled={pending} className="btn-ghost text-expense">
            <Trash2 size={14} /> Remove key
          </button>
        )}
      </div>
      <p className="text-xs text-muted">
        Your key is stored only in your own database and never sent to the browser. It is used solely to call the AI provider on your behalf when you use the assistant.
      </p>
    </div>
  );
}
