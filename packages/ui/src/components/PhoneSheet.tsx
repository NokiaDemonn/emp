import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { IconClose } from "./icons";

/** Each phone workspace owns its overlays, including inside an embedded host. */
export const CompactRoot = createContext<HTMLElement | null>(null);
export const useCompact = () => useContext(CompactRoot) !== null;

/** Mount outside scroll containers so neither a keyboard nor a scrolled row
 * can clip the menu. Preserve the parent view and its scroll position. */
export function PhoneSheet({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
  const root = useContext(CompactRoot);
  const sheet = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = sheet.current;
    if (!root || !el) return;
    const last = root.ownerDocument.activeElement;
    const siblings = Array.from(root.children).filter((s): s is HTMLElement => s instanceof HTMLElement && s !== el && !s.inert);
    for (const s of siblings) s.inert = true;
    if (!el.contains(root.ownerDocument.activeElement)) el.focus({ preventScroll: true });
    return () => {
      for (const s of siblings) s.inert = false;
      if (last instanceof HTMLButtonElement && last.isConnected) last.focus({ preventScroll: true });
    };
  }, [root]);
  if (!root) return null;
  return createPortal(
    <div className="emp-sheet" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={sheet}
      onClick={(e) => { e.stopPropagation(); if (e.target === e.currentTarget) close(); }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") { e.preventDefault(); close(); }
      }}>
      <div className="emp-sheet__panel">
        <header><strong>{title}</strong>
          <button type="button" className="emp-icon-button" aria-label={`Close ${title.toLowerCase()}`} onClick={close}><IconClose /></button>
        </header>
        <div className="emp-sheet__body">{children}</div>
      </div>
    </div>,
    root,
  );
}
