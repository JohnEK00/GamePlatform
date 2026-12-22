// F060: the Studio preview never goes online. ASCII-only.
import { act, render } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiClient } from "../api/client";
import { StudioPreview } from "../studio/StudioPreview";
import type { StudioProject } from "../studio/project";
import { WebGameProviders } from "../WebGameApp";

function post(source: MessageEventSource | null, data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, source }));
  });
}

afterEach(() => vi.restoreAllMocks());

describe("StudioPreview net (F060)", () => {
  it("reports unavailable/studio on ready and to every net-send, without a ticket or a socket", () => {
    const WS = vi.fn();
    vi.stubGlobal("WebSocket", WS);
    const project: StudioProject = {
      manifest: { name: "T", entry: "main.js", width: 320, height: 240, multiplayer: { mode: "coop", maxPlayers: 4 } },
      files: { "main.js": "export default {}" },
    };
    const client = new ApiClient({ baseUrl: "http://api.test" });
    const ticket = vi.spyOn(client, "createNetTicket");
    const utils = render(
      <WebGameProviders config={{ apiBaseUrl: "http://api.test", routerMode: "browser" }} client={client}>
        <MemoryRouter>
          <StudioPreview project={project} runId={1} onLog={() => {}} />
        </MemoryRouter>
      </WebGameProviders>,
    );
    const w = utils.container.querySelector("iframe")!.contentWindow!;
    const spy = vi.spyOn(w, "postMessage");
    const recv = () => spy.mock.calls.map((c) => c[0] as { type?: string; msg?: unknown }).filter((m) => m.type === "webgame:net-recv").map((m) => m.msg);
    post(w, { type: "webgame:ready" });
    expect(recv()).toEqual([{ t: "status", status: "unavailable", reason: "studio" }]);
    post(w, { type: "webgame:net-send", msg: { t: "quick" } });
    post(w, { type: "webgame:net-send", msg: { t: "connect" } });
    expect(recv()).toHaveLength(3);
    expect(recv().every((m) => JSON.stringify(m) === JSON.stringify({ t: "status", status: "unavailable", reason: "studio" }))).toBe(true);
    // Another window's net-send is ignored.
    post(window, { type: "webgame:net-send", msg: { t: "quick" } });
    expect(recv()).toHaveLength(3);
    expect(ticket).not.toHaveBeenCalled();
    expect(WS).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
