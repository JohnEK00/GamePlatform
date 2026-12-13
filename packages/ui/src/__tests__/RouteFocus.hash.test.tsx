import { act, render, screen, waitFor } from "@testing-library/react";
import { HashRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Layout } from "../components/Layout";
import { useRouteFocusOptOut } from "../components/RouteFocus";
import { useDocumentTitle } from "../util";
import { WebGameProviders } from "../WebGameApp";
import { makeClient } from "./postRender";

/**
 * F048 section 0.17: the desktop native menu navigates by setting `window.location.hash`. That leaves `history.state`
 * null, so React Router's hash history gives every such location (and the initial one) the key "default". The
 * routine must still run for each of them.
 */

function Page({ title }: { title: string }) {
  useDocumentTitle(title);
  return <h1>{title}</h1>;
}

function OptOutPage() {
  useDocumentTitle("Opted out");
  useRouteFocusOptOut(true);
  return <h1>Opted out</h1>;
}

function KeyProbe() {
  const location = useLocation();
  return <p data-testid="key">{location.key}</p>;
}

function renderHashApp() {
  render(
    <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "hash" }} client={makeClient(null)}>
      <HashRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route path="/" element={<Page title="Home" />} />
            <Route path="/browse" element={<Page title="Browse" />} />
            <Route path="/creators" element={<Page title="Creators" />} />
            <Route path="/optout" element={<OptOutPage />} />
          </Route>
        </Routes>
        <KeyProbe />
      </HashRouter>
    </WebGameProviders>,
  );
}

const announcer = () => document.getElementById("pf-route-announcer")!;
const h1 = () => document.querySelector<HTMLElement>("#pf-main h1");

async function setHash(hash: string, expectH1?: string) {
  await act(async () => {
    window.location.hash = hash;
  });
  if (expectH1) await waitFor(() => expect(h1()?.textContent).toBe(expectH1));
}

beforeEach(() => {
  window.history.replaceState(null, "", "/#/");
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
  document.title = "";
});

describe("Route focus under HashRouter with hash-set navigations (F048, desktop)", () => {
  it("the initial location doesn't move focus", async () => {
    renderHashApp();
    await act(async () => {});
    expect(h1()?.textContent).toBe("Home");
    await act(async () => new Promise((r) => setTimeout(r, 150)));
    expect(document.activeElement).toBe(document.body);
    expect(announcer().textContent).toBe("");
  });

  it("a hash set as the first navigation (key 'default', like the initial one) focuses the new h1", async () => {
    renderHashApp();
    await act(async () => {});
    expect(screen.getByTestId("key").textContent).toBe("default");
    await setHash("/browse", "Browse");
    // No router state on the entry (jsdom reports undefined or null), hence the "default" key.
    expect(window.history.state ?? null).toBeNull();
    expect(screen.getByTestId("key").textContent).toBe("default");
    await waitFor(() => expect(document.activeElement).toBe(h1()));
    expect(h1()!.getAttribute("tabindex")).toBe("-1");
    await act(async () => new Promise((r) => setTimeout(r, 150)));
    expect(announcer().textContent).toBe("");
  });

  it("two hash sets in a row each focus the new page's h1", async () => {
    renderHashApp();
    await act(async () => {});
    await setHash("/browse", "Browse");
    await waitFor(() => expect(document.activeElement).toBe(h1()));
    await setHash("/creators", "Creators");
    expect(screen.getByTestId("key").textContent).toBe("default");
    await waitFor(() => expect(document.activeElement).toBe(h1()));
    expect(h1()!.textContent).toBe("Creators");
    await setHash("/", "Home");
    await waitFor(() => expect(document.activeElement).toBe(h1()));
  });

  it("a hash-set query-only change does nothing", async () => {
    renderHashApp();
    await act(async () => {});
    await setHash("/browse", "Browse");
    await waitFor(() => expect(document.activeElement).toBe(h1()));
    const other = document.createElement("button");
    document.body.appendChild(other);
    other.focus();
    try {
      await setHash("/browse?page=2");
      await waitFor(() => expect(window.location.hash).toBe("#/browse?page=2"));
      await act(async () => new Promise((r) => setTimeout(r, 150)));
      expect(document.activeElement).toBe(other);
      expect(announcer().textContent).toBe("");
    } finally {
      other.remove();
    }
  });

  it("an opt-out page reached by hash sets announces, without moving focus to its h1", async () => {
    renderHashApp();
    await act(async () => {});
    await setHash("/browse", "Browse");
    await waitFor(() => expect(document.activeElement).toBe(h1()));
    await setHash("/optout", "Opted out");
    await waitFor(() => expect(announcer().textContent).toBe("Opted out"));
    expect(document.activeElement).not.toBe(h1());
    // The opt-out belongs to that navigation only: the next hash set focuses the h1 again.
    await setHash("/creators", "Creators");
    await waitFor(() => expect(document.activeElement).toBe(h1()));
  });
});
