import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Kbd } from "../components/common";
import { IconAgents, IconClock, IconClose, IconFolder, IconMenu, IconMonitor, IconNotes, IconPlus, IconServer, IconSettings, IconSources, IconSuki, IconTerminal } from "../components/icons";
import { useHost, useWorkspace } from "../store/context";
import { NAV_LABELS, isSidebarNav, type NavId } from "../store/settings";
import type { Section } from "../store/workspace";

function Shortcut({ letter, shift }: { letter: string; shift?: boolean }) {
  return <span className="emp-keys" aria-hidden="true">{shift && <Kbd>⇧</Kbd>}<Kbd>⌘</Kbd><Kbd>{letter}</Kbd></span>;
}

function NavItem({ id, icon, current, onClick, children }: {
  id: NavId; icon: ReactNode; current: boolean; onClick(): void; children?: ReactNode;
}) {
  return (
    <button type="button" className="emp-nav__item" aria-current={current ? "page" : undefined} onClick={onClick}>
      <span className="emp-nav__icon">{icon}</span>
      <span className="emp-truncate">{NAV_LABELS[id]}</span>
      {children}
    </button>
  );
}

export function SidebarNav() {
  const nav = useWorkspace((s) => s.settings.nav);
  const open = useWorkspace((s) => s.suki.open);
  const setOpen = useWorkspace((s) => s.setSukiOpen);
  const isNew = useWorkspace((s) => s.activeTab === "new");
  const newThread = useWorkspace((s) => s.setNewThreadOpen);
  const showSuki = nav.some((e) => e.id === "suki" && e.visible);
  const showNew = nav.some((e) => e.id === "new" && e.visible);
  const { preview, remoteName } = useHost();
  const showNotes = !remoteName && nav.some((e) => e.id === "notes" && e.visible);
  const notesOpen = useWorkspace((s) => s.activeTab === "page:notes");
  const show = useWorkspace((s) => s.showSection);
  const showPreview = preview && nav.some((e) => e.id === "preview" && e.visible);
  const previewing = useWorkspace((s) => !!s.previews[s.activeTab]);
  const openPreview = useWorkspace((s) => s.openPreview);
  const closePreview = useWorkspace((s) => s.closePreview);
  if (!showSuki && !showNew && !showPreview && !showNotes) return null;
  return (
    <div className="emp-nav">
      {showSuki && (
        <NavItem id="suki" icon={<IconSuki />} current={open} onClick={() => setOpen(!open)}>
          <Shortcut letter="/" />
        </NavItem>
      )}
      {showNew && (
        <NavItem id="new" icon={<IconPlus />} current={isNew} onClick={() => newThread(true)}>
          <Shortcut letter="N" />
        </NavItem>
      )}
      {showPreview && (
        <NavItem id="preview" icon={<IconMonitor />} current={previewing} onClick={() => previewing ? closePreview() : openPreview()}>
          <Shortcut letter="P" shift />
        </NavItem>
      )}
      {showNotes && (
        <NavItem id="notes" icon={<IconNotes />} current={notesOpen} onClick={() => show("notes")}>
          <Shortcut letter="N" shift />
        </NavItem>
      )}
    </div>
  );
}

const icons = {
  terminals: IconTerminal, servers: IconServer, schedules: IconClock,
  projects: IconFolder, agents: IconAgents, sources: IconSources, settings: IconSettings,
};

