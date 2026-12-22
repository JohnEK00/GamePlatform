// F055 section 0.8: useSaveToggle (optimistic toggle, toasts, Undo after unmount). ASCII only.
import { act, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client";
import type { Post } from "../api/types";
import { useSaveToggle } from "../components/useSaveToggle";
import { miaUser } from "./postFixtures";
import { currentLocation, makeClient, renderWith } from "./postRender";
import { deferred, kaiRef, socialPost } from "./postReplyFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

const kaiPost = (over: Partial<Post> = {}) => socialPost("p1", { author: kaiRef, ...over });

function Harness({ post, onChange }: { post: Post; onChange?: (p: Post, saved: boolean) => void }) {
  const { saved, toggle } = useSaveToggle(post, { onChange });
  return (
    <div>
      <p data-testid="saved">{String(saved)}</p>
      <button type="button" onClick={() => void toggle(true)}>
        do-save
      </button>
      <button type="button" onClick={() => void toggle(false)}>
        do-unsave
      </button>
    </div>
  );
}

function Host({ post, onChange }: { post: Post; onChange?: (p: Post, saved: boolean) => void }) {
  const [shown, setShown] = useState(true);
  return (
    <>
      {shown && <Harness post={post} onChange={onChange} />}
      <button type="button" onClick={() => setShown(false)}>
        hide
      </button>
    </>
  );
}

const state = () => screen.getByTestId("saved").textContent;
const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};

async function setup(post: Post, url = "/", onChange?: (p: Post, saved: boolean) => void) {
  const client = makeClient(miaUser);
  await renderWith(client, <Host post={post} onChange={onChange} />, url, miaUser);
  return client;
}

describe("useSaveToggle", () => {
  it("starts from post.saved; undefined when the server omits it", async () => {
    await setup(kaiPost({ saved: true }));
    expect(state()).toBe("true");
  });

  it("undefined without saved", async () => {
    await setup(kaiPost());
    expect(state()).toBe("undefined");
  });

  it("optimistic flip, then the server's value, onChange before the toast, View saved posts navigates", async () => {
    const client = makeClient(miaUser);
    const d = deferred<{ saved: boolean }>();
    const save = vi.spyOn(client, "savePost").mockReturnValue(d.promise);
    const calls: string[] = [];
    const onChange = vi.fn((_p: Post, s: boolean) => {
      calls.push(`change:${s}:${screen.queryByText("Post saved") ? "toast" : "none"}`);
    });
    const p = kaiPost({ saved: false });
    await renderWith(client, <Host post={p} onChange={onChange} />, "/feed", miaUser);
    await click("do-save");
    expect(save).toHaveBeenCalledWith("p1");
    expect(state()).toBe("true");
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => d.resolve({ saved: true }));
    expect(state()).toBe("true");
    expect(onChange).toHaveBeenCalledWith(p, true);
    expect(calls).toEqual(["change:true:none"]);
    expect(screen.getByText("Post saved")).toBeTruthy();
    await click("View saved posts");
    expect(currentLocation()).toBe("/me/saved");
  });

  it("no View saved posts action on /me/saved", async () => {
    const client = makeClient(miaUser);
    vi.spyOn(client, "savePost").mockResolvedValue({ saved: true });
    await renderWith(client, <Host post={kaiPost({ saved: false })} />, "/me/saved", miaUser);
    await click("do-save");
    expect(screen.getByText("Post saved")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "View saved posts" })).toBeNull();
  });

  it("failure reverts and shows the error toast with the server's message", async () => {
    const client = makeClient(miaUser);
    vi.spyOn(client, "savePost").mockRejectedValue(new ApiError("validation", "You can save at most 1000 posts", 422));
    const onChange = vi.fn();
    await renderWith(client, <Host post={kaiPost({ saved: false })} onChange={onChange} />, "/", miaUser);
    await click("do-save");
    expect(state()).toBe("false");
    expect(screen.getByText("Couldn't save the post")).toBeTruthy();
    expect(screen.getByText("You can save at most 1000 posts")).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("an unsave failure: the remove error toast", async () => {
    const client = makeClient(miaUser);
    vi.spyOn(client, "unsavePost").mockRejectedValue(new ApiError("rate_limited", "Slow down", 429));
    await renderWith(client, <Host post={kaiPost({ saved: true })} />, "/", miaUser);
    await click("do-unsave");
    expect(state()).toBe("true");
    expect(screen.getByText("Couldn't remove the post from saved posts")).toBeTruthy();
  });

  it("only the newest response is applied", async () => {
    const client = makeClient(miaUser);
    const first = deferred<{ saved: boolean }>();
    const second = deferred<{ saved: boolean }>();
    vi.spyOn(client, "savePost").mockReturnValue(first.promise);
    vi.spyOn(client, "unsavePost").mockReturnValue(second.promise);
    const onChange = vi.fn();
    await renderWith(client, <Host post={kaiPost({ saved: false })} onChange={onChange} />, "/", miaUser);
    await click("do-save");
    await click("do-unsave");
    expect(state()).toBe("false");
    await act(async () => second.resolve({ saved: false }));
    await act(async () => first.resolve({ saved: true }));
    expect(state()).toBe("false");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ id: "p1" }), false);
    expect(screen.queryByText("Post saved")).toBeNull();
  });

  it("unsave: Removed from saved posts with Undo; Undo after unmount saves, calls onChange(post, true), toasts without an action", async () => {
    const client = makeClient(miaUser);
    vi.spyOn(client, "unsavePost").mockResolvedValue({ saved: false });
    const save = vi.spyOn(client, "savePost").mockResolvedValue({ saved: true });
    const onChange = vi.fn();
    const errors = vi.spyOn(console, "error");
    const p = kaiPost({ saved: true });
    await renderWith(client, <Host post={p} onChange={onChange} />, "/feed", miaUser);
    await click("do-unsave");
    expect(onChange).toHaveBeenCalledWith(p, false);
    expect(screen.getByText("Removed from saved posts")).toBeTruthy();
    await click("hide");
    expect(screen.queryByTestId("saved")).toBeNull();
    await click("Undo");
    expect(save).toHaveBeenCalledWith("p1");
    expect(onChange).toHaveBeenLastCalledWith(p, true);
    expect(screen.getByText("Post saved")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "View saved posts" })).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });

  it("Undo failure: the save error toast", async () => {
    const client = makeClient(miaUser);
    vi.spyOn(client, "unsavePost").mockResolvedValue({ saved: false });
    vi.spyOn(client, "savePost").mockRejectedValue(new ApiError("validation", "You can save at most 1000 posts", 422));
    await renderWith(client, <Host post={kaiPost({ saved: true })} />, "/", miaUser);
    await click("do-unsave");
    await click("Undo");
    expect(screen.getByText("Couldn't save the post")).toBeTruthy();
    expect(state()).toBe("false");
  });
});
