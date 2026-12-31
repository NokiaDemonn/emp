// Top tab strip, Hermes-style: uppercase tabs with an accent underline, "+" for a new thread,
// and the open thread's actions as quiet icons on the right.

import type { Thread } from "@emp/protocol";
import { useState } from "react";
import { PhoneSheet, useCompact } from "../components/PhoneSheet";
import { IconBookmark, IconChevron, IconClose, IconExpand, IconInfo, IconLayout, IconMenu, IconPencil, IconPin, IconPlus, IconReturn, IconSettings, IconSwap, IconTerminal, IconTransfer } from "../components/icons";
import { marqueeHandlers } from "../lib/marquee";
import { useHost, useWorkspace } from "../store/context";
import { liveFor, type TabId } from "../store/workspace";

const PAGE_TITLES: Record<string, string> = { agents: "Agents", terminals: "Terminals", servers: "Dev servers", schedules: "Scheduled", import: "Sources", projects: "Projects", notes: "Notes" };

function tabTitle(tab: TabId, titles: Record<string, string>): string {
  if (tab === "new") return "New thread";
  if (tab.startsWith("t:")) return titles[tab.slice(2)] ?? "Thread";
  return PAGE_TITLES[tab.slice(5)] ?? tab.slice(5);
}

/** Orion-only chats live in orion.db; Gemini and plain shells can't be reopened by id. */
export function canTerminal(t: Thread): boolean {
  return !(t.session.profile?.startsWith("orion:") ?? false) && t.harness !== "gemini" && t.harness !== "shell";
}

