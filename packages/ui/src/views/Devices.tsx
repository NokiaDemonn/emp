import { useCallback, useEffect, useRef, useState } from "react";
import { IconChevronRight, IconMonitor, IconRefresh, IconReturn } from "../components/icons";
import type { Computer, DeviceSwitcher } from "../host";
import { useWorkspace } from "../store/context";
import "../styles/devices.css";

type Props = { devices: DeviceSwitcher };

export function DeviceName({ devices }: Props) {
  const setTab = useWorkspace((s) => s.setSidebarTab);
  const active = devices.sessions.find((s) => s.id === devices.current);
  if (!active && !devices.sessions.length) return null;
  return <button className="emp-device-name" title="Switch computers" type="button" onClick={() => setTab("devices")}>
    <span className="emp-device-dot" data-online={!active || active.status === "ready" || undefined} />
    <span className="emp-truncate">{active?.name ?? devices.phone?.mac ?? "This Mac"}</span>
  </button>;
}

function Pair({ peer, devices }: Props & { peer: Computer }) {
  const [value, change] = useState("");
  const [error, report] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const code = value.replace(/[\s-]/g, "").toUpperCase();
  useEffect(() => () => pending.current?.abort(), []);
  return <form className="emp-device-pair" onSubmit={async (event) => {
    event.preventDefault();
    if (busy) return;
    if (!/^[A-Z2-7]{12}$/.test(code)) return report("Enter all 12 characters from EMP Link.");
    const controller = new AbortController();
    pending.current = controller;
    report("");
    setBusy(true);
    try {
      await devices.connect(peer, code, controller.signal);
    } catch (e) {
      if (!controller.signal.aborted) report(e instanceof Error ? e.message : "Couldn’t pair this PC.");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }}>
    <p>Open <strong>EMP Link</strong> on {peer.name} while EMP is running. Press Enter there to share your chats.</p>
    <label>
      {devices.phone ? "Phone code" : "Mac code"}
      <input className="emp-input emp-mono" autoFocus autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false}
        maxLength={18} placeholder="XXXX-XXXX-XXXX" value={value} disabled={busy}
        onChange={(e) => { change(e.target.value.toUpperCase()); report(""); }} />
    </label>
    {error && <p role="alert">{error}</p>}
    <button type="submit" className="emp-button emp-button--primary" disabled={busy || !code}>
      {busy ? "Connecting…" : "Connect to chats"}
    </button>
  </form>;
}

function PhonePCs({ devices, peers, reload }: Props & { peers: Computer[]; reload(): void }) {
  const phone = devices.phone!;
  const [name, setName] = useState(() => devices.sessions.some((s) => s.name === phone.suggested) ? "" : phone.suggested ?? "");
  const [error, report] = useState("");
  const [pairing, pair] = useState<Computer | null>(null);
  const choose = (input: string) => {
    const pc = phone.computer(input);
    if (!pc) return report("Enter just the PC name shown in EMP Link.");
    if (devices.sessions.some((s) => s.id === pc.id)) return report("This PC is already connected above.");
    report("");
    pair(pc);
  };
  if (!phone.mac) return <>
    {phone.macs.length > 0 && <div className="emp-label"><span className="emp-dither" />Mac workspaces</div>}
    {phone.macs.map((dns) => <a key={dns} className="emp-device-row" target="_blank" rel="noopener noreferrer"
      href={`https://${dns}/`}>
      <IconMonitor /><span><strong>{dns.split(".")[0]}</strong><small>Open EMP in a new tab</small></span><IconChevronRight />
    </a>)}
    <p className="emp-device-help">You’re connected directly to the PC. Bookmark this page to use it when your Mac is asleep. Closing EMP Link on Windows ends access.</p>
  </>;
  return <>
    <div className="emp-label"><span className="emp-dither" />Windows PCs</div>
    {pairing ? <>
      <button className="emp-device-row" type="button" aria-expanded="true" onClick={() => pair(null)}>
        <IconMonitor /><span><strong>{pairing.name}</strong></span><span className="emp-device-action">Cancel</span>
      </button>
      <Pair key={pairing.id} peer={pairing} devices={devices} />
    </> : <>
      {peers.map((pc) => <div key={pc.id}>
        <button type="button" className="emp-device-row" onClick={() => choose(pc.name)}>
          <IconMonitor /><span><strong>{pc.name}</strong><small>Recently paired</small></span><span className="emp-device-action">Pair</span>
        </button>
        <div className="emp-device-actions">
          <button type="button" className="emp-link" onClick={() => { phone.forget(pc.name); reload(); }}>Forget name</button>
        </div>
      </div>)}
      <form className="emp-device-pair" onSubmit={(e) => { e.preventDefault(); choose(name); }}>
        <label>Windows PC name
          <input className="emp-input" value={name} maxLength={63} autoComplete="off" autoCorrect="off"
            autoCapitalize="none" spellCheck={false} placeholder="Name shown in EMP Link"
            onChange={(e) => { setName(e.target.value); report(""); }} />
        </label>
        {error && <p role="alert">{error}</p>}
        <button className="emp-button emp-button--primary" disabled={!name.trim()} type="submit">Add PC</button>
      </form>
    </>}
    <p className="emp-device-help">{devices.sessions.length
      ? "Only one phone tab can connect to a PC at a time. Disconnect here before using its direct link."
      : "Use the Phone code from EMP Link. To connect when your Mac is asleep, bookmark the direct link shown on the PC."}</p>
  </>;
}

