import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketTransport } from "@emp/client/ws";
import { phoneDevices } from "./phone-devices";

const mac = "https://mac.test.ts.net/";
const pc = "https://studio.test.ts.net:8443/";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("phone device selection", () => {
  it("requires the expected tailnet origin for each page", () => {
    for (const origin of ["http://mac.test.ts.net", "https://mac.test.ts.net.example", "https://test.ts.net",
      "https://mac.test.ts.net:8123", "https://mac.extra.test.ts.net", "https://127.0.0.1"]) {
      expect(phoneDevices(new URL(origin), false)).toBeNull();
    }
    expect(phoneDevices(new URL(pc), false)).toBeNull();
    expect(phoneDevices(new URL(mac), true)).toBeNull();
  });

  it("only accepts short PC names and checks the destination again before dialing", async () => {
    const dial = vi.spyOn(WebSocketTransport, "open").mockRejectedValue(new Error("test dial"));
    const d = phoneDevices(new URL(mac + "#pc=studio"), false)!;
    const suggested = d.suggested!;
    expect(suggested.dns).toBe("studio.test.ts.net");
    for (const name of ["mac", "example.com", "test/pc", "-pc", "a".repeat(64), "pc:123", "@other", "pc#token"]) {
      expect(d.computer(name)).toBeNull();
    }
    expect(phoneDevices(new URL(mac + "#pc=pc%2Fevil"), false)?.suggested).toBeNull();
    await expect(d.open({ ...suggested, dns: "other.test.ts.net" })()).rejects.toThrow("Invalid");
    expect(dial).not.toHaveBeenCalled();
    await expect(d.open(suggested)()).rejects.toThrow("test dial");
    expect(dial).toHaveBeenCalledWith("wss://studio.test.ts.net:8443/emp-link", { openTimeoutMs: 12_000 });
  });

  it("filters remembered names and can forget a PC", async () => {
    let value = '["bad.example", "mac", 0, "studio"]';
    vi.stubGlobal("localStorage", { getItem: () => value, setItem: (_: string, s: string) => { value = s; } });
    const d = phoneDevices(new URL(mac), false)!;
    expect(await d.list()).toEqual([d.computer("studio")]);
    d.remember("laptop", true);
    d.remember("studio", false);
    expect(value).toBe('["laptop"]');
    value = "broken";
    expect(await d.list()).toEqual([]);
  });

  it("uses only this PC on the direct page and filters Mac return links", async () => {
    const d = phoneDevices(new URL(pc + "#pc=other"), true)!;
    expect(d.currentPC?.dns).toBe("studio.test.ts.net");
    expect(d.suggested).toBeNull();
    expect(d.computer("other")).toBeNull();
    expect(await d.list()).toEqual([]);
    expect(d.macs({ protocolVersion: 1, macs: ["mac.test.ts.net", "studio.test.ts.net",
      "mac.other.ts.net", "evil@mac.test.ts.net", "mac:443.test.ts.net", null] })).toEqual(["mac.test.ts.net"]);
  });
});
