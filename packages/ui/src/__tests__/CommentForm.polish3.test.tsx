// UI-POLISH-3 section 9.2: CommentForm's submit button is aria-disabled (not disabled) while busy. ASCII only.
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommentForm } from "../components/CommentForm";
import { WebGameProviders } from "../WebGameApp";
import { makeClient } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function wrap(node: ReactNode) {
  return (
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={makeClient(null)}>
      <MemoryRouter>{node}</MemoryRouter>
    </WebGameProviders>
  );
}

const form = (busy: boolean, value: string, onSubmit: (t: string) => void) => (
  <CommentForm inputId="t" label="Comment" submitLabel="Post" value={value} onChange={() => {}} onSubmit={onSubmit} busy={busy} />
);

const submit = () => screen.getByRole("button", { name: "Post" }) as HTMLButtonElement;

describe("CommentForm UI-POLISH-3: busy keeps focus on the submit button", () => {
  it("busy: not disabled, aria-disabled and aria-busy; clicks do nothing; focus stays", () => {
    const onSubmit = vi.fn();
    const r = render(wrap(form(false, "Nice game", onSubmit)));
    submit().focus();
    expect(document.activeElement).toBe(submit());
    r.rerender(wrap(form(true, "Nice game", onSubmit)));
    const b = submit();
    expect(b.disabled).toBe(false);
    expect(b.getAttribute("aria-disabled")).toBe("true");
    expect(b.getAttribute("aria-busy")).toBe("true");
    expect(document.activeElement).toBe(b);
    fireEvent.click(b);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("blank text: disabled (unchanged)", () => {
    render(wrap(form(false, "", vi.fn())));
    expect(submit().disabled).toBe(true);
  });
});