export function TabBar({ computer }: { computer?: string }) {
  const { windowControls } = useHost();
  const compact = useCompact();
  const [sheet, setSheet] = useState<"tabs" | "actions" | null>(null);
  const settings = useWorkspace((s) => s.openSettings);
  const tabs = useWorkspace((s) => s.tabs);
  const active = useWorkspace((s) => s.activeTab);
  const titles = useWorkspace((s) => s.tabTitles);
  const welcome = useWorkspace((s) => s.welcome);
  const activate = useWorkspace((s) => s.activateTab);
  const close = useWorkspace((s) => s.closeTab);
  const openNew = useWorkspace((s) => s.setNewThreadOpen);
  const live = useWorkspace((s) => s.live);
  const drawer = useWorkspace((s) => s.drawerOpen);
  const setDrawer = useWorkspace((s) => s.setDrawerOpen);
  const status = (tab: TabId) => {
    const l = tab.startsWith("t:") ? live[tab.slice(2)] : undefined;
    return l ? (l.owner === "terminal" ? "terminal" : l.status) : undefined;
  };
  const title = (tab: TabId) => tab === "new" && welcome ? "Set up EMP" : tabTitle(tab, titles);
  if (compact) {
    const dismiss = () => setSheet(null);
    const heading = active.startsWith("page:") && active !== "page:terminals"
      ? `${tabs.length} open tab${tabs.length === 1 ? "" : "s"}`
      : title(active);
    return (
      <div className="emp-phonebar" data-orion-ui="toolbar">
        <button type="button" className="emp-icon-button" aria-label="Menu" aria-expanded={drawer} onClick={() => setDrawer(true)}><IconMenu /></button>
        <button type="button" className="emp-phonebar__title" aria-label={`Open tabs, ${computer ? computer + ", " : ""}${title(active)}`} aria-expanded={sheet === "tabs"} onClick={() => setSheet("tabs")}>
          {status(active) && <span className="emp-tabbar__marker" data-status={status(active)} />}
          <span className="emp-truncate">{computer && <small className="emp-phone-computer emp-truncate">{computer}</small>}{heading}</span><IconChevron open />
        </button>
        <button type="button" className="emp-icon-button" aria-label="New thread" onClick={() => openNew(true)}><IconPlus /></button>
        {active.startsWith("t:") ? (
          <button type="button" className="emp-icon-button" aria-label="Thread actions" aria-expanded={sheet === "actions"} onClick={() => setSheet("actions")}>
            <span aria-hidden="true">•••</span>
          </button>
        ) : (
          <button type="button" className="emp-icon-button" aria-label="Open settings" onClick={() => settings()}><IconSettings /></button>
        )}
        {sheet === "tabs" && (
          <PhoneSheet title="Open tabs" close={dismiss}>
            {tabs.map((tab) => (
              <div key={tab} className="emp-phone-tab">
                <button type="button" aria-current={active === tab ? "page" : undefined} onClick={() => { dismiss(); activate(tab); }}>
                  <span className="emp-tabbar__marker" data-new={tab === "new" || undefined} data-status={status(tab)} />
                  <span>{title(tab)}</span><DraftLabel tab={tab} />
                </button>
                {(tabs.length > 1 || tab !== "new") && (
                  <button type="button" className="emp-icon-button" aria-label={`Close ${title(tab)}`} onClick={() => { close(tab); if (tabs.length === 1) dismiss(); }}><IconClose /></button>
                )}
              </div>
            ))}
          </PhoneSheet>
        )}
        {sheet === "actions" && (
          <PhoneSheet title="Thread actions" close={dismiss}>
            <ThreadActions dismiss={dismiss} />
          </PhoneSheet>
        )}
      </div>
    );
  }

  return (
    <div className="emp-tabbar" data-orion-ui="toolbar">
      <div className="emp-tabbar__tabs" role="tablist" aria-label="Open">
        {tabs.map((tab) => (
          <div key={tab} className="emp-tabbar__tab" data-active={tab === active || undefined}>
            <button type="button" role="tab" aria-selected={tab === active} className="emp-tabbar__label" onClick={() => activate(tab)} {...marqueeHandlers}>
              <DraftLabel tab={tab} />
              <span className="emp-tabbar__marker" data-new={tab === "new" || undefined} data-status={status(tab)} aria-hidden="true" />
              <span className="emp-truncate emp-marquee">
                <span className="emp-marquee__inner">{title(tab)}</span>
              </span>
            </button>
            {(tabs.length > 1 || tab !== "new") && (
              <button type="button" className="emp-tabbar__close" aria-label={`Close ${tabTitle(tab, titles)}`} onClick={() => close(tab)}>
                <IconClose />
              </button>
            )}
          </div>
        ))}
        <button type="button" className="emp-icon-button emp-tabbar__add" aria-label="New thread" title="New thread" onClick={() => openNew(true)}>
          <IconPlus />
        </button>
      </div>
      {active.startsWith("t:") && <ThreadActions />}
      {!windowControls && <AppActions />}
    </div>
  );
}

function DraftLabel({ tab }: { tab: TabId }) {
  const key = tab.startsWith("t:") ? tab.slice(2) : tab;
  const draft = useWorkspace((s) => s.activeTab !== tab && (key !== "new" || !s.starting) && (!!s.draftTexts[key] || !!s.drafts[key]?.length));
  return draft ? <span className="emp-tabbar__draft">Draft</span> : null;
}

/** Shared by the desktop rail and the unframed tab bar. */
export function AppActions() {
  const settingsOpen = useWorkspace((s) => s.settingsPage !== null);
  const openSettings = useWorkspace((s) => s.openSettings);
  const closeSettings = useWorkspace((s) => s.closeSettings);
  const editing = useWorkspace((s) => s.layoutEditing);
  const setEditing = useWorkspace((s) => s.setLayoutEditing);
  const reset = useWorkspace((s) => s.resetLayout);
  const side = useWorkspace((s) => s.settings.sidebarSide);
  const update = useWorkspace((s) => s.updateSettings);

  return (
    <div className="emp-tabbar__actions emp-tabbar__app" data-orion-ui="toolbar">
      <button
        type="button"
        className="emp-icon-button"
        aria-label={settingsOpen ? "Hide settings" : "Open settings"}
        title="Settings (⌘,)"
        aria-pressed={settingsOpen}
        onClick={() => settingsOpen ? closeSettings() : openSettings()}
      >
        <IconSettings />
      </button>
      <button
        type="button"
        className="emp-icon-button"
        aria-label="Layout editor"
        title={"Layout editor (⌘⇧\\) — ⌘-click resets the layout"}
        aria-pressed={editing}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey) reset();
          else setEditing(!editing);
        }}
      >
        <IconLayout />
      </button>
      <button
        type="button"
        className="emp-icon-button"
        aria-label="Swap sidebar sides"
        title="Swap sidebar sides"
        onClick={() => update({ sidebarSide: side === "left" ? "right" : "left" })}
      >
        <IconSwap />
      </button>
    </div>
  );
}

