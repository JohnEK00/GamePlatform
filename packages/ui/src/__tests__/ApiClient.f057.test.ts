// F057: editComment (method, path, encoding, body) and normalizeComment's new fields. ASCII only.
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { COMMENT_UPDATED_TOAST, normalizeComment, type RawComment } from "../api/comments";

function makeClient(body: unknown) {
  const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
  const client = new ApiClient({ baseUrl: "http://api.test", token: "tok", fetch: fetchMock as unknown as typeof fetch });
  const call = (i = 0) => {
    const [url, init] = fetchMock.mock.calls[i];
    return { url: String(url), method: init?.method ?? "GET", body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body };
  };
  return { client, call };
}

const raw: RawComment = {
  id: "c1",
  gameId: "g1",
  author: { id: "u1", username: "mia", displayName: "Mia", avatarUrl: null },
  body: "Hi",
  createdAt: "2026-12-20T10:00:00.000Z",
};

describe("ApiClient F057", () => {
  it("editComment: PATCH /api/comments/{id}, encoded, with the JSON body", async () => {
    const saved = { ...raw, body: "Fixed", editedAt: "2026-12-20T11:00:00.000Z", canEdit: true };
    const { client, call } = makeClient(saved);
    expect(await client.editComment("c1", { body: "Fixed", baseEditedAt: null })).toEqual(saved);
    await client.editComment("a b/c", { body: "Again", baseEditedAt: "2026-12-20T11:00:00.000Z" });
    expect(call(0)).toEqual({ url: "http://api.test/api/comments/c1", method: "PATCH", body: { body: "Fixed", baseEditedAt: null } });
    expect(call(1)).toEqual({
      url: "http://api.test/api/comments/a%20b%2Fc",
      method: "PATCH",
      body: { body: "Again", baseEditedAt: "2026-12-20T11:00:00.000Z" },
    });
  });
});

describe("normalizeComment F057", () => {
  it("keeps editedAt (a non-empty string, else null) and canEdit (true only when true)", () => {
    expect(normalizeComment(raw)).toMatchObject({ editedAt: null, canEdit: false });
    expect(normalizeComment({ ...raw, editedAt: "2026-12-20T11:00:00.000Z", canEdit: true })).toMatchObject({
      editedAt: "2026-12-20T11:00:00.000Z",
      canEdit: true,
    });
    expect(normalizeComment({ ...raw, editedAt: "" })).toMatchObject({ editedAt: null });
    expect(normalizeComment({ ...raw, editedAt: 5 as unknown as string, canEdit: "yes" as unknown as boolean })).toMatchObject({
      editedAt: null,
      canEdit: false,
    });
  });

  it("the toast text", () => {
    expect(COMMENT_UPDATED_TOAST).toBe("Comment updated");
  });
});
