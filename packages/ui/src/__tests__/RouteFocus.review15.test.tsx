import { act, fireEvent, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { Link, Outlet, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Layout } from "../components/Layout";
import { useDocumentTitle } from "../util";
import { currentLocation, makeClient, renderWith } from "./postRender";

/** REVIEW-2026-12-13-15 L1: the canonical-case replace after /browse -> /u/Mia must not announce again. */

function Browse() {
  useDocumentTitle("Browse");
  return (
    <div>
      <h1>Browse</h1>
      <Link to="/u/Mia">Mia</Link>
    </div>
  );
}

type Mode = "same-act" | "deferred" | "before-h1";

/**
 * Like the real ProfilePage: once the (case-insensitive) lookup has loaded, the profile (with its h1) renders under the
 * non-canonical URL and an effect replaces the URL. `deferred` emulates the browser, where React runs passive effects
 * of a non-discrete update in a later task, after the MutationObserver microtask. `before-h1` replaces the URL while
 * the profile is still loading, so the page routine is still pending.
 */
function Shell({ mode }: { mode: Mode }) {
  const { username = "" } = useParams();
  const navigate = useNavigate();
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setLoaded(true), 200);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (username === "mia") return;
    if (mode === "before-h1") {
      const t = setTimeout(() => navigate("/u/mia", { replace: true }), 100);
      return () => clearTimeout(t);
    }
    if (!loaded) return;
    if (mode === "same-act") {
      navigate("/u/mia", { replace: true });
      return;
    }
    const t = setTimeout(() => navigate("/u/mia", { replace: true }), 0);
    return () => clearTimeout(t);
  }, [loaded, username, navigate, mode]);
  useDocumentTitle(loaded ? "Mia (@mia)" : undefined);
  if (!loaded) return <p>Loading profile</p>;
  return (
    <div>
      <h1>Mia</h1>
      <Outlet />
    </div>
  );
}

const tree = (mode: Mode) => (
  <Routes>
    <Route element={<Layout />}>
      <Route path="/browse" element={<Browse />} />
      <Route path="/u/:username" element={<Shell mode={mode} />}>
        <Route index element={<p>Overview</p>} />
      </Route>
    </Route>
  </Routes>
);

const announcer = () => document.getElementById("pf-route-announcer")!;
const h1 = () => document.getElementById("pf-main")!.querySelector("h1");
async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.title = "";
});

describe("canonical-case replace (review 15 L1)", () => {
  for (const mode of ["same-act", "deferred"] as const) {
    it(`after the profile h1 rendered (${mode}): h1 focused, no announcement`, async () => {
      await renderWith(makeClient(null), tree(mode), "/browse");
      const link = screen.getByRole("link", { name: "Mia" });
      link.focus();
      await act(async () => fireEvent.click(link));
      await advance(200); // the profile loads and its h1 renders
      await advance(1); // (deferred) the replace runs
      expect(currentLocation()).toBe("/u/mia");
      expect(document.activeElement).toBe(h1());
      await advance(6000);
      expect(document.activeElement).toBe(h1());
      expect(announcer().textContent).toBe("");
    });
  }

  it("before the h1 rendered: the pending page routine carries on and focuses the h1, no announcement", async () => {
    await renderWith(makeClient(null), tree("before-h1"), "/browse");
    const link = screen.getByRole("link", { name: "Mia" });
    link.focus();
    await act(async () => fireEvent.click(link));
    await advance(100);
    expect(currentLocation()).toBe("/u/mia");
    expect(h1()).toBeNull();
    await advance(100);
    expect(h1()!.textContent).toBe("Mia");
    expect(document.activeElement).toBe(h1());
    await advance(6000);
    expect(document.activeElement).toBe(h1());
    expect(announcer().textContent).toBe("");
  });
});
