import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { EmpHost, DeviceSwitcher } from "./host";
import { WorkspaceProvider, useHost, useWorkspace } from "./store/context";
import { settingsAttrs, settingsStyle, visible } from "./store/settings";
import { createWorkspaceStore, type WorkspaceClient } from "./store/workspace";
import { PreviewSplit } from "./preview/PreviewSplit";
import { Agents } from "./views/Agents";
import { ImportDoctor } from "./views/ImportDoctor";
import { Welcome } from "./views/Welcome";
import { NewThread } from "./views/NewThread";
import { Notes } from "./views/Notes";
import { Projects } from "./views/Projects";
import { LayoutEditor } from "./views/LayoutEditor";
import { MemoryNotice } from "./components/SharedMemory";
import { ThreadEditorDialog } from "./components/ThreadDialog";
import { SettingsOverlay } from "./views/Settings";
import { Sidebar } from "./views/Sidebar";
import { StatusBar } from "./views/StatusBar";
import { TabBar } from "./views/TabBar";
import { Schedules } from "./views/Schedules";
import { Servers } from "./views/Servers";
import { SukiPanel } from "./views/SukiPanel";
import { Terminals } from "./views/Terminals";
import { ThreadView } from "./views/ThreadView";
import { WindowRail, dragWindow } from "./views/WindowRail";
import { CompactRoot, useCompact } from "./components/PhoneSheet";
import { SukiOrbProvider } from "./components/SukiOrb";
import "./styles/fonts.css";
import "./styles/tokens.css";
import "./styles/workspace.css";
import "./styles/window.css";
import "./styles/phone.css";

/** Below this width (px) the workspace uses the phone layout. */
const COMPACT_BELOW = 720;

export interface EmpWorkspaceProps {
  /** A connected (or connecting) client. The workspace never disposes it; its owner does. */
  client: WorkspaceClient;
  host: EmpHost;
  className?: string;
  devices?: DeviceSwitcher;
  inactive?: boolean;
}

/** Keep only `--emp-*` overrides; hosts must not restyle anything else through the theme. */
function themeStyle(vars: Record<string, string>): Record<string, string> {
  const style: Record<string, string> = {};
  for (const [k, v] of Object.entries(vars)) if (k.startsWith("--emp-")) style[k] = v;
  return style;
}

/**
 * The whole EMP UI. Fills its container (the host sizes it), keeps all state in a
 * per-instance store, and releases every subscription on unmount.
 */
