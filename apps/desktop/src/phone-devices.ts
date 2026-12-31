import type { Computer } from "@emp/ui";
import { WebSocketTransport } from "@emp/client/ws";

// A phone has no access to the native Tailscale CLI. Resolve a short machine
// name only inside the tailnet the phone is visiting. Never accept an arbitrary
// server URL, port, or pairing code from a link or from local preferences.
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const RECENT = "emp:recent-pcs";

export function phoneDevices(page: URL, direct: boolean) {
  const [self, tail, ts, net, extra] = page.hostname.split(".");
  if (page.protocol !== "https:" || page.port !== (direct ? "8443" : "") ||
    !self || !label.test(self) || !tail || !label.test(tail) || ts !== "ts" || net !== "net" || extra !== undefined) return null;
  const suffix = "." + tail + ".ts.net";
  function computer(input: string): Computer | null {
    const name = input.trim().toLowerCase();
    if (!label.test(name) || (direct ? name !== self : name === self)) return null;
    const dns = name + suffix;
    return { id: dns, name, dns, online: true };
  }
  const currentPC = direct ? computer(self) : null;
  const suggested = !direct && page.hash.startsWith("#pc=") ? computer(page.hash.slice(4)) : null;
  function recent(): Computer[] {
    if (direct) return [];
    try {
      const value: unknown = JSON.parse(localStorage.getItem(RECENT) ?? "[]");
      if (Array.isArray(value)) {
        return value.slice(0, 8).flatMap((name: unknown) => typeof name === "string" ? computer(name) ?? [] : []);
      }
    } catch { /* Storage can be unavailable in private browsing. */ }
    return [];
  }
  function remember(name: string, add: boolean) {
    if (direct || !computer(name)) return;
    const names = new Set([...(add ? [name] : []), ...recent().map((p) => p.name).filter((n) => n !== name)]);
    try { localStorage.setItem(RECENT, JSON.stringify([...names].slice(0, 8))); } catch { /* session only */ }
  }
  return {
    mac: direct ? null : self,
    currentPC, suggested, computer, remember,
    list: async () => recent(),
    macs(hello: { protocolVersion: number; macs?: unknown }): string[] {
      if (!direct || !Array.isArray(hello.macs)) return [];
      return hello.macs.filter((dns: unknown): dns is string => typeof dns === "string" &&
        dns.endsWith(suffix) && dns !== page.hostname && label.test(dns.slice(0, -suffix.length)));
    },
    open(peer: Computer) {
      return async () => {
        const checked = computer(peer.name);
        if (!checked || checked.dns !== peer.dns || checked.id !== peer.id) throw new Error("Invalid Tailscale PC.");
        return WebSocketTransport.open(`wss://${checked.dns}:8443/emp-link`, { openTimeoutMs: 12_000 });
      };
    },
  };
}

export type PhoneDevices = NonNullable<ReturnType<typeof phoneDevices>>;
