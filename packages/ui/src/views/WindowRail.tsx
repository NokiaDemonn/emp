import { useEffect, useId, useState, type CSSProperties, type MouseEvent } from "react";
import { IconClose, IconExpand, IconMinimize, IconRestore } from "../components/icons";
import type { EmpWindowControls } from "../host";
import { isHex, luminance } from "../lib/color";
import { useWorkspace } from "../store/context";
import { WorkspaceMenu } from "./WorkspaceMenu";
import { AppActions } from "./TabBar";

/** Only the rail and unused title-bar space are drag handles. */
export function dragWindow(event: MouseEvent, controls: EmpWindowControls) {
  if (event.button !== 0 || event.ctrlKey || event.defaultPrevented) return;
  const target = event.target;
  if (!(target instanceof Element) || !target.closest(".emp-window-rail, .emp-tabbar, .emp-sb-head")) return;
  if (target.closest(".emp-workspace-menu, .emp-slit-target, button, a, input, textarea, select, [role=tab], [contenteditable]")) return;
  event.preventDefault();
  if (event.detail === 2) controls.toggleMaximize();
  else controls.startDragging();
}

export function WindowRail({ controls }: { controls: EmpWindowControls }) {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => controls.onMaximizedChange(setMaximized), [controls]);
  const menuId = useId();
  const accent = useWorkspace((s) => s.settings.accent);
  // Shade the expanded area for pale custom highlights, leaving the notch itself unchanged.
  const brightness = isHex(accent) ? Math.min(1, 1.16 - luminance(accent) * 0.7) : 1;
  const sizeAction = maximized ? "Restore" : "Expand";

  return (
    <div className="emp-window-rail" style={{ "--emp-menu-brightness": brightness } as CSSProperties}>
      <div className="emp-window-controls" role="group" aria-label="Window controls">
        <button type="button" className="emp-icon-button" aria-label="Minimize window" title="Minimize" onClick={controls.minimize}>
          <IconMinimize />
        </button>
        <button type="button" className="emp-icon-button" aria-label={`${sizeAction} window`} title={sizeAction} onClick={controls.toggleMaximize}>
          {maximized ? <IconRestore /> : <IconExpand />}
        </button>
        <button type="button" className="emp-icon-button" aria-label="Close window" title="Close" onClick={controls.close}>
          <IconClose />
        </button>
      </div>
      <WorkspaceMenu railId={menuId} />
      <div className="emp-window-tools">
        <label className="emp-slit-target" htmlFor={menuId} aria-hidden="true" onMouseDown={(e) => e.preventDefault()}>
          <svg className="emp-window-slit" viewBox="0 0 32 9" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            <path d="M0 4H20C30 4 31 2 31 0H32V9H31C31 7 30 5 20 5H0Z" fill="currentColor" />
          </svg>
        </label>
        <AppActions />
      </div>
    </div>
  );
}
