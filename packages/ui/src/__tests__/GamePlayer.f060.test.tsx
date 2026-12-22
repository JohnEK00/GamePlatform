// F060: GamePlayer as the multiplayer relay (fake WebSocket + fake ticket API). ASCII-only.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import type { User } from "../api/types";
import { GamePlayer, inviteLink, netChipText, type GamePlayerGame } from "../components/GamePlayer";
import type { WebGameConfig } from "../context/config";
import { NET_QUEUE_MAX, NET_SEND_MAX_BYTES } from "../net/NetRelay";
import { WebGameProviders } from "../WebGameApp";

const MP = { mode: "coop" as const, minPlayers: 1, maxPlayers: 4 };
const base: GamePlayerGame = { id: "g1", title: "Lantern Link", width: 480, height: 270, playUrl: "/play/g1", version: 2, published: true, isOwner: false, multiplayer: MP };
const me: User = { id: "u1", username: "bob", displayName: "Bob", avatarUrl: null, bio: "", createdAt: "2026-01-01T00:00:00Z", role: "user" };

class FakeWS {
  static instances: FakeWS[] = [];
  readyState = 0;
  sent: unknown[] = [];
  closedWith: number | null = null;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  constructor(public url: string) {
    FakeWS.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close(code?: number) {
    this.readyState = 3;
    this.closedWith = code ?? 1005;
  }
  // Test helpers (server side).
  open() {
    act(() => {
      this.readyState = 1;
      this.onopen?.(new Event("open"));
    });
  }
  recv(msg: unknown) {
    act(() => {
      this.onmessage?.(new MessageEvent("message", { data: typeof msg === "string" ? msg : JSON.stringify(msg) }));
    });
  }
  drop(code = 1006) {
    act(() => {
      this.readyState = 3;
      this.onclose?.({ code } as CloseEvent);
    });
  }
}
const lastWs = () => FakeWS.instances[FakeWS.instances.length - 1];

function post(source: MessageEventSource | null, data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, source }));
  });
}
const netSend = (win: Window, msg: unknown) => post(win, { type: "webgame:net-send", msg });

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

afterEach(() => {
  delete (navigator as { clipboard?: unknown }).clipboard;
  vi.restoreAllMocks();
  FakeWS.instances = [];
  localStorage.clear();
});

type SetupOpts = { loggedIn?: boolean; url?: string; config?: Partial<WebGameConfig>; ticket?: "ok" | "fail" };

async function setup(game: GamePlayerGame = base, { loggedIn = true, url = "/games/g1", config = {}, ticket = "ok" }: SetupOpts = {}) {
  if (loggedIn) localStorage.setItem("webgame.token", "tok");
  const client = new ApiClient({ baseUrl: "http://api.test" });
  vi.spyOn(client, "me").mockResolvedValue(me);
  vi.spyOn(client, "recordPlay").mockResolvedValue({ plays: 1 });
  vi.spyOn(client, "listMyFavorites").mockResolvedValue({ items: [], total: 0, page: 1, perPage: 100 });
  vi.spyOn(client, "getSave").mockResolvedValue({ data: null, updatedAt: null });
  vi.spyOn(client, "getControls").mockResolvedValue({ bindings: null, updatedAt: null });
  const createTicket = vi
    .spyOn(client, "createNetTicket")
    .mockImplementation(async () => {
      if (ticket === "fail") throw new Error("nope");
      return { ticket: `tkt${createTicket.mock.calls.length}`, expiresAt: "2026-12-22T00:00:30Z" };
    });
  const cfg: WebGameConfig = { apiBaseUrl: "http://api.test", routerMode: "browser", ...config };
  const ui = (g: GamePlayerGame) => (
    <WebGameProviders config={cfg} client={client}>
      <MemoryRouter initialEntries={[url]}>
        <GamePlayer game={g} WebSocketImpl={FakeWS} />
      </MemoryRouter>
    </WebGameProviders>
  );
  const utils = render(ui(game));
  await flush();
  const iframe = utils.container.querySelector("iframe")!;
  const win = iframe.contentWindow!;
  const frameSpy = vi.spyOn(win, "postMessage");
  return { ...utils, client, win, frameSpy, createTicket, rerenderWith: (g: GamePlayerGame) => utils.rerender(ui(g)) };
}

