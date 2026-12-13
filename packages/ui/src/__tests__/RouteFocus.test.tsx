import { act, fireEvent, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { Link, Navigate, NavLink, Outlet, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Layout } from "../components/Layout";
import { useRouteFocusOptOut } from "../components/RouteFocus";
import { useDocumentTitle } from "../util";
import { currentLocation, makeClient, renderWith } from "./postRender";

const DOT = String.fromCharCode(0xb7);

let gameMounts = 0;

function Home() {
  useDocumentTitle("");
  return (
    <div>
      <h1>Home</h1>
      {[
        ["/static", "Static"],
        ["/slow", "Slow"],
        ["/empty", "Empty"],
        ["/none", "None"],
        ["/field", "Field"],
        ["/optout", "Opt out"],
        ["/?q=1", "Query"],
        ["/games/a", "Game a"],
        ["/browse", "Browse"],
      ].map(([to, label]) => (
        <Link key={to} to={to}>
          {label}
        </Link>
      ))}
    </div>
  );
}

function Static() {
  useDocumentTitle("Static");
  return <h1>Static page</h1>;
}

function Slow() {
  useDocumentTitle("Slow");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), 300);
    return () => clearTimeout(t);
  }, []);
  return ready ? <h1>Slow page</h1> : <p>Loading</p>;
}

function Empty() {
  useDocumentTitle("Empty state");
  return (
    <div className="pf-empty">
      <h2>Something went wrong</h2>
    </div>
  );
}

function None() {
  useDocumentTitle("Nothing here");
  return <p>No heading</p>;
}

function Field() {
  useDocumentTitle("Log in");
  return (
    <div>
      <h1>Log in</h1>
      <input aria-label="Username" autoFocus />
    </div>
  );
}

function OptOut() {
  useDocumentTitle("Opted out");
  useRouteFocusOptOut(true);
  return <h1>Opted out page</h1>;
}

function Game() {
  const { id = "" } = useParams();
  useDocumentTitle(`Game ${id}`);
  useEffect(() => {
    gameMounts++;
  }, []);
  return (
    <div>
      <h1>Game {id}</h1>
      <Link to="/games/b">More like this</Link>
    </div>
  );
}

function Browse() {
  useDocumentTitle("Browse");
  return (
    <div>
      <h1>Browse</h1>
      <Link to="/u/Mia">Mia</Link>
    </div>
  );
}

/**
 * A tiny profile shell, like ProfilePage: a non-canonical username loads for 200 ms, the profile (with its h1) renders
 * under that URL, and then the URL is replaced with the lowercase one. The replace runs one task later, as React runs
 * the passive effects of a non-discrete update in a browser (after the MutationObserver microtask).
 */
function Shell() {
  const { username = "" } = useParams();
  const navigate = useNavigate();
  const canonical = username === username.toLowerCase();
  const [loaded, setLoaded] = useState(canonical);
  useEffect(() => {
    if (loaded) return;
    const t = setTimeout(() => setLoaded(true), 200);
    return () => clearTimeout(t);
  }, [loaded]);
  useEffect(() => {
    if (!loaded || canonical) return;
    const t = setTimeout(() => navigate(`/u/${username.toLowerCase()}`, { replace: true }), 0);
    return () => clearTimeout(t);
  }, [loaded, canonical, username, navigate]);
  if (!loaded) return <p>Loading profile</p>;
  return (
    <div>
      <h1>Mia</h1>
      <nav className="pf-profile-tabs" aria-label="Profile sections">
        <NavLink to="/u/mia" end>
          Overview
        </NavLink>
        <NavLink to="/u/mia/posts">Posts</NavLink>
      </nav>
      <Outlet />
    </div>
  );
}

function Overview() {
  useDocumentTitle("Mia (@mia)");
  return <Link to="/u/mia/posts">See all 12 posts</Link>;
}

function PostsTab() {
  useDocumentTitle(`Posts ${DOT} Mia`);
  return <h2>Posts</h2>;
}

function Outside() {
  const navigate = useNavigate();
  const [modal, setModal] = useState(false);
  return (
    <div>
      <button type="button" onClick={() => navigate(-1)}>
        Back
      </button>
      <button type="button" onClick={() => setModal((m) => !m)}>
        Toggle modal
      </button>
      {modal && <div role="dialog" aria-modal="true" aria-label="Test dialog" />}
    </div>
  );
}

const tree = (
  <>
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={<Home />} />
        <Route path="/start" element={<Navigate to="/static" replace />} />
        <Route path="/static" element={<Static />} />
        <Route path="/slow" element={<Slow />} />
        <Route path="/empty" element={<Empty />} />
        <Route path="/none" element={<None />} />
        <Route path="/field" element={<Field />} />
        <Route path="/optout" element={<OptOut />} />
        <Route path="/games/:id" element={<Game />} />
        <Route path="/browse" element={<Browse />} />
        <Route path="/u/:username" element={<Shell />}>
          <Route index element={<Overview />} />
          <Route path="posts" element={<PostsTab />} />
        </Route>
      </Route>
    </Routes>
    <Outside />
  </>
);