export function Devices({ devices }: Props) {
  const [peers, setPeers] = useState<Computer[]>([]);
  const [checking, check] = useState(true);
  const [error, report] = useState("");
  const [pair, choose] = useState("");
  const [confirm, ask] = useState("");
  const [screenError, setScreenError] = useState("");
  const [opening, setOpening] = useState("");
  const screen = (id: string) => devices.viewScreen && (
    <button type="button" className="emp-link" disabled={!!opening}
      title="Watch or control the PC in EMP Screen. Approve sharing on Windows."
      onClick={async () => {
        setOpening(id);
        setScreenError("");
        try { await devices.viewScreen?.(id); }
        catch (e) { setScreenError(e instanceof Error ? e.message : String(e)); }
        finally { setOpening(""); }
      }}>
      {opening === id ? "Opening…" : "View screen"}
    </button>
  );
  const setTab = useWorkspace((s) => s.setSidebarTab);
  const setDrawer = useWorkspace((s) => s.setDrawerOpen);
  const generation = useRef(0);
  const load = useCallback(async () => {
    const seq = ++generation.current;
    try {
      const result = await devices.list();
      if (seq === generation.current) { setPeers(result); report(""); }
    } catch (e) {
      if (seq === generation.current) report(String(e instanceof Error ? e.message : e));
    } finally {
      if (seq === generation.current) check(false);
    }
  }, [devices.list]);
  // Reload recent names when a viewer disconnects while this panel is open.
  const phoneSessions = devices.phone ? devices.sessions.length : null;
  useEffect(() => {
    void load();
    const timer = phoneSessions === null ? setInterval(() => void load(), 20_000) : undefined;
    return () => { generation.current++; clearInterval(timer); };
  }, [load, phoneSessions]);
  const available = peers.filter((p) => !devices.sessions.some((s) => s.id === p.id));
  const go = (id: string | null) => {
    setTab("threads");
    setDrawer(false);
    devices.select(id);
  };
  return <section className="emp-linked-devices" aria-label="Connected devices">
    <div className="emp-label">
      <span className="emp-dither" aria-hidden="true" />Connected devices
      <span className="emp-row__spacer" />
      {!devices.phone && <button type="button" className="emp-icon-button" title="Refresh devices" aria-label="Refresh devices"
        disabled={checking} onClick={() => { check(true); void load(); }}><IconRefresh /></button>}
    </div>
    {devices.phone?.mac !== null && <button type="button" className="emp-device-row" aria-current={devices.current === null || undefined} onClick={() => go(null)}>
      <IconMonitor /><span><strong>{devices.phone?.mac ?? "This Mac"}</strong><small>{devices.phone ? "Mac workspace" : "Local workspace"}</small></span>
      {devices.current === null ? <span className="emp-device-current">Current</span> : <IconReturn />}
    </button>}
    {screenError && <p role="alert">{screenError}</p>}
    {devices.sessions.map((s) => <div key={s.id} className="emp-device-session">
      <button type="button" className="emp-device-row" aria-current={devices.current === s.id || undefined} onClick={() => go(s.id)}>
        <IconMonitor /><span><strong>{s.name}</strong><small><span className="emp-device-dot" data-online={s.status === "ready" || undefined} />
          {s.status === "ready" ? "Windows · Connected" : s.status === "error" ? "Pair again" : "Reconnecting…"}</small></span>
        <IconChevronRight />
      </button>
      {confirm === s.id ? <div className="emp-device-confirm">
        <p>Disconnect and clear unsent drafts on this device? Work on the PC will keep running.</p>
        <button type="button" className="emp-button emp-button--small" onClick={() => ask("")}>Cancel</button>
        <button type="button" className="emp-button emp-button--small" onClick={() => { ask(""); devices.disconnect(s.id); }}>Disconnect</button>
      </div> : <div className="emp-device-actions">
        <button type="button" className="emp-link" onClick={() => go(s.id)}>View chats</button>
        {screen(s.id)}
        <button type="button" className="emp-link" onClick={() => ask(s.id)}>Disconnect</button>
      </div>}
      {devices.phone?.mac && <a className="emp-device-row" target="_blank" rel="noopener noreferrer" href={`https://${s.dns}:8443/`}>
        <IconMonitor /><span><strong>Direct phone link</strong><small>Bookmark for when your Mac is asleep</small></span><IconChevronRight />
      </a>}
    </div>)}
    {devices.phone ? <PhonePCs devices={devices} peers={available} reload={() => void load()} /> : <>
      <div className="emp-label"><span className="emp-dither" aria-hidden="true" />On Tailscale</div>
      {error && <p role="alert">{error}</p>}
      {checking && !peers.length && <p role="status">Looking for Windows PCs…</p>}
      {available.map((p) => <div key={p.id}>
        <button type="button" className="emp-device-row" disabled={!p.online} aria-expanded={pair === p.id}
          onClick={() => choose(pair === p.id ? "" : p.id)}>
          <IconMonitor /><span><strong>{p.name}</strong><small><span className="emp-device-dot" data-online={p.online || undefined} />
            Windows · {p.online ? "Online" : "Offline"}</small></span>
          {p.online && <span className="emp-device-action">{pair === p.id ? "Cancel" : "Pair"}</span>}
        </button>
        {devices.viewScreen && p.online && <div className="emp-device-actions">{screen(p.id)}</div>}
        {pair === p.id && p.online && <Pair peer={p} devices={devices} />}
      </div>)}
      {!checking && !error && !available.length && <p>{devices.sessions.length ? "No other Windows PCs found." : "Sign in to Tailscale on your PC with the same account, then refresh."}</p>}
      {!!peers.length && <p className="emp-device-help">Pair to see PC chats. Sending messages requires agent support on Windows. Close EMP Link to stop chat access. Close EMP Screen to stop viewing and control.</p>}
    </>}
  </section>;
}