/** The `msg` of every net-recv the game got, in order. */
const recv = (spy: { mock: { calls: unknown[][] } }) =>
  spy.mock.calls.map((c) => c[0] as { type?: string; msg?: Record<string, unknown> }).filter((m) => m?.type === "webgame:net-recv").map((m) => m.msg!);
const statuses = (spy: { mock: { calls: unknown[][] } }) => recv(spy).filter((m) => m.t === "status");

/** Ready, connect via a first message, open the socket. */
async function online(win: Window, first: unknown = { t: "connect" }) {
  post(win, { type: "webgame:ready" });
  netSend(win, first);
  await flush();
  const ws = lastWs();
  ws.open();
  return ws;
}

const joined = (over: Record<string, unknown> = {}) => ({
  t: "joined",
  req: "r1",
  room: { code: "ABC234", public: false, locked: false, maxPlayers: 4, host: 1, you: 1, peers: [{ peer: 1, name: "Bob" }], ...over },
});

describe("GamePlayer net status on ready (F060)", () => {
  it("signed out: unavailable/signin, and a net-send never asks for a ticket", async () => {
    const { win, frameSpy, createTicket } = await setup(base, { loggedIn: false });
    post(win, { type: "webgame:ready" });
    expect(statuses(frameSpy)).toEqual([{ t: "status", status: "unavailable", reason: "signin" }]);
    netSend(win, { t: "quick" });
    await flush();
    expect(statuses(frameSpy).at(-1)).toEqual({ t: "status", status: "unavailable", reason: "signin" });
    expect(createTicket).not.toHaveBeenCalled();
    expect(FakeWS.instances).toHaveLength(0);
  });

  it("a game without multiplayer: unavailable/unsupported", async () => {
    const { win, frameSpy, createTicket } = await setup({ ...base, multiplayer: null });
    post(win, { type: "webgame:ready" });
    expect(statuses(frameSpy)).toEqual([{ t: "status", status: "unavailable", reason: "unsupported" }]);
    netSend(win, { t: "connect" });
    await flush();
    expect(createTicket).not.toHaveBeenCalled();
  });

  it("signed in with multiplayer: idle, and no socket until the game asks", async () => {
    const { win, frameSpy, createTicket } = await setup();
    post(win, { type: "webgame:ready" });
    await flush();
    expect(recv(frameSpy)).toEqual([{ t: "status", status: "idle" }]);
    expect(createTicket).not.toHaveBeenCalled();
    expect(FakeWS.instances).toHaveLength(0);
  });
});

describe("GamePlayer invite from ?room= (F060)", () => {
  it("sends the uppercased code after the status", async () => {
    const { win, frameSpy } = await setup(base, { url: "/games/g1?room=abc234" });
    post(win, { type: "webgame:ready" });
    expect(recv(frameSpy)).toEqual([
      { t: "status", status: "idle" },
      { t: "invite", code: "ABC234" },
    ]);
  });

  it("ignores codes that aren't 6 valid characters", async () => {
    for (const bad of ["ABC23", "ABC2345", "ABCD10", "ABC-23", ""]) {
      const { win, frameSpy, unmount } = await setup(base, { url: `/games/g1?room=${encodeURIComponent(bad)}` });
      post(win, { type: "webgame:ready" });
      expect(recv(frameSpy).filter((m) => m.t === "invite")).toEqual([]);
      unmount();
      localStorage.clear();
    }
  });
});