const announcer = () => document.getElementById("pf-route-announcer")!;
const main = () => document.getElementById("pf-main")!;
const h1 = () => main().querySelector("h1");

async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

async function follow(name: string) {
  const link = screen.getByRole("link", { name });
  link.focus();
  await act(async () => fireEvent.click(link));
}

beforeEach(() => {
  gameMounts = 0;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.title = "";
});

describe("Route focus (F048)", () => {
  it("renders the live region last in .pf-app, empty", async () => {
    await renderWith(makeClient(null), tree, "/");
    const p = announcer();
    expect(p.tagName).toBe("P");
    expect(p.className).toBe("pf-sr-only");
    expect(p.getAttribute("role")).toBe("status");
    expect(p.getAttribute("aria-live")).toBe("polite");
    expect(p.getAttribute("aria-atomic")).toBe("true");
    expect(p.parentElement!.classList.contains("pf-app")).toBe(true);
    expect(p.parentElement!.lastElementChild).toBe(p);
    expect(p.textContent).toBe("");
  });

  it("the initial render doesn't move focus or announce", async () => {
    await renderWith(makeClient(null), tree, "/");
    await advance(6000);
    expect(document.activeElement).toBe(document.body);
    expect(announcer().textContent).toBe("");
  });

  it("a startup <Navigate replace> doesn't either", async () => {
    await renderWith(makeClient(null), tree, "/start");
    expect(currentLocation()).toBe("/static");
    await advance(6000);
    expect(document.activeElement).toBe(document.body);
    expect(h1()!.hasAttribute("tabindex")).toBe(false);
    expect(announcer().textContent).toBe("");
  });

  it("a link to a page with a static h1 focuses it (tabindex -1), with no announcement", async () => {
    await renderWith(makeClient(null), tree, "/");
    await follow("Static");
    expect(currentLocation()).toBe("/static");
    expect(document.activeElement).toBe(h1());
    expect(h1()!.textContent).toBe("Static page");
    expect(h1()!.getAttribute("tabindex")).toBe("-1");
    await advance(200);
    expect(announcer().textContent).toBe("");
  });

  it("focus is called with preventScroll", async () => {
    const spy = vi.spyOn(HTMLElement.prototype, "focus");
    await renderWith(makeClient(null), tree, "/");
    await follow("Static");
    const call = spy.mock.calls.at(-1);
    expect(spy.mock.contexts.at(-1)).toBe(h1());
    expect(call?.[0]).toEqual({ preventScroll: true });
  });

  it("an h1 rendered after 300 ms is focused then", async () => {
    await renderWith(makeClient(null), tree, "/");
    await follow("Slow");
    await advance(299);
    expect(h1()).toBeNull();
    expect(document.activeElement).not.toBe(main());
    await advance(1);
    expect(h1()!.textContent).toBe("Slow page");
    expect(document.activeElement).toBe(h1());
    await advance(200);
    expect(announcer().textContent).toBe("");
  });

  it("a keydown during the wait cancels the routine", async () => {
    await renderWith(makeClient(null), tree, "/");
    await follow("Slow");
    await act(async () => fireEvent.keyDown(document.body, { key: "Tab" }));
    await advance(300);
    expect(h1()).not.toBeNull();
    expect(document.activeElement).not.toBe(h1());
    await advance(6000);
    expect(document.activeElement).not.toBe(main());
    expect(announcer().textContent).toBe("");
  });

  it("a pointerdown during the wait cancels the routine", async () => {
    await renderWith(makeClient(null), tree, "/");
    await follow("Slow");
    await act(async () => fireEvent.pointerDown(document.body));
    await advance(6000);
    expect(document.activeElement).not.toBe(h1());
    expect(announcer().textContent).toBe("");
  });

  it("no h1 and a .pf-empty: #pf-main is focused and the title is announced after 100 ms", async () => {
    await renderWith(makeClient(null), tree, "/");
    await follow("Empty");
    expect(document.activeElement).toBe(main());
    expect(announcer().textContent).toBe("");
    await advance(99);
    expect(announcer().textContent).toBe("");
    await advance(1);
    expect(announcer().textContent).toBe("Empty state");
  });

  it("no h1 and no .pf-empty: after 5000 ms #pf-main is focused and the title announced", async () => {
    await renderWith(makeClient(null), tree, "/");
    await follow("None");
    await advance(4999);
    expect(document.activeElement).not.toBe(main());
    await advance(1);
    expect(document.activeElement).toBe(main());
    await advance(100);
    expect(announcer().textContent).toBe("Nothing here");
  });

  it("an autoFocus field keeps focus, and the title is announced", async () => {
    await renderWith(makeClient(null), tree, "/");
    await follow("Field");
    const input = screen.getByRole("textbox", { name: "Username" });
    expect(document.activeElement).toBe(input);
    await advance(100);
    expect(document.activeElement).toBe(input);
    expect(announcer().textContent).toBe("Log in");
    expect(h1()!.hasAttribute("tabindex")).toBe(false);
  });

  it("useRouteFocusOptOut(true): no focus move, and the title is announced", async () => {
    await renderWith(makeClient(null), tree, "/");
    await follow("Opt out");
    expect(document.activeElement).not.toBe(h1());
    await advance(100);
    expect(announcer().textContent).toBe("Opted out");
    expect(document.activeElement).not.toBe(h1());
  });

  it("a query-only navigation does nothing", async () => {
    await renderWith(makeClient(null), tree, "/");
    const link = screen.getByRole("link", { name: "Query" });
    await follow("Query");
    expect(currentLocation()).toBe("/?q=1");
    await advance(6000);
    expect(document.activeElement).toBe(link);
    expect(announcer().textContent).toBe("");
  });

  it("a profile section change keeps focus on the clicked section link and announces", async () => {
    await renderWith(makeClient(null), tree, "/u/mia");
    const posts = screen.getByRole("link", { name: "Posts" });
    await follow("Posts");
    expect(currentLocation()).toBe("/u/mia/posts");
    expect(document.activeElement).toBe(posts);
    expect(posts.getAttribute("aria-current")).toBe("page");
    await advance(100);
    expect(announcer().textContent).toBe(`Posts ${DOT} Mia`);
    // Back to the overview: announced too.
    await follow("Overview");
    expect(announcer().textContent).toBe("");
    await advance(100);
    expect(announcer().textContent).toBe("Mia (@mia)");
  });

  it("a section change from a link that unmounts focuses the current section link", async () => {
    await renderWith(makeClient(null), tree, "/u/mia");
    await follow("See all 12 posts");
    expect(currentLocation()).toBe("/u/mia/posts");
    const current = document.querySelector('nav.pf-profile-tabs a[aria-current="page"]');
    expect(current?.textContent).toBe("Posts");
    expect(document.activeElement).toBe(current);
    await advance(100);
    expect(announcer().textContent).toBe(`Posts ${DOT} Mia`);
  });

  it("/browse -> /u/Mia -> (replace) /u/mia is a page change: the h1 is focused, with no announcement", async () => {
    await renderWith(makeClient(null), tree, "/browse");
    await follow("Mia");
    expect(currentLocation()).toBe("/u/Mia");
    await advance(200);
    // The h1 renders under /u/Mia and is focused before the replace runs.
    expect(currentLocation()).toBe("/u/Mia");
    expect(h1()!.textContent).toBe("Mia");
    expect(document.activeElement).toBe(h1());
    await advance(1);
    expect(currentLocation()).toBe("/u/mia");
    expect(document.activeElement).toBe(h1());
    await advance(6000);
    expect(document.activeElement).toBe(h1());
    expect(announcer().textContent).toBe("");
  });
  it("a same-component navigation remounts the page and focuses the new h1", async () => {
    await renderWith(makeClient(null), tree, "/games/a");
    expect(gameMounts).toBe(1);
    const oldH1 = h1();
    await follow("More like this");
    expect(currentLocation()).toBe("/games/b");
    expect(gameMounts).toBe(2);
    expect(oldH1!.isConnected).toBe(false);
    expect(h1()!.textContent).toBe("Game b");
    expect(document.activeElement).toBe(h1());
  });

  it("an open aria-modal element delays focus until it is removed", async () => {
    await renderWith(makeClient(null), tree, "/");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Toggle modal" })));
    expect(document.querySelector('[aria-modal="true"]')).not.toBeNull();
    await follow("Static");
    expect(document.activeElement).not.toBe(h1());
    await advance(1000);
    expect(document.activeElement).not.toBe(h1());
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Toggle modal" })));
    expect(document.activeElement).toBe(h1());
    await advance(200);
    expect(announcer().textContent).toBe("");
  });

  it("a modal still open at the deadline: announce only", async () => {
    await renderWith(makeClient(null), tree, "/");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Toggle modal" })));
    await follow("Static");
    await advance(5000);
    expect(document.activeElement).not.toBe(main());
    expect(document.activeElement).not.toBe(h1());
    await advance(100);
    expect(announcer().textContent).toBe("Static");
  });

  it("POP (history back) focuses the h1", async () => {
    await renderWith(makeClient(null), tree, "/");
    await follow("Static");
    expect(document.activeElement).toBe(h1());
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Back" })));
    expect(currentLocation()).toBe("/");
    expect(h1()!.textContent).toBe("Home");
    expect(document.activeElement).toBe(h1());
  });

  it("a new navigation cancels the pending routine and announcement", async () => {
    await renderWith(makeClient(null), tree, "/");
    await follow("None");
    await advance(1000);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Back" })));
    expect(currentLocation()).toBe("/");
    expect(document.activeElement).toBe(h1());
    await advance(6000);
    expect(document.activeElement).toBe(h1());
    expect(announcer().textContent).toBe("");
  });
});
