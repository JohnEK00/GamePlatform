// F056 section 0.6: useCopyLink (extracted from CopyLinkButton, whose own tests are unchanged). Kept ASCII-only.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCopyLink } from "../components/useCopyLink";

const realClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, "clipboard", { configurable: true, value });
}

afterEach(() => {
  if (realClipboard) Object.defineProperty(navigator, "clipboard", realClipboard);
  else delete (navigator as { clipboard?: unknown }).clipboard;
  vi.restoreAllMocks();
});

const results: boolean[] = [];

function Harness({ initial = "https://example.test/p/p1" }: { initial?: string }) {
  const [url, setUrl] = useState(initial);
  const { copy, fallback } = useCopyLink(url);
  return (
    <div>
      <button type="button" onClick={() => void copy().then((ok) => results.push(ok))}>
        Copy
      </button>
      <button type="button" onClick={() => setUrl("https://example.test/p/p2")}>
        Other
      </button>
      <div data-testid="slot">{fallback}</div>
    </div>
  );
}

describe("useCopyLink (F056 section 0.6)", () => {
  it("success: writes the URL, resolves true, no fallback", async () => {
    results.length = 0;
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    render(<Harness />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy" })));
    expect(writeText).toHaveBeenCalledWith("https://example.test/p/p1");
    expect(results).toEqual([true]);
    expect(screen.getByTestId("slot").childElementCount).toBe(0);
  });

  it("no clipboard: resolves false and renders the focused, selected 'Copy this link' field; a repeat refocuses it", async () => {
    results.length = 0;
    setClipboard(undefined);
    render(<Harness />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy" })));
    expect(results).toEqual([false]);
    const field = screen.getByRole("textbox", { name: "Copy this link" }) as HTMLInputElement;
    expect(field.readOnly).toBe(true);
    expect(field.value).toBe("https://example.test/p/p1");
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(0);
    expect(field.selectionEnd).toBe(field.value.length);
    expect(field.closest(".pf-copylink__fallback")).not.toBeNull();
    screen.getByRole("button", { name: "Copy" }).focus();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy" })));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Copy this link" }));
  });

  it("a rejected write also shows the field", async () => {
    results.length = 0;
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error("denied")) });
    render(<Harness />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy" })));
    expect(results).toEqual([false]);
    expect(screen.getByRole("textbox", { name: "Copy this link" })).toBeTruthy();
  });

  it("a new URL resets the field", async () => {
    setClipboard(undefined);
    render(<Harness />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy" })));
    expect(screen.queryByRole("textbox", { name: "Copy this link" })).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Other" }));
    expect(screen.queryByRole("textbox", { name: "Copy this link" })).toBeNull();
  });
});
