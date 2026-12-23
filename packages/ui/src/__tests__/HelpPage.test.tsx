import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HELP_TOPIC_IDS } from "../nav";
import { HELP_TOPICS, HelpPage } from "../pages/HelpPage";
import { WebGameProviders } from "../WebGameApp";
import { currentLocation, LocationProbe, makeClient } from "./postRender";

let scrollSpy: ReturnType<typeof vi.fn>;
/** F056 section 0.10: the More actions glyph (U+22EF) named in the Help answers. */
const MORE = String.fromCodePoint(0x22ef);

beforeEach(() => {
  scrollSpy = vi.fn();
  Element.prototype.scrollIntoView = scrollSpy as unknown as Element["scrollIntoView"];
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

function Back() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => navigate(-1)}>
      Back
    </button>
  );
}

async function setup(url = "/help") {
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={makeClient(null)}>
      <MemoryRouter initialEntries={["/start", url]} initialIndex={1}>
        <HelpPage />
        <LocationProbe />
        <Back />
      </MemoryRouter>
    </WebGameProviders>,
  );
  await act(async () => {});
}

const reducedMotion = (reduce: boolean) =>
  vi.stubGlobal(
    "matchMedia",
    vi.fn((q: string) => ({ matches: q === "(prefers-reduced-motion: reduce)" ? reduce : false, media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  );

describe("HelpPage (F037)", () => {
  it("h1, description, document title", async () => {
    await setup();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Help");
    expect(screen.getByText("Answers to common questions about playing, making and sharing games.")).toBeTruthy();
    expect(document.title).toBe("Help · Pixelforge Arcade");
    expect(document.querySelector(".pf-container.pf-page.pf-narrow.pf-help")).not.toBeNull();
  });

  it("ten h2s in HELP_TOPICS order with ids and tabIndex -1", async () => {
    await setup();
    expect(HELP_TOPICS.map((t) => t.id)).toEqual([...HELP_TOPIC_IDS]);
    const h2s = screen.getAllByRole("heading", { level: 2 });
    expect(h2s.map((h) => [h.id, h.textContent])).toEqual([
      ["help-account", "Accounts and profiles"],
      ["help-playing", "Playing games"],
      ["help-controls", "Controls and gamepads"],
      ["help-saves", "Saves and progress"],
      ["help-uploading", "Making and uploading games"],
      ["help-screenshots", "Screenshots"],
      ["help-collections", "Collections"],
      ["help-posts", "Posts, comments and notifications"],
      ["help-reporting", "Reporting and safety"],
      ["help-desktop", "The desktop app"],
    ]);
    for (const h of h2s) {
      expect(h.getAttribute("tabindex")).toBe("-1");
      expect(h.closest("section")!.getAttribute("aria-labelledby")).toBe(h.id);
    }
  });

  // F042b (F040 spec section 0.14) changed both answers.
  it("F042: the two block entries close the reporting topic, verbatim", async () => {
    await setup();
    const section = document.querySelector<HTMLElement>('section[aria-labelledby="help-reporting"]')!;
    const text = section.textContent!;
    const how = `Open their profile and choose Block, or choose Block in the More actions menu (${MORE}) on one of their posts, replies or comments. You can see and unblock everyone you've blocked in Settings ${String.fromCharCode(0x2192)} Blocked users.`;
    const what =
      "You stop following each other, and neither of you can follow, reply to, heart or comment on the other's posts, replies, comments and games. Their posts, replies, comments and collections are hidden from you (you can still choose Show), and you won't get notifications from them. They aren't notified. Blocking doesn't remove anything they already posted; report it if it breaks the rules.";
    expect(within(section).getByText(how)).toBeTruthy();
    expect(within(section).getByText(what)).toBeTruthy();
    expect(text.indexOf("How do I block someone?")).toBeLessThan(text.indexOf(how));
    expect(text.indexOf(how)).toBeLessThan(text.indexOf("What happens when I block someone?"));
    expect(text.indexOf("What happens when I block someone?")).toBeLessThan(text.indexOf(what));
  });

  // F040 section 0.14 appends two entries after it, and F053 section 0.16 inserts one right after it, so it is now
  // the fourth from last.
  it("F046: the mentions entry follows How do I control notifications?, verbatim", async () => {
    await setup();
    const section = document.querySelector<HTMLElement>('section[aria-labelledby="help-posts"]')!;
    const answer =
      "Type @ and the start of a username in a post, reply or comment, then choose a person from the list. They get a notification unless they've turned off Mentions of me in Settings, and the name links to their profile. Only the first 5 people you mention in each post, reply or comment are linked and notified. People who blocked you, or whom you blocked, aren't notified and aren't suggested.";
    const qs = Array.from(section.querySelectorAll("h3")).map((h) => h.textContent);
    // F055 section 0.12 appends one more entry, and F054 section 0.12 inserts one right after it, so these are now -7..-4.
    expect(qs.slice(-7, -4)).toEqual(["How do I control notifications?", "How do @mentions work?", "How do #tags work in posts?"]);
    expect(within(section).getByText(answer)).toBeTruthy();
  });

  it("F054: the #tags entry follows the mentions entry directly, verbatim", async () => {
    await setup();
    const section = document.querySelector<HTMLElement>('section[aria-labelledby="help-posts"]')!;
    const hs = Array.from(section.querySelectorAll("h3"));
    const q = "How do #tags work in posts?";
    const at = hs.findIndex((h) => h.textContent === q);
    expect(at).toBeGreaterThan(0);
    expect(hs[at - 1].textContent).toBe("How do @mentions work?");
    expect(hs[at + 1].textContent).toBe("Can I edit a post, reply or comment?");
    expect(hs[at].nextElementSibling!.textContent).toBe(
      "Type # and a word in a post or reply, like #puzzle, and it links to that tag's page. Posts with #tags are listed under Posts on the tag's page, newest first; replies aren't listed. A tag has 2 to 24 letters, digits, hyphens or underscores, with at least one letter. Only the first 5 different #tags in each post or reply are linked. While you type, game tags that match are suggested. On a tag's page, Post with #tag opens your composer with the tag already typed. Follow a tag on its page to see new posts and games with it in your feed; Settings lists the tags you follow.",
    );
  });

  it("F053/F057: the edit entry follows the mentions entry (and F054's #tags entry), verbatim", async () => {
    await setup();
    const section = document.querySelector<HTMLElement>('section[aria-labelledby="help-posts"]')!;
    const hs = Array.from(section.querySelectorAll("h3"));
    const q = "Can I edit a post, reply or comment?";
    const at = hs.findIndex((h) => h.textContent === q);
    expect(at).toBeGreaterThan(1);
    expect(hs[at - 2].textContent).toBe("How do @mentions work?");
    expect(hs[at - 1].textContent).toBe("How do #tags work in posts?");
    expect(hs[at + 1].textContent).toBe("How do I stop notifications from one post?");
    expect(hs[at].nextElementSibling!.textContent).toBe(
      `Yes, for 24 hours after posting. Open the More actions menu (${MORE}) on your post, reply or comment and choose Edit. You can change the text, and the descriptions of a post's images. Edited items show Edited. To change a post's images or what's attached, delete it and post it again. A comment can't be edited while comments are turned off for the game or its thread is locked. If you mention someone new, they get a notification; if you remove a mention they haven't seen yet, it disappears from their notifications.`,
    );
  });

  it("F055: the saved posts entry closes the posts topic, verbatim", async () => {
    await setup();
    const section = document.querySelector<HTMLElement>('section[aria-labelledby="help-posts"]')!;
    const hs = Array.from(section.querySelectorAll("h3"));
    const last = hs[hs.length - 1];
    expect(last.textContent).toBe("How do I save a post for later?");
    expect(hs[hs.length - 2].textContent).toBe("Can I heart a reply?");
    expect(last.nextElementSibling!.textContent).toBe(
      `Open the More actions menu (${MORE}) on a post and choose Save post. Find your saved posts under Saved posts in your account menu, newest first. Only you can see them, and the author isn't told. Choose Unsave post to remove one. You can save up to 1,000 posts.`,
    );
  });

  it("F051 section 0.8: the screenshot share entry, verbatim, after How do I take a screenshot?", async () => {
    await setup();
    const section = document.querySelector<HTMLElement>('section[aria-labelledby="help-screenshots"]')!;
    const hs = Array.from(section.querySelectorAll("h3"));
    expect(hs.map((h) => h.textContent)).toEqual(["How do I take a screenshot?", "Can I share a screenshot in a post?"]);
    expect(hs[1].nextElementSibling!.textContent).toBe(
      "Yes. Open one of your screenshots and choose Share as a post, or choose From screenshots in the post composer. Its caption becomes the image description, which you can change before posting. The post gets a copy: deleting the screenshot later doesn't change the post.",
    );
  });

  it("F040: the post mute and reply heart entries come before the saved posts entry, verbatim and in order", async () => {
    await setup();
    const section = document.querySelector<HTMLElement>('section[aria-labelledby="help-posts"]')!;
    const hs = Array.from(section.querySelectorAll("h3"));
    const mute = "How do I stop notifications from one post?";
    const heart = "Can I heart a reply?";
    expect(hs.slice(-3, -1).map((h) => h.textContent)).toEqual([mute, heart]);
    const answerOf = (q: string) => hs.find((h) => h.textContent === q)!.nextElementSibling!.textContent;
    expect(answerOf(mute)).toBe(
      `Open the post and choose Mute post in its More actions menu (${MORE}), or choose Mute this post on one of its notifications. You won't get notifications about replies, hearts or mentions in that post. Unmute it the same way, or in Settings under Notifications, Muted.`,
    );
    expect(answerOf(heart)).toBe(
      "Yes. Press the heart under any reply that isn't yours. The person who wrote it gets a notification unless they've turned off Hearts on my posts.",
    );
  });

  it("questions per topic", async () => {
    await setup();
    const qs = (id: string) => Array.from(document.querySelectorAll(`section[aria-labelledby="help-${id}"] h3`)).map((h) => h.textContent);
    expect(qs("account")).toEqual(["Do I need an account to play?", "How do I change my name, bio, avatar or banner?", "Can people see my profile?"]);
    expect(qs("playing")).toEqual([
      "How do I find games?",
      "Can other people see what I searched for?",
      "Where are the games I played?",
      "What are leaderboards?",
    ]);
    expect(qs("controls")).toEqual(["How do I see or change a game's controls?", "My gamepad doesn't work."]);
    expect(qs("saves")).toEqual(["Are my saves kept?"]);
    expect(qs("uploading")).toEqual(["How do I make a game?", "What can I upload?", "How do I update a game?"]);
    // F051 section 0.8: the share entry follows the screenshot entry.
    expect(qs("screenshots")).toEqual(["How do I take a screenshot?", "Can I share a screenshot in a post?"]);
    expect(qs("collections")).toEqual(["What are collections?"]);
    expect(qs("posts")).toEqual([
      "Who sees my posts?",
      "Can I keep a post at the top of my profile?",
      "Can I add images to a post?",
      "Is an unfinished post kept?",
      "What shows when I share a link?",
      "How do I control notifications?",
      // F046 section 0.13.
      "How do @mentions work?",
      // F054 section 0.12.
      "How do #tags work in posts?",
      // F053 section 0.16 (F057 section 0.24 wording).
      "Can I edit a post, reply or comment?",
      // F040 section 0.14.
      "How do I stop notifications from one post?",
      "Can I heart a reply?",
      // F055 section 0.12.
      "How do I save a post for later?",
    ]);
    // F042 section 0.16: the two block entries after the existing ones.
    expect(qs("reporting")).toEqual([
      "How do I report something?",
      "Is it safe to play games here?",
      "How do I block someone?",
      "What happens when I block someone?",
    ]);
    expect(qs("desktop")).toEqual(["What does the desktop app add?", "How do I connect to a different server?"]);
  });

  it("F036/F045: the pinned post answer and the tag page sentence", async () => {
    await setup();
    const answer = (topic: string, q: string) => {
      const h = Array.from(document.querySelectorAll(`section[aria-labelledby="help-${topic}"] h3`)).find((x) => x.textContent === q)!;
      return h.nextElementSibling!.textContent!.replace(/\s+/g, " ").trim();
    };
    expect(answer("posts", "Can I keep a post at the top of my profile?")).toBe(
      `Yes. In the Posts section of your profile, open the More actions menu (${MORE}) on one of your posts and choose Pin to profile. It shows first on your profile with a Pinned label until you unpin it. You can pin one post at a time.`,
    );
    // F056 section 0.10: Report on posts, replies and comments is in the More actions menu.
    expect(answer("reporting", "How do I report something?")).toBe(
      `Use Report on the game, screenshot, collection or profile, or in the More actions menu (${MORE}) of a post, reply or comment. Reports are private: only moderators see them, and they review every one.`,
    );
    // F041: the link preview entry (directly after the pinned post one until F038 put its two entries between them).
    expect(answer("posts", "What shows when I share a link?")).toBe(
      "Links to games, profiles, posts, public collections and tags show a preview card in chat apps and social sites, with a title, a short description and an image. Links to unpublished games and private collections show only the site name, like any other Pixelforge Arcade link.",
    );
    expect(answer("playing", "How do I find games?").endsWith(
      "lists the people who make them. Select a tag on a game page or in Search to see every game with that tag and the collections that feature them.",
    )).toBe(true);
  });

  it("F038: the images and drafts entries, in order, directly after the pinned post one", async () => {
    await setup();
    const hs = Array.from(document.querySelectorAll(`section[aria-labelledby="help-posts"] h3`));
    const qs = hs.map((h) => h.textContent);
    const at = qs.indexOf("Can I keep a post at the top of my profile?");
    expect(qs.slice(at + 1, at + 3)).toEqual(["Can I add images to a post?", "Is an unfinished post kept?"]);
    const answer = (q: string) => hs.find((h) => h.textContent === q)!.nextElementSibling!.textContent!.replace(/\s+/g, " ").trim();
    expect(answer("Can I add images to a post?")).toBe(
      "Yes, up to 4 PNG, JPEG or WebP images per post, each up to 2 MB. Choose Add images in the composer, or paste an image into the text field. Add a description to each image so people using screen readers know what it shows. Images are re-encoded, and metadata such as location is removed.",
    );
    expect(answer("Is an unfinished post kept?")).toBe(
      "Yes. The text and the attached game or collection are kept on this device until you post or discard them. Images aren't kept, so add them again when you come back. Logging out removes the draft.",
    );
  });

  it("TOC links point at /help?topic={id}", async () => {
    await setup();
    const toc = screen.getByRole("navigation", { name: "Help topics" });
    expect(Array.from(toc.querySelectorAll("a")).map((a) => [a.textContent, a.getAttribute("href")])).toEqual(
      HELP_TOPICS.map((t) => [t.title, `/help?topic=${t.id}`]),
    );
  });

  it("every link named in the answers", async () => {
    await setup();
    const inTopic = (id: string) => Array.from(document.querySelectorAll(`section[aria-labelledby="help-${id}"] a`)).map((a) => [a.textContent, a.getAttribute("href")]);
    expect(inTopic("account")).toEqual([
      ["Settings", "/settings"],
      ["Your profile", "/me"],
    ]);
    expect(inTopic("playing")).toEqual([
      ["Search", "/search"],
      ["Browse", "/browse"],
      ["Creators", "/creators"],
      ["Play history", "/me/history"],
    ]);
    // F043: the play history entry and the posts answer.
    expect(document.querySelector('section[aria-labelledby="help-playing"]')!.textContent).toContain(
      "When you're signed in, the games you play appear under Continue playing on the home page and in Play history. Only you can see them, and you can remove a game or clear the list there.",
    );
    expect(document.querySelector('section[aria-labelledby="help-posts"]')!.textContent).toContain(
      "Posts are public on your profile and appear in your followers' feeds. A post about a game or a collection also appears on that game's or collection's page.",
    );
    // F033: the answer text and the privacy entry.
    const playing = document.querySelector('section[aria-labelledby="help-playing"]')!;
    expect(playing.textContent).toContain(
      "Use Search to find games, people, collections and tags, or Browse to filter by tag and sort, or check the shelves on the home page. Creators lists the people who make them.",
    );
    expect(playing.textContent).toContain("No. Recent searches are kept only in this browser, and you can clear them on the Search page.");
    expect(inTopic("uploading")).toEqual([
      ["the Studio", "/studio"],
      ["the creator docs", "/docs"],
      ["Upload it", "/upload"],
    ]);
    expect(inTopic("posts")).toEqual([["Settings", "/settings"]]);
    for (const id of ["controls", "saves", "screenshots", "collections", "reporting", "desktop"]) expect(inTopic(id)).toEqual([]);
    const last = screen.getByText(/^Still stuck\?/);
    expect(within(last).getByRole("link", { name: "Report a problem" }).getAttribute("href")).toBe("/help?topic=reporting");
  });

  it("?topic=reporting focuses the heading after the timer and scrolls smoothly", async () => {
    reducedMotion(false);
    await setup("/help?topic=reporting");
    const h = document.getElementById("help-reporting")!;
    await waitFor(() => expect(document.activeElement).toBe(h));
    expect(scrollSpy).toHaveBeenCalledWith({ block: "start", behavior: "smooth" });
    expect(scrollSpy.mock.contexts[0]).toBe(h);
  });

  it("?topic= under reduced motion scrolls with behavior auto", async () => {
    reducedMotion(true);
    await setup("/help?topic=controls");
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("help-controls")));
    expect(scrollSpy).toHaveBeenCalledWith({ block: "start", behavior: "auto" });
  });

  it("the jump waits for a timer (not synchronous on mount)", async () => {
    vi.useFakeTimers();
    try {
      render(
        <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={makeClient(null)}>
          <MemoryRouter initialEntries={["/help?topic=saves"]}>
            <HelpPage />
          </MemoryRouter>
        </WebGameProviders>,
      );
      expect(document.activeElement).not.toBe(document.getElementById("help-saves"));
      act(() => {
        vi.advanceTimersByTime(0);
      });
      expect(document.activeElement).toBe(document.getElementById("help-saves"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("unknown topics are ignored", async () => {
    await setup("/help?topic=nope");
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    expect(scrollSpy).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });

  it("hostile topic values do nothing", async () => {
    await setup(`/help?topic=${encodeURIComponent('a"],[x')}`);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    expect(scrollSpy).not.toHaveBeenCalled();
  });

  it("clicking a TOC link replaces the URL and moves focus", async () => {
    await setup();
    const toc = screen.getByRole("navigation", { name: "Help topics" });
    await act(async () => fireEvent.click(within(toc).getByRole("link", { name: "Screenshots" })));
    expect(currentLocation()).toBe("/help?topic=screenshots");
    await waitFor(() => expect(document.activeElement).toBe(document.getElementById("help-screenshots")));
    // Replace, not push: Back goes to the page before /help.
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Back" })));
    expect(currentLocation()).toBe("/start");
  });
});