export function EmpWorkspace({ client, host, className, devices, inactive }: EmpWorkspaceProps) {
  const [store] = useState(() => createWorkspaceStore(client, host));
  const [theme, setTheme] = useState(() => themeStyle(host.theme.get()));
  const idPrefix = useId();

  useEffect(() => store.getState().start(), [store]);
  const initialPC = useRef(!host.remoteName && devices?.phone?.suggested);
  useEffect(() => {
    if (initialPC.current) {
      store.getState().setSidebarTab("devices");
      store.getState().setDrawerOpen(true);
      initialPC.current = false;
    }
  }, [store]);
  useEffect(() => {
    if (inactive) {
      store.getState().setDrawerOpen(false);
      if (store.getState().sidebarTab === "devices") store.getState().setSidebarTab("threads");
    }
  }, [inactive, store]);

  useEffect(() => {
    setTheme(themeStyle(host.theme.get()));
    return host.theme.subscribe((vars) => setTheme(themeStyle(vars)));
  }, [host]);

  useEffect(() => {
    if (!host.registerCommand) return;
    const s = store.getState();
    const disposables = [
      host.registerCommand({ id: "emp.focusSearch", title: "EMP: Search threads", keybinding: "Mod+K", run: () => s.focusSearch() }),
      host.registerCommand({ id: "emp.importNow", title: "EMP: Import now", run: () => void s.runImport() }),
      host.registerCommand({ id: "emp.suki", title: "EMP: Ask Suki", keybinding: "Mod+/", run: () => store.getState().setSukiOpen(!store.getState().suki.open) }),
      host.registerCommand({ id: "emp.newThread", title: "EMP: New thread", keybinding: "Mod+N", run: () => s.setNewThreadOpen(true) }),
    ];
    if (!host.remoteName) disposables.push(host.registerCommand({
      id: "emp.notes", title: "EMP: Notes", keybinding: "Mod+Shift+N", run: () => s.showSection("notes"),
    }));
    if (host.preview) disposables.push(host.registerCommand({
      id: "emp.preview", title: "EMP: Toggle preview", keybinding: "Mod+Shift+P", run: () => {
        const state = store.getState();
        if (state.previews[state.activeTab]) state.closePreview();
        else state.openPreview();
      },
    }));
    return () => {
      for (const d of disposables) d.dispose();
    };
  }, [host, store]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Terminals get every key, including ⌘K.
    if (e.target instanceof Element && e.target.closest(".xterm")) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (e.currentTarget.hasAttribute("data-compact")) store.getState().setDrawerOpen(true);
      store.getState().setSidebarTab("threads");
      store.getState().focusSearch();
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      store.getState().setNewThreadOpen(true);
    }
    const s = store.getState();
    if (!host.remoteName && (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "n") {
      e.preventDefault();
      s.showSection("notes");
    }
    if (host.preview && (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "p") {
      e.preventDefault();
      if (s.previews[s.activeTab]) s.closePreview();
      else s.openPreview();
    }
    // ⌘/ opens Suki over the current page (Amp's Puck binding).
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key === "/") {
      e.preventDefault();
      s.setSukiOpen(!s.suki.open);
    }
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key === ",") {
      e.preventDefault();
      if (s.settingsPage) s.closeSettings();
      else s.openSettings();
    }
    // ⌘⇧\ toggles the layout editor (Hermes's binding).
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === "Backslash") {
      e.preventDefault();
      s.setLayoutEditing(!s.layoutEditing);
    }
    if (e.key === "Escape" && !e.defaultPrevented) {
      if (s.settingsPage) {
        e.preventDefault();
        s.closeSettings();
      } else if (s.layoutEditing) {
        e.preventDefault();
        s.setLayoutEditing(false);
      }
    }
  };

  if (inactive) return null;
  return (
    <WorkspaceProvider store={store} host={host} client={client}>
      <Root devices={devices} inactive={inactive} className={className} hostKind={host.kind} theme={theme} idPrefix={idPrefix} onKeyDown={onKeyDown} />
    </WorkspaceProvider>
  );
}