function ThreadActions({ dismiss }: { dismiss?(): void }) {
  const { remoteName } = useHost();
  const t = useWorkspace((s) => s.thread.data);
  const live = useWorkspace((s) => liveFor(s, s.selectedThreadId));
  const pinned = useWorkspace((s) => s.spotlight.some((p) => p.threadId === t?.id));
  const pin = useWorkspace((s) => s.setSpotlight);
  const edit = useWorkspace((s) => s.setThreadEditor);
  const saved = useWorkspace((s) => s.savedThreads.data?.some((row) => row.id === t?.id) ?? false);
  const saveLabel = saved ? "Edit saved thread" : "Save thread";
  const pinLabel = pinned ? "Remove from Spotlight" : "Pin to Spotlight";
  const takeover = useWorkspace((s) => s.takeover);
  const release = useWorkspace((s) => s.release);
  const openShell = useWorkspace((s) => s.openShell);
  const details = useWorkspace((s) => s.detailsOpen);
  const toggleDetails = useWorkspace((s) => s.toggleDetails);
  if (!t) return dismiss ? <p className="emp-note">Thread actions are available once the thread loads.</p> : null;
  const inTerminal = live?.owner === "terminal";
  const running = live?.status === "running";

  return (
    <div className="emp-tabbar__actions" data-orion-ui="toolbar" onClick={(e) => {
      if (e.target instanceof Element && e.target.closest("button:not(:disabled)")) dismiss?.();
    }}>
      <button type="button" className="emp-icon-button" aria-label={saveLabel} title={saveLabel} aria-pressed={saved}
        onClick={() => edit({ thread: t, mode: saved ? "editSaved" : "save" })}>
        <IconBookmark filled={saved} />{dismiss && saveLabel}
      </button>
      <button type="button" className="emp-icon-button" aria-label={pinLabel} title={pinLabel} aria-pressed={pinned} onClick={() => pin(t.id, !pinned)}>
        <IconPin />{dismiss && pinLabel}
      </button>
      <button type="button" className="emp-icon-button" aria-label="Rename thread" title="Rename thread" onClick={() => edit({ thread: t, mode: "rename" })}>
        <IconPencil />{dismiss && "Rename thread"}
      </button>
      <button type="button" className="emp-icon-button" aria-label="Continue with another agent" title="Continue or request a review"
        onClick={() => edit({ thread: t, mode: "transfer" })}>
        <IconTransfer />{dismiss && "Continue or request review"}
      </button>
      {!remoteName && canTerminal(t) &&
        (inTerminal ? (
          <button type="button" className="emp-icon-button" aria-label="Return to chat" title="Return to chat" onClick={() => void release()}>
            <IconReturn />{dismiss && "Return to chat"}
          </button>
        ) : (
          <button
            type="button"
            className="emp-icon-button"
            aria-label="Open in terminal"
            title={running ? "Wait for the turn to finish, or stop it" : "Open this session in its own terminal UI"}
            disabled={running}
            onClick={() => void takeover()}
          >
            <IconExpand />{dismiss && (running ? "Terminal available after this turn" : "Open in terminal")}
          </button>
        ))}
      {!remoteName && <button type="button" className="emp-icon-button" aria-label="Shell" title="Shell in this thread's folder" onClick={() => void openShell()}>
        <IconTerminal />{dismiss && "Open shell"}
      </button>}
      <button type="button" className="emp-icon-button" aria-label="Details" title="Details" aria-pressed={details} onClick={toggleDetails}>
        <IconInfo />{dismiss && "Thread details"}
      </button>
    </div>
  );
}
