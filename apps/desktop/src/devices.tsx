import { EmpClient, EmpRpcError, type TransportFactory } from "@emp/client";
import { createDemoFixture, MockServer } from "@emp/client/mock";
import { WebSocketTransport } from "@emp/client/ws";
import { EmpWorkspace, type EmpWorkspaceProps, type Computer, type DeviceSwitcher, type EmpHost } from "@emp/ui";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { PhonePair } from "./pair";
import type { PhoneDevices } from "./phone-devices";

interface Session {
  macs: string[];
  peer: Computer;
  client: EmpWorkspaceProps["client"];
  host: EmpHost;
  stop(): void;
}

// A disconnected PC must never receive a queued action after reconnect.
function linkedClient(client: EmpClient): EmpWorkspaceProps["client"] {
  return {
    get status() { return client.status; },
    reconnect: () => client.reconnect(),
    on: client.on.bind(client),
    onStateChange: client.onStateChange.bind(client),
    request(method, ...args) {
      if (client.status.state !== "ready") return Promise.reject(new Error("The PC is disconnected."));
      return client.request(method, ...args).catch((e: unknown) => {
        if ((method === "threads.start" || method === "threads.send") && e instanceof EmpRpcError && e.message.includes("unavailable on Windows")) {
          throw new Error("This Windows build can show chat history. Sending messages requires agent support on the PC.");
        }
        throw e;
      });
    },
  };
}

function remoteHost(base: EmpHost, peer: Computer): EmpHost {
  // The PC's paths, draft choices and pending edits must never target this Mac.
  const prefs = new Map<string, unknown>([["ui.setupComplete", true]]);
  return {
    kind: base.kind, theme: base.theme, windowControls: base.windowControls,
    remoteName: peer.name,
    clipboard: base.clipboard, download: base.download, openExternal: base.openExternal,
    notificationPermission: () => "denied",
    notify: () => {},
    prefs: {
      async get(key) {
        if (key === "ui.settings" && !prefs.has(key)) {
          const local = await base.prefs.get(key) as Record<string, unknown> | undefined;
          if (local) return { accent: local.accent, background: local.background, sidebarSide: local.sidebarSide, sidebarScale: local.sidebarScale };
        }
        return prefs.get(key);
      },
      async set(key, value) { prefs.set(key, value); },
    },
  };
}

function demo() {
  const fixture = createDemoFixture();
  for (const t of fixture.threads) t.title = "PC · " + t.title;
  const server = new MockServer({ fixture, token: "ABCD2345EFGH", latencyMs: 35 });
  return {
    list: async (): Promise<Computer[]> => [
      { id: "pc", name: "studio-pc", dns: "studio-pc.example.ts.net", online: true },
      { id: "offline", name: "office-pc", dns: "office-pc.example.ts.net", online: false },
    ],
    open: server.factory,
  };
}

const listNative = () => invoke<Computer[]>("emp_computers");

function network(peer: Computer): TransportFactory {
  return async () => {
    const verified = (await listNative()).some((p) => p.id === peer.id && p.dns === peer.dns && p.online);
    if (!verified) throw new Error("Check Tailscale on both computers.");
    return WebSocketTransport.open(`wss://${peer.dns}:8443/emp-link`, { openTimeoutMs: 12_000 });
  };
}

// Keep stores subscribed while switching. Only the visible workspace mounts
// its views, native panels, shortcuts and window controls.
export function DeviceWorkspaces({ local, host, mock, phone }: {
  local: EmpClient | null; host: EmpHost; mock: boolean; phone?: PhoneDevices;
}) {
  const [sample] = useState(() => mock ? demo() : null);
  const list = phone?.list ?? sample?.list ?? listNative;
  const [active, select] = useState<string | null>(null);
  const sessions = useRef(new Map<string, Session>());
  const pending = useRef<EmpClient | null>(null);
  const [, redraw] = useState(0);
  const update = useCallback(() => redraw((n) => n + 1), []);
  useEffect(() => () => {
    pending.current?.dispose();
    pending.current = null;
    for (const entry of sessions.current.values()) entry.stop();
    sessions.current.clear();
  }, []);

  const devices: DeviceSwitcher = {
    list,
    phone: phone && {
      mac: phone.mac,
      macs: active ? sessions.current.get(active)?.macs ?? [] : [],
      computer: phone.computer,
      suggested: phone.suggested?.name,
      forget: (name) => phone.remember(name, false),
    },
    sessions: [...sessions.current.values()].map(({ peer, client }) => ({ ...peer, status: client.status.state })),
    current: active,
    viewScreen: phone ? undefined : async (id) => {
      if (sample) throw new Error("Screen sharing is available in the Mac app.");
      await invoke("emp_view_screen", { id });
    },
    select,
    disconnect(id) {
      sessions.current.get(id)?.stop();
      sessions.current.delete(id);
      if (active === id) select(null);
      update();
    },
    async connect(peer, code, signal) {
      if (signal.aborted || pending.current) throw new Error("A connection is already in progress.");
      const client = new EmpClient(sample?.open ?? phone?.open(peer) ?? network(peer), {
        token: code, client: { kind: phone ? "web" : "desktop", version: "0.1.0" },
        reconnect: { initialDelayMs: 1000, maxDelayMs: 15_000 },
      });
      pending.current = client;
      const cancel = () => client.dispose();
      signal.addEventListener("abort", cancel);
      // A failed first dial goes back to the form. Once paired, let
      // EmpClient restore the subscription after sleep or a dropped link.
      const off = client.onStateChange((state) => {
        if (state.state === "closed" && state.retryAt) cancel();
      });
      let macs: string[] = [];
      try {
        const hello = await client.connect();
        if (signal.aborted || pending.current !== client) return cancel();
        macs = phone?.macs(hello) ?? [];
        phone?.remember(peer.name, true);
      } catch (e) {
        cancel();
        throw new Error(e instanceof EmpRpcError ? e.message : "Can’t reach EMP Link. Keep it open on the PC and check Tailscale on both computers.");
      } finally {
        off();
        signal.removeEventListener("abort", cancel);
        if (pending.current === client) pending.current = null;
      }
      const unsubscribe = client.onStateChange(update);
      sessions.current.set(peer.id, {
        macs, peer, client: linkedClient(client), host: remoteHost(host, peer),
        stop() { unsubscribe(); client.dispose(); },
      });
      select(peer.id);
      update();
    },
  };
  const pc = phone?.currentPC;
  if (pc && !active) return <PhonePair name={pc.name} pair={(code, signal) => devices.connect(pc, code, signal)} />;
  return <>
    {local && <EmpWorkspace client={local} host={host} devices={devices} inactive={active !== null} />}
    {[...sessions.current.values()].map(({ peer, client, host: remote }) =>
      <EmpWorkspace key={peer.id} client={client} host={remote} devices={devices} inactive={active !== peer.id} />)}
  </>;
}