/** The root element: host theme first, then the user's own colour and layout on top. */
function Root(props: {
  devices?: DeviceSwitcher;
  inactive?: boolean;
  className?: string;
  hostKind: string;
  theme: Record<string, string>;
  idPrefix: string;
  onKeyDown(e: KeyboardEvent<HTMLDivElement>): void;
}) {
  const { windowControls, kind } = useHost();
  const settings = useWorkspace((s) => s.settings);
  const settingsOpen = useWorkspace((s) => s.settingsPage !== null);
  const editing = useWorkspace((s) => s.layoutEditing);
  const drawer = useWorkspace((s) => s.drawerOpen);
  const setDrawer = useWorkspace((s) => s.setDrawerOpen);
  const style = { ...props.theme, ...settingsStyle(settings) } as CSSProperties;
  const rootRef = useRef<HTMLDivElement>(null);
  const activeTab = useWorkspace((s) => s.activeTab);
  // A tab switch can remove the focused editor. Keep shortcuts reachable on
  // pages without a composer, without taking focus from a host or another app.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || props.inactive || kind === "orion-plugin") return;
    const frame = requestAnimationFrame(() => {
      if (root.ownerDocument.activeElement === root.ownerDocument.body) root.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [activeTab, kind, props.inactive]);
  // null until measured: children render only once the layout is known (still before paint).
  const [measured, setCompact] = useState<boolean | null>(null);
  const compact = measured === true;
  const [short, setShort] = useState(false);

  // Phone layout by the workspace's own width (works in a narrow Orion panel too). Measured
  // before the first paint so nothing lays itself out in the desktop grid on a phone.
  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const { width, height } = el.getBoundingClientRect();
      setShort(height < 480);
      // Landscape phones can exceed the width breakpoint, even with the keyboard visible.
      setCompact(width < COMPACT_BELOW || (kind === "browser" && width < 1000 && height < 540));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el, { box: "border-box" });
    return () => ro.disconnect();
  }, [kind]);

  const workspace = (
    <CompactRoot.Provider value={compact ? rootRef.current : null}>
      {measured !== null && <Sidebar idPrefix={props.idPrefix} devices={props.devices} />}
      {measured !== null && <Main computer={props.devices?.phone?.mac ?? undefined} inert={(compact && drawer) || settingsOpen} />}
      {visible(settings, "statusBar") && !compact && <StatusBar />}
      {compact && drawer && <button type="button" className="emp-drawer-scrim" aria-label="Close menu" onClick={() => setDrawer(false)} />}
      {editing && !compact && <LayoutEditor />}
      {settingsOpen && <SettingsOverlay />}
      <MemoryNotice />
      {measured !== null && <ThreadEditorDialog />}
    </CompactRoot.Provider>
  );
  return (
    <div
      ref={rootRef}
      className={props.className ? `emp-root ${props.className}` : "emp-root"}
      data-orion-ui="panel"
      data-host={props.hostKind}
      data-framed={windowControls ? true : undefined}
      data-editing={(editing && !compact) || undefined}
      data-compact={compact || undefined}
      data-short={(compact && short) || undefined}
      data-drawer={(compact && drawer) || undefined}
      // Focusable so clicks anywhere keep keyboard focus inside the workspace (shortcuts are
      // handled here; window-level listeners aren't allowed in the plugin sandbox).
      tabIndex={-1}
      {...settingsAttrs(settings)}
      style={style}
      onKeyDown={props.onKeyDown}
      onMouseDown={windowControls && ((event) => dragWindow(event, windowControls))}
    >
      {windowControls && <WindowRail controls={windowControls} />}
      <SukiOrbProvider>
        {windowControls ? <div className="emp-window-surface">{workspace}</div> : workspace}
      </SukiOrbProvider>
    </div>
  );
}

function Main({ inert, computer }: { inert: boolean; computer?: string }) {
  const active = useWorkspace((s) => s.activeTab);
  const pending = useWorkspace((s) => s.activeTab === "new" && !!s.starting);
  const welcome = useWorkspace((s) => s.welcome);
  const sukiOpen = useWorkspace((s) => s.suki.open);
  const connection = useWorkspace((s) => s.connection);
  const reconnect = useWorkspace((s) => s.reconnect);
  const { remoteName } = useHost();
  const setTab = useWorkspace((s) => s.setSidebarTab);
  const setDrawer = useWorkspace((s) => s.setDrawerOpen);
  const compact = useCompact();
  if (remoteName && connection.state !== "ready") {
    return <main className="emp-main" inert={inert}>
      <div className="emp-banner" role="status">
        <span>{connection.state === "error"
          ? `Disconnected from ${remoteName}. Open Devices to disconnect and pair again.`
          : `Reconnecting to ${remoteName}… Check that EMP Link is open on the PC.`}</span>
        <button type="button" className="emp-button" onClick={() => {
          setTab("devices");
          if (compact) setDrawer(true);
        }}>Devices</button>
      </div>
    </main>;
  }

  return (
    <main className="emp-main" inert={inert}>
      <TabBar computer={remoteName ?? computer} />
      <PreviewSplit>
        {connection.state === "error" && (
          <div className="emp-banner" role="alert">
            <span>Can't connect to empd: {connection.error ?? "unknown error"}</span>
            <button type="button" className="emp-button" data-orion-ui="button" onClick={reconnect}>
              Retry
            </button>
          </div>
        )}
        {active === "new" && !pending && (welcome ? <Welcome /> : welcome === false && <NewThread />)}
        {(pending || active.startsWith("t:")) && <ThreadView pending={pending} />}
        {active === "page:import" && <ImportDoctor />}
        {active === "page:agents" && <Agents />}
        {active === "page:terminals" && <Terminals />}
        {active === "page:servers" && <Servers />}
        {active === "page:schedules" && <Schedules />}
        {active === "page:projects" && <Projects />}
        {active === "page:notes" && !remoteName && <Notes />}
      </PreviewSplit>
      {sukiOpen && <SukiPanel />}
    </main>
  );
}
