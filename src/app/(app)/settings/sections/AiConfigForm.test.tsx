/**
 * @vitest-environment jsdom
 */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("@/actions/settings", () => ({ updateAiConfigAction: vi.fn(), clearAiConfigAction: vi.fn() }));

import { AiConfigForm } from "./AiConfigForm";

const show = (provider: string) =>
  render(
    <AiConfigForm
      currentProvider={provider}
      currentModel={null}
      hasKey
      defaultModels={{ anthropic: "claude", openai: "gpt", gemini: "gemini-4-hydrogen" }}
    />,
  );
const order = () =>
  within(screen.getByRole("list", { name: "Order models are used" })).getAllByRole("listitem").map((li) => li.textContent);

it("lists the Gemini models in the order they're asked", () => {
  show("gemini");
  expect(order()).toEqual([
    "1gemini-4-hydrogenFirst choice",
    "2gemini-helium",
    "3gemini-3.8-flash",
    "4gemini-3.6-flash",
    "5gemini-3-flash-preview",
    "6gemini-3.5-flash-liteLast resort",
  ]);
});

it("moves a typed model to the front without repeating it", () => {
  show("gemini");
  fireEvent.change(screen.getByPlaceholderText("gemini-4-hydrogen"), { target: { value: "gemini-3.8-flash" } });
  expect(order()).toHaveLength(6);
  expect(order()[0]).toContain("gemini-3.8-flash");
  expect(order()[1]).toContain("gemini-4-hydrogen");
});

it("shows no list for providers without fallbacks", () => {
  show("anthropic");
  expect(screen.queryByRole("list", { name: "Order models are used" })).toBeNull();
});
