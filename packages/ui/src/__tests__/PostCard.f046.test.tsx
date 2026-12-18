// F046 section 0.4: mention links in post bodies. ASCII only.
import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UserRef } from "../api/types";
import { PostCard } from "../components/PostCard";
import { blockClient, samRef } from "./blockFixtures";
import { currentLocation, renderWith } from "./postRender";
import { miaRef, miaUser, post } from "./postFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const kai: UserRef = { id: "u30", username: "Kai", displayName: "Kai", avatarUrl: null };

describe("PostCard F046", () => {
  it("resolved names are in-app links to /u/{username} with the text as typed; unknown names stay text", async () => {
    const { client } = blockClient(null);
    await renderWith(
      client,
      <PostCard post={post("p1", { author: miaRef, body: "Hi @SAM and @nobody, see @kai. https://example.com/@sam", mentions: [samRef, kai] })} />,
    );
    const body = document.querySelector<HTMLElement>("p.pf-post__body")!;
    const mentions = Array.from(body.querySelectorAll<HTMLAnchorElement>("a.pf-mention"));
    expect(mentions.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["@SAM", "/u/sam"],
      ["@kai", "/u/Kai"],
    ]);
    for (const a of mentions) {
      // In-app router links: same tab, no rel, no title or extra name.
      expect(a.hasAttribute("target")).toBe(false);
      expect(a.hasAttribute("rel")).toBe(false);
      expect(a.hasAttribute("title")).toBe(false);
      expect(a.hasAttribute("aria-label")).toBe(false);
    }
    // The URL stays one external link.
    const ext = within(body).getByRole("link", { name: /example\.com/ });
    expect(ext.getAttribute("href")).toBe("https://example.com/@sam");
    expect(ext.getAttribute("target")).toBe("_blank");
    expect(body.textContent).toContain("@nobody");
    expect(within(body).queryByRole("link", { name: "@nobody" })).toBeNull();
    // Text is unchanged overall.
    expect(body.textContent).toBe("Hi @SAM and @nobody, see @kai. https://example.com/@sam (opens in a new tab)");
    fireEvent.click(mentions[0]);
    expect(currentLocation()).toBe("/u/sam");
  });

  it("without mentions (older servers) nothing links but URLs", async () => {
    const { client } = blockClient(null);
    await renderWith(client, <PostCard post={post("p1", { body: "Hi @sam" })} />);
    expect(document.querySelector("a.pf-mention")).toBeNull();
    expect(document.querySelector("p.pf-post__body")!.textContent).toBe("Hi @sam");
  });

  it("a collapsed (blocked) post shows no link until Show", async () => {
    const { client } = blockClient(miaUser, [samRef.id]);
    const mia: UserRef = { ...miaRef };
    await renderWith(client, <PostCard post={post("p1", { author: samRef, body: "Hey @mia", mentions: [mia] })} />, "/", miaUser);
    expect(document.querySelector("a.pf-mention")).toBeNull();
    expect(screen.queryByText("Hey")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show post by @sam" }));
    const link = document.querySelector<HTMLAnchorElement>("a.pf-mention")!;
    expect(link.textContent).toBe("@mia");
    expect(link.getAttribute("href")).toBe("/u/mia");
  });
});
