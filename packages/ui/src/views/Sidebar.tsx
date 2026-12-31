// Threads / Saved / Agents share the sidebar and its quick actions.

import { Fragment, memo, useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { DeviceSwitcher } from "../host";
import { Devices, DeviceName } from "./Devices";
import type { LiveThread, Thread } from "@emp/protocol";
import { ErrorState, HarnessBadge } from "../components/common";
import { PhoneSheet, useCompact } from "../components/PhoneSheet";
import { IconChevron, IconClose, IconFilter, IconFolderPlus, IconLayout, IconSearch, IconSettings } from "../components/icons";
import { threadTitle } from "../store/threadTitles";
import { dateGroup } from "../lib/format";
import { marqueeHandlers } from "../lib/marquee";
import { formatShort } from "../lib/time";
import { useHost, useWorkspace } from "../store/context";
import { clampScale, visible } from "../store/settings";
import { CHAT_HARNESSES, HARNESS_FILTERS, TERMINAL_PROGRAMS, hasMoreThreads, selectedProject, showsGroups } from "../store/workspace";
import { GroupRow, NewGroupField, ThreadMenu, dragThread, groupThreadTitle, useThreadDrop } from "./ThreadGroups";
import { SidebarNav, WorkspaceMenu, WorkspaceNav } from "./WorkspaceMenu";
import { Spotlight } from "./Spotlight";
import { SavedThreads } from "./SavedThreads";

const SEARCH_DEBOUNCE_MS = 250;
const SIDEBAR_TABS = [
  { id: "threads", label: "Threads" },
  { id: "saved", label: "Saved" },
  { id: "agents", label: "Agents" },
] as const;

const DEVICE_TABS = [...SIDEBAR_TABS, { id: "devices", label: "Devices" }] as const;

export function Sidebar({ idPrefix, devices }: { idPrefix: string; devices?: DeviceSwitcher }) {
  const tabs = devices ? DEVICE_TABS : SIDEBAR_TABS;
  const compact = useCompact();
  const drawer = useWorkspace((s) => s.drawerOpen);
  const setDrawer = useWorkspace((s) => s.setDrawerOpen);
  const [tools, setTools] = useState(false);
  const tab = useWorkspace((s) => s.sidebarTab);
  const setTab = useWorkspace((s) => s.setSidebarTab);
  const { windowControls } = useHost();
  const showSection = useWorkspace((s) => s.showSection);

  return (
    <nav className="emp-sidebar" data-orion-ui="panel" aria-label="EMP" inert={compact && !drawer}
      onKeyDown={(e) => { if (compact && e.key === "Escape" && !e.defaultPrevented) setDrawer(false); }}>
      <ResizeHandle />
      <div className="emp-sb-head">
        <span className="emp-brand" data-orion-ui="title">
          EMP
        </span>
        {devices && !compact && <DeviceName devices={devices} />}
        {!compact && !windowControls && <WorkspaceMenu />}
        {compact && <>
          <span className="emp-row__spacer" />
          <button type="button" className="emp-button emp-button--ghost" aria-expanded={tools} onClick={() => setTools(true)}><IconLayout />Tools</button>
          <button type="button" className="emp-icon-button" aria-label="Settings" onClick={() => showSection("settings")}><IconSettings /></button>
          <button type="button" className="emp-icon-button" aria-label="Close navigation" onClick={() => setDrawer(false)}><IconClose /></button>
          {tools && drawer && <PhoneSheet title="Workspace tools" close={() => setTools(false)}>
            <WorkspaceNav dismiss={() => setTools(false)} />
          </PhoneSheet>}
        </>}
      </div>

      <div className="emp-tabs emp-tabs--sidebar" role="tablist" aria-label="Sidebar" onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
        e.preventDefault();
        const count = tabs.length;
        const step = e.key === "ArrowLeft" ? -1 : 1;
        const index = tabs.findIndex((t) => t.id === tab);
        const next = e.key === "Home" ? 0 : e.key === "End" ? count - 1 : (index + step + count) % count;
        setTab(tabs[next]!.id);
        e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
      }}>
        {tabs.map(({ id, label }) => (
          <button key={id} type="button" role="tab" className="emp-tab" aria-selected={tab === id}
            tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>

      {tab === "devices" && devices ? <Devices devices={devices} /> : <SidebarNav />}
      {tab === "threads" && <Spotlight />}

      {tab === "threads" && <ThreadsPane idPrefix={idPrefix} />}
      {tab === "saved" && <SavedThreads />}
      {tab === "agents" && <AgentsPane />}
    </nav>
  );
}

/** Drag the sidebar's inner edge to resize it; double-click resets. Saves on release. */
function ResizeHandle() {
  const side = useWorkspace((s) => s.settings.sidebarSide);
  const scale = useWorkspace((s) => s.settings.sidebarScale);
  const update = useWorkspace((s) => s.updateSettings);
  const drag = useRef<{ x: number; width: number; base: number; scale: number } | null>(null);

  return (
    <div
      className="emp-sb-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar"
      aria-valuenow={Math.round(scale * 100)}
      title="Drag to resize · double-click to reset"
      onPointerDown={(e) => {
        const sidebar = e.currentTarget.parentElement;
        if (!sidebar || e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const width = sidebar.getBoundingClientRect().width;
        drag.current = { x: e.clientX, width, base: width / scale, scale };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        const dx = (e.clientX - d.x) * (side === "right" ? -1 : 1);
        d.scale = clampScale((d.width + dx) / d.base);
        update({ sidebarScale: d.scale }, { persist: false });
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        e.currentTarget.releasePointerCapture(e.pointerId);
        if (d) update({ sidebarScale: d.scale });
      }}
      onDoubleClick={() => update({ sidebarScale: 1 })}
    />
  );
}

/** Blue tracked label with Hermes's dither square. */
function SectionLabel({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="emp-label">
      <span className="emp-dither" aria-hidden="true" />
      <span className="emp-truncate">{children}</span>
      <span className="emp-row__spacer" />
      {action}
    </div>
  );
}

function liveStatus(l: LiveThread | undefined): string | null {
  if (!l) return null;
  return l.owner === "terminal" ? "terminal" : l.status;
}

function ThreadsPane({ idPrefix }: { idPrefix: string }) {
  const { remoteName } = useHost();
  const showSection = useWorkspace((s) => s.showSection);
  const filter = useWorkspace((s) => s.filter);
  const threads = useWorkspace((s) => s.threads);
  const live = useWorkspace((s) => s.live);
  const selectedId = useWorkspace((s) => s.selectedThreadId);
  const activeTab = useWorkspace((s) => s.activeTab);
  const project = useWorkspace(selectedProject);
  const projects = useWorkspace((s) => s.projects);
  const now = useWorkspace((s) => s.now);
  const edits = useWorkspace((s) => s.titleEdits);
  const focusTick = useWorkspace((s) => s.searchFocusTick);
  const setQuery = useWorkspace((s) => s.setQuery);
  const setHarness = useWorkspace((s) => s.setHarness);
  const selectProject = useWorkspace((s) => s.selectProject);
  const setIncludeAutomated = useWorkspace((s) => s.setIncludeAutomated);
  const loadThreads = useWorkspace((s) => s.loadThreads);
  const loadMore = useWorkspace((s) => s.loadMoreThreads);
  const openThread = useWorkspace((s) => s.openThread);

  const [draft, setDraft] = useState(filter.query);
  const [activeId, setActiveId] = useState<string | null>(selectedId);
  const [showFilters, setShowFilters] = useState(false);
  // ⌘K reveals a hidden search box until it's empty and loses focus.
  const [revealed, setRevealed] = useState(false);
  const wantFocus = useRef(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(draft), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [draft, setQuery]);

  useEffect(() => {
    if (focusTick === 0) return;
    setRevealed(true);
    wantFocus.current = true;
  }, [focusTick]);

  // Focus after the reveal has rendered (a hidden input can't take focus).
  useEffect(() => {
    if (!revealed || !wantFocus.current) return;
    wantFocus.current = false;
    searchRef.current?.focus();
    searchRef.current?.select();
  }, [revealed, focusTick]);

  useEffect(() => {
    if (!activeId) return;
    listRef.current?.querySelector<HTMLElement>(`[data-thread-id="${CSS.escape(activeId)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  const onOpen = useCallback(
    (id: string) => {
      setActiveId(id);
      void openThread(id);
    },
    [openThread],
  );

  const onListKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const items = threads.items;
    if (!items.length) return;
    const idx = items.findIndex((t) => t.id === activeId);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = e.key === "ArrowDown" ? Math.min(items.length - 1, idx + 1) : Math.max(0, idx < 0 ? 0 : idx - 1);
      setActiveId(items[next]!.id);
    } else if (e.key === "Enter" && idx >= 0) {
      e.preventDefault();
      void openThread(items[idx]!.id);
    }
  };

  // Suki's own conversations show in its panel, not here.
  const sukiIds = useWorkspace((s) => s.sukiChats.data);
  const sukiThread = useWorkspace((s) => s.suki.threadId);
  const liveList = (useWorkspace((s) => visible(s.settings, "live")) ? Object.values(live) : []).filter(
    (l) => l.threadId !== sukiThread && !sukiIds?.some((t) => t.id === l.threadId),
  );
  const groups = useWorkspace((s) => s.groups.data);
  const removeFromGroup = useWorkspace((s) => s.removeFromGroup);
  const [naming, setNaming] = useState(false);
  const ungroupDrop = useThreadDrop((id) => void removeFromGroup(id));
  const grouping = showsGroups(filter);
  const pinnedGroups = grouping ? (groups ?? []).filter((g) => g.pinned) : [];
  const otherGroups = grouping ? (groups ?? []).filter((g) => !g.pinned) : [];
  const expanded = useWorkspace((s) => s.expandedThreads);
  const children = useWorkspace((s) => s.children);
  const toggleChildren = useWorkspace((s) => s.toggleChildren);
  // A thread row, plus its subagents underneath when expanded (searches list them flat).
  const renderThread = (t: Thread, groupId: string | null, depth = 0): ReactNode => {
    const open = t.childCount > 0 && expanded.includes(t.id) && !filter.query.trim();
    const kids = open ? children[t.id] : undefined;
    return (
      <Fragment key={t.id}>
        <ThreadRow
          domId={`${idPrefix}-t-${t.id}`}
          thread={t}
          now={now}
          selected={threadOpen && t.id === selectedId}
          active={t.id === activeId}
          liveStatus={liveStatus(live[t.id])}
          groupId={groupId}
          depth={depth}
          expanded={open}
          onToggle={t.childCount > 0 && !filter.query.trim() ? toggleChildren : undefined}
          onOpen={onOpen}
        />
        {open && (
          <div className="emp-sb-children" role="group" aria-label={`Subagents of ${threadTitle(t, edits)}`}>
            {kids?.status === "loading" && !kids.data && <div className="emp-sb-note">Loading…</div>}
            {kids?.status === "error" && <div className="emp-sb-note">{kids.error}</div>}
            {kids?.data?.map((c) => renderThread(c, null, depth + 1))}
          </div>
        )}
      </Fragment>
    );
  };
  const showSearch = useWorkspace((s) => visible(s.settings, "search"));
  const filtered = !!(filter.harness || filter.projectId || filter.includeAutomated);
  const threadOpen = activeTab.startsWith("t:");

  return (
    <>
      <label className="emp-sb-search" hidden={!showSearch && !revealed && !draft}>
        <IconSearch />
        <input
          ref={searchRef}
          className="emp-sb-search__input"
          data-orion-ui="input"
          type="search"
          placeholder="Search threads…"
          aria-label="Search threads"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => setRevealed(false)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              listRef.current?.focus();
              if (!activeId && threads.items[0]) setActiveId(threads.items[0].id);
            }
          }}
        />
      </label>

      <div
        ref={listRef}
        className="emp-sb-scroll"
        role="listbox"
        tabIndex={0}
        aria-label="Threads"
        aria-activedescendant={activeId ? `${idPrefix}-t-${activeId}` : undefined}
        onKeyDown={onListKeyDown}
      >
        {pinnedGroups.length > 0 && (
          <div className="emp-sb-section" role="presentation">
            <SectionLabel>Pinned</SectionLabel>
            {pinnedGroups.map((g) => (
              <GroupRow key={g.id} group={g} renderThread={renderThread} />
            ))}
          </div>
        )}

        {liveList.length > 0 && (
          <div className="emp-sb-section" role="presentation">
            <SectionLabel>Live</SectionLabel>
            {liveList.map((l) => {
              const t = threads.items.find((x) => x.id === l.threadId);
              return (
                <button
                  key={l.threadId}
                  type="button"
                  className="emp-sb-row"
                  aria-current={threadOpen && selectedId === l.threadId ? "true" : undefined}
                  title={l.error ?? undefined}
                  data-working={l.status === "running" || undefined}
                  onClick={() => void openThread(l.threadId)}
                  {...marqueeHandlers}
                >
                  <span className="emp-sb-bullet" data-status={liveStatus(l) ?? undefined} />
                  <span className="emp-sb-row__title emp-truncate emp-marquee">
                    <span className="emp-marquee__inner">
                      {t ? threadTitle(t, edits) : (groupThreadTitle(groups, l.threadId, edits) ?? `Thread ${l.threadId.slice(-6)}`)}
                    </span>
                  </span>
                  <span className="emp-sb-row__time">{l.owner === "terminal" ? "term" : l.status === "running" ? "run" : ""}</span>
                </button>
              );
            })}
          </div>
        )}

        <div className="emp-sb-section" role="presentation" data-drop={ungroupDrop.over || undefined} {...ungroupDrop.props}>
          <SectionLabel
            action={
              <>
                <button
                  type="button"
                  className="emp-icon-button"
                  aria-label="New group"
                  title="New group"
                  onClick={() => setNaming(true)}
                >
                  <IconFolderPlus />
                </button>
                <button
                  type="button"
                  className="emp-icon-button"
                  aria-label="Filter threads"
                  aria-expanded={showFilters}
                  data-on={filtered || undefined}
                  title="Filter"
                  onClick={() => setShowFilters((v) => !v)}
                >
                  <IconFilter />
                </button>
              </>
            }
          >
            {project ? project.name : "Threads"}
          </SectionLabel>

          {showFilters && (
            <div className="emp-sb-filters" role="presentation">
              <div className="emp-chips" role="group" aria-label="Harness">
                <button type="button" className="emp-chip" aria-pressed={filter.harness === null} onClick={() => setHarness(null)}>
                  All
                </button>
                {HARNESS_FILTERS.map((h) => (
                  <button key={h} type="button" className="emp-chip" aria-pressed={filter.harness === h} onClick={() => setHarness(filter.harness === h ? null : h)}>
                    {h}
                  </button>
                ))}
              </div>
              <select
                className="emp-select"
                aria-label="Project"
                value={filter.projectId ?? ""}
                onChange={(e) => selectProject(e.target.value || null)}
              >
                <option value="">All projects</option>
                {projects.data?.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.threadCount || p.automatedCount})
                  </option>
                ))}
              </select>
              <label className="emp-check">
                <input type="checkbox" checked={filter.includeAutomated} onChange={(e) => setIncludeAutomated(e.target.checked)} />
                Show automated runs
              </label>
            </div>
          )}

          {naming && <NewGroupField onDone={() => setNaming(false)} />}
          {otherGroups.map((g) => (
            <GroupRow key={g.id} group={g} renderThread={renderThread} />
          ))}
          {otherGroups.length > 0 && threads.items.length > 0 && <div className="emp-sb-groupgap" role="presentation" />}

          {threads.status === "idle" && <div className="emp-sb-note">Waiting for empd…</div>}
          {threads.status === "loading" && threads.items.length === 0 && <div className="emp-sb-note">Loading…</div>}
          {threads.status === "error" && threads.items.length === 0 && (
            <ErrorState message={threads.error ?? "Could not load threads"} onRetry={() => void loadThreads()} />
          )}
          {threads.status === "ready" && threads.items.length === 0 && (
            <div className="emp-sb-note">{filter.query || filtered ? "No matching threads" : remoteName ? `No threads yet. Import chats in EMP on ${remoteName}.` : <>No threads yet. <button type="button" className="emp-link" onClick={() => showSection("import")}>Import chats</button></>}</div>
          )}

          {threads.items.map((t, i) => {
            const group = dateGroup(t.updatedAt, now);
            const prev = i > 0 ? dateGroup(threads.items[i - 1]!.updatedAt, now) : null;
            return (
              <div key={t.id} role="presentation">
                {group !== prev && group !== "Today" && (
                  <div className="emp-sb-group" role="presentation">
                    <span>{group}</span>
                  </div>
                )}
                {renderThread(t, null)}
              </div>
            );
          })}
          {hasMoreThreads(threads) && threads.status === "ready" && (
            <button type="button" className="emp-sb-more" disabled={threads.loadingMore} onClick={() => void loadMore()}>
              {threads.loadingMore ? "Loading…" : `Show more (${(threads.total - threads.items.length).toLocaleString()})`}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

interface ThreadRowProps {
  domId: string;
  thread: Thread;
  now: number;
  selected: boolean;
  active: boolean;
  liveStatus: string | null;
  /** The group this row is shown under, if any. */
  groupId: string | null;
  /** 0 for top-level threads, 1+ for subagents. */
  depth?: number;
  expanded?: boolean;
  /** Set when the thread has subagents: shows the expander. */
  onToggle?(id: string): void;
  onOpen(id: string): void;
}

const ThreadRow = memo(function ThreadRow({ domId, thread, now, selected, active, liveStatus, groupId, depth = 0, expanded, onToggle, onOpen }: ThreadRowProps) {
  const edits = useWorkspace((s) => s.titleEdits);
  const draft = useWorkspace((s) => !!s.draftTexts[thread.id] || !!s.drafts[thread.id]?.length);
  return (
    <div
      id={domId}
      data-thread-id={thread.id}
      className="emp-sb-row"
      role="option"
      aria-selected={selected}
      aria-expanded={onToggle ? !!expanded : undefined}
      data-active={active || undefined}
      data-working={liveStatus === "running" || undefined}
      data-depth={depth || undefined}
      draggable
      onDragStart={(e) => dragThread(e, thread.id)}
      onClick={() => onOpen(thread.id)}
      {...marqueeHandlers}
    >
      <span className="emp-sb-bullet" data-status={liveStatus ?? undefined} data-harness={thread.harness} />
      <span className="emp-sb-row__title emp-truncate emp-marquee">
        <span className="emp-marquee__inner">{threadTitle(thread, edits)}</span>
      </span>
      {onToggle && (
        <button
          type="button"
          className="emp-sb-sub"
          aria-label={`${expanded ? "Hide" : "Show"} ${thread.childCount} subagent${thread.childCount === 1 ? "" : "s"}`}
          title={`${thread.childCount} subagent${thread.childCount === 1 ? "" : "s"}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggle(thread.id);
          }}
        >
          <IconChevron open={expanded} />
          <span>{thread.childCount}</span>
        </button>
      )}
      <span className="emp-sb-row__time" data-draft={draft || undefined}>{draft ? "Draft" : formatShort(thread.updatedAt, now)}</span>
      <ThreadMenu thread={thread} groupId={groupId} />
    </div>
  );
});

