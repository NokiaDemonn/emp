import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PreviewHost, PreviewSession, PreviewStatus, PreviewTarget } from "../host";
import { useHost, useWorkspace, useWorkspaceStore } from "../store/context";
import { IconCapture, IconChevronRight, IconClose, IconExpand, IconExternal, IconFit, IconFolder, IconMonitor, IconPhone, IconRefresh, IconRestore, IconSideBySide } from "../components/icons";
import { address, filePreview, localSites, signIn, webPreview, type PreviewPage } from "./model";
import { screenSize } from "./geometry";
import { useSpace } from "./useSpace";
import { ImagePreview } from "./ImagePreview";
import { Tool } from "./Tool";
import { Still } from "./Still";

type Props = {
  page: PreviewPage;
  viewer: PreviewHost;
  width: number;
  expanded: boolean;
  dragging: boolean;
  photo?: string;
  toggle?: () => void;
};

export function PreviewPane({ page, viewer, width, expanded, dragging, photo, toggle }: Props) {
  const host = useHost();
  const store = useWorkspaceStore();
  const tab = useWorkspace((s) => s.activeTab);
  const close = useWorkspace((s) => s.closePreview);
  const open = useWorkspace((s) => s.openPreview);
  const step = useWorkspace((s) => s.stepPreview);
  const folder = useWorkspace((s) => s.activeTab === "new" ? s.newThreadCwd :
    s.thread.data && s.activeTab === "t:" + s.thread.data.id ? s.thread.data.cwd : null);
  const covered = useWorkspace((s) => !!(s.settingsPage || s.threadEditor || s.layoutEditing || s.drawerOpen || s.suki.open));
  const [device, setDevice] = useState<390 | 1440 | null>(null);
  const [room, space] = useSpace();
  const [status, report] = useState<PreviewStatus>({ loading: false });
  const [draft, edit] = useState<string>();
  const [notice, warn] = useState("");
  const [retry, restart] = useState(0);
  const [image, keep] = useState<Blob>();
  const [before, compare] = useState(false);
  const [capturing, capture] = useState(false);
  const [canCapture, allow] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const session = useRef<PreviewSession | null>(null);
  const target = page.entries[page.index];
  const shown = (!photo && status.url && webPreview(status.url)) || target;
  const showStill = before && !!image;
  const disabled = covered || showStill || !!status.error || dragging;

  useLayoutEffect(() => {
    const slot = holder.current;
    warn("");
    edit(undefined);
    keep(undefined);
    compare(false);
    capture(false);
    allow(false);
    report({ loading: !!target });
    if (photo) return;
    if (!target || !slot) {
      field.current?.focus({ preventScroll: true });
      return;
    }
    let active = true;
    try {
      const view = viewer.mount(slot, target, (update) => { if (active) report(update); });
      session.current = view;
      allow(!!view.snapshot);
      return () => {
        active = false;
        session.current = null;
        view.dispose();
      };
    } catch {
      report({ loading: false, error: "This preview couldn’t start." });
    }
  }, [target, viewer, photo, retry]);

  useLayoutEffect(() => {
    session.current?.layout(device, disabled);
  }, [target, device, disabled, retry, width]);

  function move(delta: -1 | 1) {
    compare(false);
    edit(undefined);
    warn("");
    if (delta === -1 ? status.back : status.forward) session.current?.navigate(delta === -1 ? "back" : "forward");
    else step(delta);
  }

  function refresh() {
    compare(false);
    warn("");
    if (!session.current || status.error) restart((n) => n + 1);
    else session.current.navigate("reload");
  }

  async function outside(destination: PreviewTarget) {
    try {
      if (destination.kind === "file") await host.openFile?.(destination.value, false);
      else if (await host.openExternal?.(destination.value) === false) warn("Couldn’t open your browser.");
    } catch { warn("Couldn’t open this item. Check the address or file."); }
  }

  function submit() {
    const next = address(field.current?.value ?? "", folder, !!host.openFile);
    if (!next) return warn(host.openFile ? "Enter a web address, port or supported file path." : "Enter a web address or port.");
    warn("");
    edit(undefined);
    field.current?.blur();
    if (next.kind === "web" && signIn(next.value)) void outside(next);
    else if (next.value === shown?.value) refresh();
    else open(next);
  }

  async function pick() {
    warn("");
    try {
      const path = await viewer.pickFile?.();
      const state = store.getState();
      if (!path || state.activeTab !== tab || state.previews[tab] !== page) return;
      const file = filePreview(path);
      if (file) open(file);
      else warn("Choose a webpage, image, PDF, media or text file.");
    } catch { warn("The file picker couldn’t open."); }
  }

  async function snapshot() {
    const current = session.current;
    if (!current?.snapshot) return;
    warn("");
    capture(true);
    try {
      const result = await current.snapshot();
      if (session.current === current) { keep(result); compare(true); }
    } catch { if (session.current === current) warn("Couldn’t capture this view. Try again when the page finishes loading."); }
    finally { if (session.current === current) capture(false); }
  }

  const bar = (
    <div className="emp-preview__bar">
      {photo && viewer.pickFile && <Tool label="Open file" run={() => void pick()}><IconFolder /></Tool>}
      {target ? <>
        {(!photo || page.entries.length > 1) && <>
          <Tool label="Back" run={() => move(-1)} disabled={!status.back && page.index <= 0}><span className="emp-preview__back"><IconChevronRight /></span></Tool>
          <Tool label="Forward" run={() => move(1)} disabled={!status.forward && page.index >= page.entries.length - 1}><IconChevronRight /></Tool>
        </>}
        <Tool label="Reload preview" run={refresh}><IconRefresh /></Tool>
      </> : <span className="emp-preview__label">Preview</span>}
      <form className="emp-preview__address" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        {photo && draft === undefined ?
          <button type="button" className="emp-preview__name emp-truncate" title={photo} aria-label="Edit preview address"
            onClick={() => edit(photo)}>{photo.split("/").pop()}</button> :
          <input ref={field} autoFocus={!!photo} onBlur={() => { if (photo) edit(undefined); }} type="text"
            autoCorrect="off" autoCapitalize="off" spellCheck={false} aria-label="Preview address"
            placeholder="URL or port" autoComplete="off" title={shown?.value} value={draft ?? shown?.value ?? ""}
            onFocus={(e) => e.currentTarget.select()} onChange={(e) => { warn(""); edit(e.target.value); }}
            onKeyDown={(e) => {
              if (e.key === "Escape") { e.preventDefault(); edit(undefined); warn(""); e.currentTarget.blur(); }
            }} />}
      </form>
      {shown && <Tool label={shown.kind === "file" ? "Open in default app" : "Open in browser"} run={() => void outside(shown)}><IconExternal /></Tool>}
      {toggle && <Tool label={expanded ? "Show chat alongside" : "Expand preview"} run={toggle}>
        {expanded ? photo ? <IconSideBySide /> : <IconRestore /> : <IconExpand />}
      </Tool>}
      <Tool label="Close preview" run={close}><IconClose /></Tool>
    </div>
  );
  const message = notice && <div className="emp-preview__notice" role="alert">{notice}
    <Tool label="Dismiss message" run={() => warn("")}><IconClose /></Tool></div>;
  if (photo && viewer.readImage) return (
    <ImagePreview key={photo} path={photo} read={viewer.readImage} revision={retry} reload={refresh}
      width={width} expanded={expanded} warn={warn} close={close} bar={bar} message={message} />
  );

  return (
    <aside className="emp-preview" aria-label="Preview" style={{ width }} data-screen={device ?? undefined} data-small={width < 410 || undefined}>
      {bar}
      {message}
      {!target ? <Start folder={folder} pick={viewer.pickFile ? pick : undefined} /> : <>
        <div className="emp-preview__stage" data-screen={device ?? undefined}>
          <div className="emp-preview__room" ref={room}>
            <div className="emp-preview__surface" ref={holder} style={device ? screenSize(device, space) : undefined}
              data-blank={showStill || !!status.error || undefined} />
          </div>
          {status.error && !showStill && <div className="emp-preview__empty" role="alert">
            <strong>Preview unavailable</strong><p>{status.error}</p>
            <button type="button" className="emp-button" onClick={refresh}>Try again</button>
          </div>}
          {image && <Still blob={image} active={showStill} tab={tab} warn={warn}
            remove={() => { keep(undefined); compare(false); }} resume={() => compare(false)} />}
        </div>
        <div className="emp-preview__footer">
          {viewer.pickFile && <Tool label="Open file" run={() => void pick()}><IconFolder /></Tool>}
          <span className="emp-truncate emp-preview__status" role="status" title={status.title}>
            {showStill ? "Snapshot" : status.error ? "Unavailable" : status.loading ? "Loading…" : status.title || shown?.value.split("/").pop() || "Preview"}
          </span>
          {image && <button className="emp-link" type="button" onClick={() => compare(!before)}>{before ? "Show live" : "Show snapshot"}</button>}
          {canCapture && !image && <Tool label="Capture preview" disabled={capturing || !!status.error || status.loading} run={() => void snapshot()}><IconCapture /></Tool>}
          {!showStill && <>
            <Tool label="Fit to panel" run={() => setDevice(null)} pressed={device === null}><IconFit /></Tool>
            <Tool label="Desktop · 1440 px" run={() => setDevice(1440)} pressed={device === 1440}><IconMonitor /></Tool>
            <Tool label="Phone · 390 px" run={() => setDevice(390)} pressed={device === 390}><IconPhone /></Tool>
          </>}
        </div>
      </>}
    </aside>
  );
}