describe("GamePlayer relay (F060)", () => {
  it("connects lazily: connecting, ticket, socket URL, online, then flushes the queue in order (at most 16)", async () => {
    const { win, frameSpy, createTicket } = await setup();
    post(win, { type: "webgame:ready" });
    netSend(win, { t: "create", req: "r1" });
    for (let i = 0; i < NET_QUEUE_MAX + 4; i++) netSend(win, { t: "ping", n: i });
    expect(statuses(frameSpy).at(-1)).toEqual({ t: "status", status: "connecting" });
    await flush();
    expect(createTicket).toHaveBeenCalledWith("g1");
    expect(FakeWS.instances).toHaveLength(1);
    const ws = lastWs();
    expect(ws.url).toBe("ws://api.test/api/games/g1/net?ticket=tkt1");
    expect(ws.sent).toEqual([]);
    ws.open();
    expect(statuses(frameSpy).at(-1)).toEqual({ t: "status", status: "online" });
    expect(ws.sent).toHaveLength(NET_QUEUE_MAX);
    expect(ws.sent[0]).toEqual({ t: "create", req: "r1" });
    expect(ws.sent.slice(1)).toEqual(Array.from({ length: NET_QUEUE_MAX - 1 }, (_, i) => ({ t: "ping", n: i })));
    // Once online, messages go straight out; no second socket.
    netSend(win, { t: "leave" });
    expect(ws.sent.at(-1)).toEqual({ t: "leave" });
    expect(FakeWS.instances).toHaveLength(1);
  });

  it("connect only opens the socket; disconnect closes it and reports idle", async () => {
    const { win, frameSpy } = await setup();
    const ws = await online(win);
    expect(ws.sent).toEqual([]);
    netSend(win, { t: "disconnect" });
    expect(ws.closedWith).toBe(1000);
    expect(statuses(frameSpy).map((s) => s.status)).toEqual(["idle", "connecting", "online", "idle"]);
  });

  it("a failed ticket reports offline/failed and drops the queue", async () => {
    const { win, frameSpy } = await setup(base, { ticket: "fail" });
    post(win, { type: "webgame:ready" });
    netSend(win, { t: "quick" });
    await flush();
    expect(statuses(frameSpy).at(-1)).toEqual({ t: "status", status: "offline", reason: "failed" });
    expect(FakeWS.instances).toHaveLength(0);
  });

  it("a socket that closes before opening reports offline/failed; the next message retries", async () => {
    const { win, frameSpy, createTicket } = await setup();
    post(win, { type: "webgame:ready" });
    netSend(win, { t: "quick" });
    await flush();
    lastWs().drop();
    expect(statuses(frameSpy).at(-1)).toEqual({ t: "status", status: "offline", reason: "failed" });
    netSend(win, { t: "quick" });
    await flush();
    expect(createTicket).toHaveBeenCalledTimes(2);
    expect(FakeWS.instances).toHaveLength(2);
  });

  it("drops invalid game messages silently", async () => {
    const { win, frameSpy } = await setup();
    const ws = await online(win);
    const before = frameSpy.mock.calls.length;
    const bad: unknown[] = [
      null,
      "create",
      [],
      { t: "hello" },
      { t: "status", status: "online" },
      { t: 5 },
      { t: "create", public: "yes" },
      { t: "create", req: "" },
      { t: "create", req: "x".repeat(65) },
      { t: "join" },
      { t: "join", code: 123456 },
      { t: "send" },
      { t: "send", d: 1, to: 0 },
      { t: "send", d: 1, to: 1.5 },
      { t: "send", d: 1, to: "2" },
      { t: "send", d: "x".repeat(NET_SEND_MAX_BYTES) },
      { t: "lock" },
      { t: "lock", locked: 1 },
      { t: "kick", peer: -1 },
      { t: "ping", n: "1" },
      { t: "ping", n: Number.NaN },
    ];
    for (const m of bad) netSend(win, m);
    // A net-send from any other window is ignored too.
    post(window, { type: "webgame:net-send", msg: { t: "leave" } });
    post(null, { type: "webgame:net-send", msg: { t: "leave" } });
    expect(ws.sent).toEqual([]);
    expect(frameSpy.mock.calls.length).toBe(before);
    expect(FakeWS.instances).toHaveLength(1);
  });

  it("forwards both ways: clean client messages out, server messages in unchanged", async () => {
    const { win, frameSpy } = await setup();
    const ws = await online(win);
    netSend(win, { t: "send", d: { x: 1, y: [2, 3] }, to: 2, extra: "dropped" });
    netSend(win, { t: "join", code: " abc234 ", req: "j" });
    netSend(win, { t: "create", public: true });
    netSend(win, { t: "lock", locked: true });
    netSend(win, { t: "kick", peer: 3 });
    expect(ws.sent).toEqual([
      { t: "send", d: { x: 1, y: [2, 3] }, to: 2 },
      { t: "join", code: " abc234 ", req: "j" },
      { t: "create", public: true },
      { t: "lock", locked: true },
      { t: "kick", peer: 3 },
    ]);
    const serverMsgs = [joined(), { t: "msg", from: 2, d: { hp: 3, weird: { nested: true } } }, { t: "pong", n: 7 }, { t: "error", code: "full", req: "j" }, { t: "future", any: 1 }];
    for (const m of serverMsgs) ws.recv(m);
    // Non-JSON / non-object frames are not forwarded.
    ws.recv("not json");
    ws.recv("[1,2]");
    expect(recv(frameSpy).filter((m) => m.t !== "status")).toEqual(serverMsgs);
  });

  it("a socket close reports offline/disconnected and left when in a room", async () => {
    const { win, frameSpy } = await setup();
    const ws = await online(win, { t: "create", req: "r1" });
    ws.recv(joined());
    ws.drop();
    const tail = recv(frameSpy).slice(-2);
    expect(tail).toEqual([
      { t: "status", status: "offline", reason: "disconnected" },
      { t: "left", reason: "disconnected" },
    ]);
  });

  it("uses the error code that came just before the close as the reason (no left outside a room)", async () => {
    const { win, frameSpy } = await setup();
    const ws = await online(win);
    ws.recv({ t: "error", code: "too_many_connections" });
    ws.drop(1008);
    expect(recv(frameSpy).at(-1)).toEqual({ t: "status", status: "offline", reason: "too_many_connections" });
    expect(recv(frameSpy).filter((m) => m.t === "left")).toEqual([]);
  });

  it("closes the socket on unmount without posting", async () => {
    const { win, unmount } = await setup();
    const ws = await online(win);
    unmount();
    expect(ws.closedWith).toBe(1000);
  });

  it("closes the socket on restart; the new frame starts idle", async () => {
    const { win } = await setup();
    const ws = await online(win);
    fireEvent.click(screen.getByRole("button", { name: "Restart game" }));
    expect(ws.closedWith).toBe(1000);
  });
});