/** The rail drawer and the phone's Tools sheet share the user's order and visibility. */
export function WorkspaceNav({ dismiss }: { dismiss(): void }) {
  const nav = useWorkspace((s) => s.settings.nav);
  const { remoteName } = useHost();
  const active = useWorkspace((s) => s.activeTab);
  const settings = useWorkspace((s) => s.settingsPage !== null);
  const show = useWorkspace((s) => s.showSection);
  const terminals = useWorkspace((s) => Object.values(s.terminals).filter((t) => t.state === "running").length);
  const servers = useWorkspace((s) => s.servers.data?.filter((d) => d.kind === "dev").length ?? 0);
  const schedules = useWorkspace((s) => s.schedules.data?.filter((x) => x.enabled).length ?? 0);
  const counts: Partial<Record<NavId, number>> = { terminals, servers, schedules };

  return (
    <div className="emp-nav">
      {nav.map(({ id, visible }) => {
        if (!visible || isSidebarNav(id)) return null;
        if (remoteName && id !== "settings" && id !== "projects") return null;
        const Icon = icons[id];
        const section: Section = id === "sources" ? "import" : id;
        const current = section === "settings" ? settings : active === `page:${section}`;
        return (
          <NavItem key={id} id={id} icon={<Icon />} current={current} onClick={() => {
            dismiss();
            show(section);
          }}>
            {!!counts[id] && <span className="emp-count">{counts[id]}</span>}
            {id === "settings" && <Shortcut letter="," />}
          </NavItem>
        );
      })}
    </div>
  );
}

/** The Mac frame reveals these actions under the workspace. Unframed hosts use the sidebar button. */
export function WorkspaceMenu({ railId }: { railId?: string }) {
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const pressingSurface = useRef(false);
  const [open, setOpen] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const dismiss = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLButtonElement>(".emp-nav__item")?.focus({ preventScroll: true });

    // Blur happens on mouse down. Keep the shifted sidebar under the pointer
    // until release so the first click on a thread or Suki still lands.
    const root = railId && trigger.current?.closest<HTMLElement>(".emp-root");
    if (!root) return;
    const press = (e: PointerEvent) => {
      pressingSurface.current = e.target instanceof Element && !!e.target.closest(".emp-window-surface");
    };
    const release = () => {
      if (pressingSurface.current) setOpen(false);
      pressingSurface.current = false;
    };
    root.addEventListener("pointerdown", press, true);
    root.addEventListener("pointerup", release, true);
    root.addEventListener("pointercancel", release, true);
    return () => {
      pressingSurface.current = false;
      root.removeEventListener("pointerdown", press, true);
      root.removeEventListener("pointerup", release, true);
      root.removeEventListener("pointercancel", release, true);
    };
  }, [open, railId]);

  return (
    <div className="emp-workspace-menu" data-open={open || undefined} data-keyboard={keyboard || undefined}
      onBlur={(e) => { if (!pressingSurface.current && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false); }}
      onKeyDown={(e) => {
        if (!open) return;
        setKeyboard(true);
        if ((e.metaKey || e.ctrlKey) && !["Control", "Meta"].includes(e.key)) { setOpen(false); return; }
        if (e.key === "Escape") {
          e.preventDefault();
          dismiss();
          return;
        }
        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const items = Array.from(panel.current!.querySelectorAll<HTMLButtonElement>(".emp-nav__item"));
        const index = items.indexOf(e.target as HTMLButtonElement);
        const next = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : index + (e.key === "ArrowDown" ? 1 : -1);
        items[(next + items.length) % items.length]?.focus();
      }}>
      <button ref={trigger} id={railId} type="button" className={railId ? "emp-window-edge" : "emp-icon-button"}
        aria-label="Workspace menu" title="Workspace menu" aria-expanded={open} aria-controls={panelId}
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          setKeyboard(e.detail === 0);
          if (open) dismiss();
          else setOpen(true);
        }}>
        {!railId && <IconMenu />}
      </button>
      <div className="emp-tools-slot" inert={!open}>
        <nav ref={panel} id={panelId} className="emp-tools-panel" aria-label="Workspace tools"
          onMouseDown={(e) => e.preventDefault()}>
          <header>
            <span className="emp-label"><span className="emp-dither" />Workspace</span>
            <button type="button" className="emp-icon-button" aria-label="Close workspace menu" onClick={dismiss}><IconClose /></button>
          </header>
          <WorkspaceNav dismiss={dismiss} />
        </nav>
      </div>
    </div>
  );
}
