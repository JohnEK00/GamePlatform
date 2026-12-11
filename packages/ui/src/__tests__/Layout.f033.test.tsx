// F033 0.5: the header search submits to /search and mirrors ?q on /search and /browse.
// Kept ASCII-only: typographic characters are built with String.fromCodePoint.
import { act, fireEvent, screen } from "@testing-library/react";
import { Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Layout } from "../components/Layout";
import { currentLocation, makeClient, renderWith } from "./postRender";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const tree = (
  <Routes>
    <Route element={<Layout />}>
      <Route path="*" element={<p>page</p>} />
    </Route>
  </Routes>
);

const box = () => screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
const submit = async (value: string) => {
  fireEvent.change(box(), { target: { value } });
  await act(async () => fireEvent.submit(box().closest("form")!));
};

describe("Header search (F033)", () => {
  it("attributes: label Search, placeholder, maxLength 100, no autocomplete, enterkeyhint", async () => {
    await renderWith(makeClient(null), tree, "/");
    const input = box();
    expect(input.id).toBe("pf-search-input");
    expect(input.type).toBe("search");
    expect(input.placeholder).toBe(`Search games, people${String.fromCodePoint(0x2026)}`);
    expect(input.maxLength).toBe(100);
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(input.getAttribute("enterkeyhint")).toBe("search");
    expect(input.closest("form")!.getAttribute("role")).toBe("search");
  });

  it("on /search the type is kept, and page and sort are dropped", async () => {
    await renderWith(makeClient(null), tree, "/search?q=a&type=people&page=3");
    expect(box().value).toBe("a");
    await submit("b");
    expect(currentLocation()).toBe("/search?q=b&type=people");
  });

  it("on /search?type=tags&sort=name a blank box keeps the tab only", async () => {
    await renderWith(makeClient(null), tree, "/search?type=tags&sort=name");
    await submit("  ");
    expect(currentLocation()).toBe("/search?type=tags");
  });

  it("elsewhere the type is not carried: /browse?type=people submits to /search?q=", async () => {
    await renderWith(makeClient(null), tree, "/browse?q=x&type=people");
    await submit("dodge");
    expect(currentLocation()).toBe("/search?q=dodge");
  });

  it("a blank box from / goes to /search", async () => {
    await renderWith(makeClient(null), tree, "/");
    await submit("");
    expect(currentLocation()).toBe("/search");
  });

  it("mirrors ?q on /search and /browse; empty on /creators", async () => {
    const first = await renderWith(makeClient(null), tree, "/search?q=mia&type=people");
    expect(box().value).toBe("mia");
    first.unmount();
    const second = await renderWith(makeClient(null), tree, "/browse?q=dodge");
    expect(box().value).toBe("dodge");
    second.unmount();
    await renderWith(makeClient(null), tree, "/creators?q=dodge");
    expect(box().value).toBe("");
  });

  it("clears when leaving /search for another page", async () => {
    await renderWith(makeClient(null), tree, "/search?q=mia");
    expect(box().value).toBe("mia");
    await act(async () => fireEvent.click(screen.getAllByRole("link", { name: "Creators" })[0]));
    expect(currentLocation()).toBe("/creators");
    expect(box().value).toBe("");
  });
});
