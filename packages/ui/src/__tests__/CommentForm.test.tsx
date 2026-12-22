// F057 section 0.20: CommentForm's shortcutAction prop (the hint's verb). ASCII only.
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CommentForm } from "../components/CommentForm";
import { WebGameProviders } from "../WebGameApp";
import { makeClient } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const DOT = String.fromCodePoint(0xb7);
const CMD = String.fromCodePoint(0x2318);

function hint(extra: { shortcutAction?: string } = {}) {
  const client = makeClient(null);
  const { container } = render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
      <MemoryRouter>
        <CommentForm inputId="t" label="Comment" submitLabel="Post" value="" onChange={() => {}} onSubmit={() => {}} {...extra} />
      </MemoryRouter>
    </WebGameProviders>,
  );
  return container.querySelector(".pf-comment-form__kbd")!.textContent;
}

describe("CommentForm shortcutAction", () => {
  it("defaults to 'post' (existing forms unchanged)", () => {
    expect([` ${DOT} Ctrl+Enter to post`, ` ${DOT} ${CMD}+Enter to post`]).toContain(hint());
  });

  it("the editor's 'save'", () => {
    expect([` ${DOT} Ctrl+Enter to save`, ` ${DOT} ${CMD}+Enter to save`]).toContain(hint({ shortcutAction: "save" }));
  });
});
