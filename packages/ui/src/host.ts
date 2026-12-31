// The one injected interface between @emp/ui and whatever hosts it (FOUNDATION §4a, rule 1).
// Desktop implements it with browser/Tauri APIs; the Orion plugin over `window.orion`.
// The transport is NOT part of the host: the host builds an `EmpClient` from its own
// `TransportFactory` and passes the client to <EmpWorkspace> next to the host.

import type { NoteSuggestParams, NoteText, PromptReview, PromptReviewParams } from "@emp/protocol";

export type EmpHostKind = "emp-desktop" | "orion-plugin" | "browser";

export interface Disposable {
  dispose(): void;
}

/** Small persistent key/value store for UI preferences. Values must be JSON-serializable. */
export interface KeyValueStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
}

/** Overrides for `--emp-*` CSS variables, e.g. mapped from Orion's appearance snapshot. */
export interface EmpThemeSource {
  get(): Record<string, string>;
  /** Returns an unsubscribe function. */
  subscribe(cb: (vars: Record<string, string>) => void): () => void;
}

export interface EmpCommand {
  id: string;
  title: string;
  /** Display hint, e.g. "Mod+K". The host owns actual key handling. */
  keybinding?: string;
  run(): void;
}

export interface EmpClipboard {
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

/** Supplied only by a host that draws its window frame inside the workspace. */
export interface EmpWindowControls {
  minimize(): void;
  toggleMaximize(): void;
  close(): void;
  startDragging(): void;
  /** Reports the initial state and subsequent changes. Returns an unsubscribe function. */
  onMaximizedChange(cb: (maximized: boolean) => void): () => void;
}

/** Partial and final events contain the transcript of the entire recording, including earlier phrases. */
export type DictationUpdate = {
  kind: "listening" | "partial" | "finishing" | "final" | "cancelled" | "error";
  text: string;
};
export interface DictationSession {
  finish(): void;
  cancel(): void;
}

export type PreviewTarget = { kind: "file" | "web"; value: string };
export type PreviewStatus = {
  loading: boolean;
  url?: string;
  title?: string;
  back?: boolean;
  forward?: boolean;
  error?: string;
};
export interface PreviewSession extends Disposable {
  navigate(action: "back" | "forward" | "reload"): void;
  /** Resize or suspend the content surface without reloading the project. */
  layout(width: number | null, hidden: boolean): void;
  snapshot?(): Promise<Blob>;
}
export interface PreviewHost {
  /** Only the host can create a browsing context. Never expose workspace credentials to it. */
  mount(element: HTMLElement, target: PreviewTarget, report: (status: PreviewStatus) => void): PreviewSession;
  /** An explicitly opened, validated local picture. Only use as an image source. */
  readImage?(path: string): Promise<Blob>;
  pickFile?(): Promise<string | null>;
}

export interface Computer {
  id: string;
  name: string;
  dns: string;
  online: boolean;
}

export interface DeviceSwitcher {
  /** On a phone, a null Mac means the browser loaded EMP directly from Windows. */
  phone?: {
    mac: string | null;
    macs: string[];
    computer(name: string): Computer | null;
    suggested?: string;
    forget(name: string): void;
  };
  current: string | null;
  sessions: (Computer & { status: "ready" | "closed" | "connecting" | "error" })[];
  list(): Promise<Computer[]>;
  select(id: string | null): void;
  connect(peer: Computer, code: string, signal: AbortSignal): Promise<void>;
  /** Open EMP Screen in a separate native Mac window. */
  viewScreen?(id: string): Promise<void>;
  disconnect(id: string): void;
}

export interface EmpHost {
  /** Incoming native capabilities stay with the local workspace. */
  remoteName?: string;
  preview?: PreviewHost;
  /** Desktop can use its bundled one-shot reviewer independently of the running login item. */
  reviewPrompt?(params: PromptReviewParams): Promise<PromptReview>;
  /** Propose text for one note without requiring a restart of the running coordinator. */
  suggestNote?(params: NoteSuggestParams): Promise<NoteText>;
  /** Only available when this host provides voice input. Start from a user gesture. */
  dictate?(report: (update: DictationUpdate) => void): DictationSession;
  kind: EmpHostKind;
  windowControls?: EmpWindowControls;
  /** System notification. `onClick` runs when the user clicks it (hosts that can route clicks). */
  notify(title: string, body?: string, onClick?: () => void): void;
  /** Notification permission: "granted" | "denied" | "default" (not asked yet). Absent = always allowed. */
  notificationPermission?(): "granted" | "denied" | "default";
  /** Ask for notification permission; must be called from a click. */
  requestNotifications?(): Promise<boolean>;
  prefs: KeyValueStore;
  theme: EmpThemeSource;
  /** Desktop only; the Orion plugin declares commands in its manifest instead. */
  registerCommand?(cmd: EmpCommand): Disposable;
  setBadge?(count: number): void;
  /** Web links only. Native hosts can report a failure to launch the browser. */
  openExternal?(url: string): void | Promise<boolean>;
  /** Local files on the host Mac. A modified click reveals the target in Finder. */
  openFile?(path: string, reveal: boolean): Promise<void>;
  clipboard?: EmpClipboard;
  /** A user-initiated download. Hosts without a file picker can leave this out. */
  download?(name: string, data: Blob): void | Promise<boolean>;
}
