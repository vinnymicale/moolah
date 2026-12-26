/**
 * @vitest-environment jsdom
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CommandPalette } from "./CommandPalette";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/actions/transactions", () => ({ searchTransactionsAction: vi.fn() }));

afterEach(cleanup);

function open() {
  const onClose = vi.fn();
  render(<CommandPalette onClose={onClose} categories={[]} accounts={[]} />);
  return { onClose, box: screen.getByPlaceholderText(/^Jump to a page/) };
}

describe("CommandPalette", () => {
  it("has the search box focused as soon as it opens", () => {
    const { box } = open();
    expect(document.activeElement).toBe(box);
  });

  it("closes on Escape from the search box, once", () => {
    const { onClose, box } = open();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape when focus has left the search box", () => {
    const { onClose, box } = open();
    box.blur();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