function AgentsPane() {
  const { remoteName } = useHost();
  const agents = useWorkspace((s) => s.agents);
  const openNew = useWorkspace((s) => s.setNewThreadOpen);
  const openSuki = useWorkspace((s) => s.setSukiOpen);
  const showSection = useWorkspace((s) => s.showSection);
  const runInTerminal = useWorkspace((s) => s.runInTerminal);

  return (
    <div className="emp-sb-scroll">
      <div className="emp-sb-section">
        <SectionLabel
          action={!remoteName &&
            <button type="button" className="emp-sb-link" onClick={() => showSection("agents")}>
              Manage
            </button>
          }
        >
          Agents
        </SectionLabel>
        {agents.status === "loading" && !agents.data && <div className="emp-sb-note">Loading…</div>}
        {agents.data?.map((a) => {
          const chat = CHAT_HARNESSES.includes(a.harness);
          if (remoteName && !chat && !a.coordinator) return null;
          return (
            <button
              key={a.id}
              type="button"
              className="emp-sb-row emp-sb-row--agent"
              title={a.coordinator ? "Ask Suki" : chat ? `New thread with ${a.name}` : `Open ${a.name} in a terminal (chat with ${a.harness} isn't supported yet)`}
              onClick={() => {
                if (a.coordinator) openSuki(true);
                else if (chat) {
                  openNew(true, a.id);
                } else if (a.harness === "shell") void runInTerminal("zsh", ["-l"], a.cwd, a.name);
                else void runInTerminal(TERMINAL_PROGRAMS[a.harness] ?? a.harness, [], a.cwd, a.name);
              }}
            >
              <span className="emp-sb-row__title emp-truncate">{a.name}</span>
              <HarnessBadge harness={a.harness} />
            </button>
          );
        })}
      </div>
    </div>
  );
}