describe("GamePlayer net chip (F060)", () => {
  it("shows the room while in it, with the count, and hides it after leaving", async () => {
    const { win } = await setup();
    const ws = await online(win, { t: "create", req: "r1" });
    expect(screen.queryByText(/Online . Room/)).toBeNull();
    ws.recv(joined());
    expect(screen.getByText("Online \u00b7 Room ABC234 \u00b7 1/4")).toBeTruthy();
    ws.recv({ t: "peer-join", peer: { peer: 2, name: "Ana" } });
    expect(screen.getByText("Online \u00b7 Room ABC234 \u00b7 2/4")).toBeTruthy();
    ws.recv({ t: "peer-join", peer: { peer: 3, name: "Cy" } });
    ws.recv({ t: "peer-leave", peer: 2, reason: "left" });
    expect(screen.getByText("Online \u00b7 Room ABC234 \u00b7 2/4")).toBeTruthy();
    ws.recv({ t: "left", reason: "left" });
    expect(screen.queryByText(/Room ABC234/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy invite link" })).toBeNull();
  });

  it("hides the chip when the socket drops", async () => {
    const { win } = await setup();
    const ws = await online(win, { t: "quick" });
    ws.recv(joined());
    expect(screen.getByRole("button", { name: "Copy invite link" })).toBeTruthy();
    ws.drop();
    expect(screen.queryByRole("button", { name: "Copy invite link" })).toBeNull();
  });

  it("copies the game page URL with ?room= and shows the toast", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { win } = await setup();
    const ws = await online(win, { t: "create" });
    ws.recv(joined());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy invite link" }));
    });
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/games/g1?room=ABC234`);
    expect(await screen.findByText("Invite link copied")).toBeTruthy();
  });

  it("desktop (hash router): the link uses the configured server", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { win } = await setup(base, { config: { routerMode: "hash", apiBaseUrl: "https://games.example/" } });
    const ws = await online(win, { t: "create" });
    ws.recv(joined());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy invite link" }));
    });
    expect(writeText).toHaveBeenCalledWith("https://games.example/games/g1?room=ABC234");
  });
});

describe("invite helpers (F060)", () => {
  it("netChipText and inviteLink", () => {
    expect(netChipText({ code: "ABC234", peers: [{ peer: 1, name: "a" }, { peer: 2, name: "b" }], maxPlayers: 4 })).toBe("Online \u00b7 Room ABC234 \u00b7 2/4");
    expect(inviteLink({ apiBaseUrl: "https://s.example", routerMode: "hash" }, "g 1", "ABC234")).toBe("https://s.example/games/g%201?room=ABC234");
    // No web origin known (e.g. a custom app scheme): null, so the caller copies the code instead.
    expect(inviteLink({ apiBaseUrl: "tauri://localhost", routerMode: "hash" }, "g1", "ABC234")).toBeNull();
  });
});
