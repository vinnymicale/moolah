/**
 * @vitest-environment jsdom
 */

import { useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { ChatPanel } from "@/components/ChatPanel";
import { CommandPalette } from "@/components/CommandPalette";
import { input, person } from "@/lib/retirement-plan/fixtures";
import { ScenarioPanel } from "./ScenarioPanel";

vi.mock("@/actions/retirement-scenarios", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/actions/transactions", () => ({ searchTransactionsAction: vi.fn() }));

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
});

const plan = input({ people: [person()] });
const panel = () => screen.queryByRole("complementary", { name: "Try a scenario" });

/** The app's own overlays, opened after the panel or before it. */
function Page({ overlay, first }: { overlay: "chat" | "palette"; first: "panel" | "overlay" }) {
  const [panelOpen, setPanelOpen] = useState(first === "panel");
  const [overlayOpen, setOverlayOpen] = useState(first === "overlay");
  return (
    <>
      <button onClick={() => { setPanelOpen(true); setOverlayOpen(true); }}>Open both</button>
      {panelOpen && (
        <ScenarioPanel
          plan={plan}
          overrides={{}}
          onChange={() => {}}
          onClose={() => setPanelOpen(false)}
          saved={[]}
          open={null}
          start={0}
          onOpen={() => {}}
          onReset={() => {}}
          canManage={false}
          onSaved={() => {}}
          onApply={() => {}}
        />
      )}
      {overlay === "chat" ? (
        <ChatPanel open={overlayOpen} onClose={() => setOverlayOpen(false)} />
      ) : (
        overlayOpen && <CommandPalette onClose={() => setOverlayOpen(false)} commands={[]} categories={[]} accounts={[]} />
      )}
      <output>{overlayOpen ? "overlay open" : "overlay closed"}</output>
    </>
  );
}

describe("Escape with something open over the scenario panel", () => {
  it.each([
    ["chat", "panel"],
    ["chat", "overlay"],
    ["palette", "panel"],
    ["palette", "overlay"],
  ] as const)("closes the %s first when the %s was opened first", async (overlay, first) => {
    render(<Page overlay={overlay} first={first} />);
    fireEvent.click(screen.getByRole("button", { name: "Open both" }));
    const box = overlay === "chat" ? screen.getAllByRole("textbox").at(-1)! : screen.getByPlaceholderText(/^Jump to a page/);
    // A real key press, so each listener runs with React's updates applied in between.
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(screen.getByText("overlay closed")).toBeTruthy();
    expect(panel()).toBeTruthy();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(panel()).toBeNull();
  });
});