function Start({ folder, pick }: { folder: string | null; pick?: () => Promise<void> }) {
  const open = useWorkspace((s) => s.openPreview);
  const load = useWorkspace((s) => s.loadServers);
  const servers = useWorkspace((s) => s.servers);
  const sites = localSites(servers.data ?? [], folder);
  useEffect(() => { if (folder) void load(); }, [load, folder]);
  return (
    <div className="emp-preview__empty">
      <IconMonitor />
      <strong>Preview beside chat</strong>
      <p>Click a link in a reply or enter an address above.</p>
      {pick && <button type="button" className="emp-button" onClick={() => void pick()}><IconFolder />Open file…</button>}
      {folder && <div className="emp-preview__sites">
        <div className="emp-preview__row">
          <span className="emp-label">Project servers</span>
          <Tool label="Refresh project servers" disabled={servers.status === "loading"} run={() => void load()}><IconRefresh /></Tool>
        </div>
        {sites.map(({ port, label, value }) => <button type="button" className="emp-preview__row" key={port}
          onClick={() => open({ kind: "web", value })}><span className="emp-truncate">{label}</span><span>localhost:{port}</span></button>)}
        {!sites.length && <small>{servers.status === "loading" ? "Checking…" : servers.error || "No dev server detected in this folder."}</small>}
      </div>}
    </div>
  );
}
