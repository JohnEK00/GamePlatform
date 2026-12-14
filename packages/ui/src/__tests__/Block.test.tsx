// F042 sections 0.13 and 0.15: the block store, the reveal provider, the collapse hook and the placeholder. ASCII only.
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import { BlockedItem, BlockRevealProvider, useBlockedCollapse, useBlocks } from "../components/Block";
import { useAuth } from "../context/auth";
import { leoUser, miaUser } from "./postFixtures";
import { renderWith } from "./postRender";
import { blockClient, samRef } from "./blockFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

function StoreProbe() {
  const b = useBlocks();
  const { logout, setUser } = useAuth();
  return (
    <div>
      <p data-testid="state">{`${b.supported}|${b.isBlocked(samRef.id)}|${b.isBlocked("u30")}|${b.isBlocked(miaUser.id)}`}</p>
      <button type="button" onClick={() => b.seed("u30", true)}>
        seed
      </button>
      <button type="button" onClick={() => void b.unblock(samRef)}>
        unblock
      </button>
      <button type="button" onClick={() => setUser(leoUser)}>
        switch
      </button>
      <button type="button" onClick={() => logout()}>
        logout
      </button>
    </div>
  );
}

const state = () => screen.getByTestId("state").textContent;

describe("BlocksProvider (F042 section 0.15)", () => {
  it("loads the ids once per user, seeds, unblocks, switches user and clears on logout", async () => {
    const { client, idsSpy, unblock } = blockClient(miaUser, [samRef.id, miaUser.id]);
    await renderWith(client, <StoreProbe />, "/", miaUser);
    await waitFor(() => expect(state()).toBe("true|true|false|false"));
    expect(idsSpy).toHaveBeenCalledTimes(1);
    // Yourself is never reported blocked, even if the server listed it.
    fireEvent.click(screen.getByRole("button", { name: "seed" }));
    expect(state()).toBe("true|true|true|false");
    expect(idsSpy).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "unblock" }));
    });
    expect(unblock).toHaveBeenCalledWith("sam");
    expect(state()).toBe("true|false|true|false");
    // Another user: everything is reloaded for them.
    idsSpy.mockResolvedValue({ ids: [] });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "switch" }));
    });
    expect(idsSpy).toHaveBeenCalledTimes(2);
    expect(state()).toBe("true|false|false|false");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "logout" }));
    });
    expect(state()).toBe("false|false|false|false");
    expect(idsSpy).toHaveBeenCalledTimes(2);
  });

  it("anonymous: unsupported, nothing loaded", async () => {
    const { client, idsSpy } = blockClient(null, [samRef.id]);
    await renderWith(client, <StoreProbe />);
    expect(state()).toBe("false|false|false|false");
    expect(idsSpy).not.toHaveBeenCalled();
  });

  it("a 404 sets supported false", async () => {
    const { client } = blockClient(miaUser, async () => Promise.reject(new ApiError("not_found", "Not found", 404)));
    await renderWith(client, <StoreProbe />, "/", miaUser);
    expect(state()).toBe("false|false|false|false");
  });

  it("another error keeps it supported, collapses nothing, and is retried on the next unblock", async () => {
    let fail = true;
    const { client, idsSpy } = blockClient(miaUser, async () => (fail ? Promise.reject(new ApiError("internal", "Boom", 500)) : { ids: ["u30"] }));
    await renderWith(client, <StoreProbe />, "/", miaUser);
    expect(state()).toBe("true|false|false|false");
    fail = false;
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "unblock" }));
    });
    expect(idsSpy).toHaveBeenCalledTimes(2);
    expect(state()).toBe("true|false|true|false");
  });
});

function Item({ authorId, username }: { authorId: string; username: string }) {
  const { collapsed, show, focusRef } = useBlockedCollapse(authorId);
  if (collapsed) return <BlockedItem kind="reply" username={username} onShow={show} />;
  return (
    <article ref={focusRef} tabIndex={-1} data-testid={`item-${authorId}`}>
      Real item
    </article>
  );
}

describe("useBlockedCollapse and BlockedItem (F042 section 0.13)", () => {
  it("collapses a blocked author's item; Show reveals it and focuses its root", async () => {
    const { client } = blockClient(miaUser, [samRef.id]);
    await renderWith(
      client,
      <>
        <Item authorId={samRef.id} username="sam" />
        <Item authorId="u8" username="leo" />
        <Item authorId={miaUser.id} username="mia" />
      </>,
      "/",
      miaUser,
    );
    const ph = document.querySelector<HTMLElement>(".pf-blocked-item")!;
    expect(ph.getAttribute("data-kind")).toBe("reply");
    expect(ph.querySelector("p")!.className).toBe("pf-muted pf-small");
    expect(ph.querySelector("p")!.textContent).toBe("Hidden: you blocked @sam.");
    const btn = screen.getByRole("button", { name: "Show reply by @sam" });
    expect(btn.textContent).toBe("Show reply");
    expect(btn.className).toBe("pf-linkbtn");
    expect(btn.getAttribute("type")).toBe("button");
    // Others and your own items are never collapsed.
    expect(screen.getByTestId("item-u8")).toBeTruthy();
    expect(screen.getByTestId(`item-${miaUser.id}`)).toBeTruthy();
    fireEvent.click(btn);
    expect(document.querySelector(".pf-blocked-item")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId(`item-${samRef.id}`));
  });

  it("nothing collapses inside BlockRevealProvider; with userId only that user is revealed", async () => {
    const { client } = blockClient(miaUser, [samRef.id, "u30"]);
    await renderWith(
      client,
      <>
        <BlockRevealProvider>
          <Item authorId={samRef.id} username="sam" />
        </BlockRevealProvider>
        <BlockRevealProvider userId="u30">
          <Item authorId="u30" username="zed" />
          <Item authorId={samRef.id} username="sam" />
        </BlockRevealProvider>
        <BlockRevealProvider enabled={false}>
          <Item authorId="u30" username="zed" />
        </BlockRevealProvider>
      </>,
      "/",
      miaUser,
    );
    expect(screen.getAllByTestId(`item-${samRef.id}`)).toHaveLength(1);
    expect(screen.getAllByTestId("item-u30")).toHaveLength(1);
    expect(Array.from(document.querySelectorAll(".pf-blocked-item p")).map((p) => p.textContent)).toEqual([
      "Hidden: you blocked @sam.",
      "Hidden: you blocked @zed.",
    ]);
  });

  it("nothing collapses while the ids load", async () => {
    let resolve!: (v: { ids: string[] }) => void;
    const { client } = blockClient(miaUser, () => new Promise((r) => (resolve = r)));
    await renderWith(client, <Item authorId={samRef.id} username="sam" />, "/", miaUser);
    expect(screen.getByTestId(`item-${samRef.id}`)).toBeTruthy();
    await act(async () => resolve({ ids: [samRef.id] }));
    expect(screen.getByRole("button", { name: "Show reply by @sam" })).toBeTruthy();
  });

  it("BlockedItem texts per kind", async () => {
    const { client } = blockClient(null);
    await renderWith(
      client,
      <>
        {(["post", "reply", "comment", "screenshot"] as const).map((k) => (
          <BlockedItem key={k} kind={k} username="Sam" onShow={() => {}} />
        ))}
      </>,
    );
    for (const k of ["post", "reply", "comment", "screenshot"]) {
      const b = screen.getByRole("button", { name: `Show ${k} by @Sam` });
      expect(b.textContent).toBe(`Show ${k}`);
      expect(b.closest(".pf-blocked-item")!.getAttribute("data-kind")).toBe(k);
    }
  });
});
