import { useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { IconChevron } from "./icons";
import { PhoneSheet, useCompact } from "./PhoneSheet";

export interface PickerOption {
  id: string;
  label: string;
  detail?: ReactNode;
  /** Group heading shown above the first option of each group. */
  group?: string;
  disabled?: boolean;
}

/** Lists longer than this get a filter box. */
const FILTER_AT = 8;

interface DefaultChoice {
  value: string | null;
  onChange(id: string | null): void;
}

/**
 * Quiet text button that opens a menu above it (composer pickers, like Hermes's model picker).
 * Closes on selection, Escape or focus leaving; no window-level listeners.
 */
export function Picker(props: {
  label: ReactNode;
  title?: string;
  options: PickerOption[];
  value: string | null;
  onChange(id: string): void;
  onOpen?(): void;
  defaultChoice?: DefaultChoice;
}) {
  const [open, setOpen] = useState(false);
  const compact = useCompact();
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  // The model and effort buttons can sit at the far edge of a narrow pane.
  // Keep the menu aligned with its button until it reaches the composer's edge.
  useLayoutEffect(() => {
    const trigger = root.current;
    if (!open || compact || !trigger) return;
    const bar = trigger.closest(".emp-composer__controls, .emp-composer__meta");
    const menu = trigger.querySelector<HTMLElement>(".emp-menu");
    if (!bar || !menu) return;
    const place = () => {
      const bounds = bar.getBoundingClientRect();
      menu.style.maxWidth = bounds.width + "px";
      const remaining = bounds.right - trigger.getBoundingClientRect().left;
      menu.style.left = Math.min(0, remaining - menu.offsetWidth) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(bar);
    observer.observe(trigger);
    return () => observer.disconnect();
  }, [open, compact]);
  const q = query.trim().toLowerCase();
  const shown = q
    ? props.options.filter((o) => o.label.toLowerCase().includes(q) || o.id.toLowerCase().includes(q) || o.group?.toLowerCase().includes(q))
    : props.options;
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!root.current?.contains(e.relatedTarget as Node | null)) setOpen(false);
  };
  const menu = open && (
    <div className="emp-menu" data-defaults={props.defaultChoice ? "" : undefined} role={props.defaultChoice ? "group" : "listbox"} aria-label={props.title}>
      {props.options.length > FILTER_AT && (
        <input
          className="emp-menu__filter"
          aria-label="Filter"
          placeholder="Filter…"
          value={query}
          autoFocus={!compact}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            const first = shown.find((o) => !o.disabled);
            if (e.key === "Enter" && first && !e.nativeEvent.isComposing) {
              e.preventDefault();
              props.onChange(first.id);
              setOpen(false);
              setQuery("");
            }
          }}
        />
      )}
      {shown.length === 0 && <div className="emp-menu__empty">No matches</div>}
      {shown.map((o, i) => (
        <MenuOption
          key={o.id}
          option={o}
          heading={o.group && o.group !== shown[i - 1]?.group ? o.group : undefined}
          selected={o.id === props.value}
          defaultChoice={props.defaultChoice}
          onPick={() => {
            props.onChange(o.id);
            setOpen(false);
            setQuery("");
          }}
        />
      ))}
    </div>
  );
  return (
    <div ref={root} className="emp-picker" onBlur={compact ? undefined : onBlur} onKeyDown={(e) => {
      if (open && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        root.current?.querySelector<HTMLButtonElement>(".emp-picker__button")?.focus({ preventScroll: true });
      }
    }}>
      <button
        type="button"
        className="emp-picker__button"
        aria-haspopup={props.defaultChoice ? undefined : "listbox"}
        aria-expanded={open}
        title={props.title}
        aria-label={compact && props.title && typeof props.label === "string" ? `${props.title}, ${props.label}` : undefined}
        onClick={(e) => {
          // WebKit on macOS doesn't focus clicked buttons. Keep focus inside the picker
          // so its blur handler can distinguish an outside click from a menu selection.
          e.currentTarget.focus({ preventScroll: true });
          if (!open) props.onOpen?.();
          setQuery("");
          setOpen((v) => !v);
        }}
      >
        <span className="emp-truncate">{props.label}</span>
        <IconChevron open />
      </button>
      {compact && menu ? <PhoneSheet title={props.title ?? "Choose"} close={() => setOpen(false)}>{menu}</PhoneSheet> : menu}
    </div>
  );
}

const EFFORT_LABELS: Record<string, string> = {
  none: "None", off: "Off", minimal: "Minimal", low: "Low", medium: "Medium",
  high: "High", xhigh: "Extra high", max: "Max", ultra: "Ultra", persistent: "Persistent",
};

export function EffortPicker({ levels, value, onChange }: {
  levels?: string[];
  value: string | null | undefined;
  onChange(level: string): void;
}) {
  if (!levels?.length) return null;
  const current = value && levels.includes(value) ? value : "default";
  return (
    <Picker
      label={current === "default" ? "Effort" : (EFFORT_LABELS[current] ?? current)}
      title="Reasoning effort for the next turn"
      value={current}
      onChange={onChange}
      options={[{ id: "default", label: "Default" }, ...levels.map((level) => ({ id: level, label: EFFORT_LABELS[level] ?? level }))]}
    />
  );
}

function MenuOption({ option: o, heading, selected, onPick, defaultChoice }: {
  option: PickerOption;
  heading?: string;
  selected: boolean;
  onPick(): void;
  defaultChoice?: DefaultChoice;
}) {
  const item = (
    <button
      type="button"
      {...(defaultChoice ? { "aria-pressed": selected } : { role: "option", "aria-selected": selected })}
      disabled={o.disabled}
      className="emp-menu__item"
      // In WebKit a mouse press can blur the filter without focusing this button.
      // That unmounts the menu before click fires; retain focus until selection.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onPick}
    >
      <span className="emp-menu__label emp-truncate">{o.label}</span>
      {o.detail && <span className="emp-menu__detail emp-truncate">{o.detail}</span>}
    </button>
  );
  const isDefault = defaultChoice?.value === o.id;
  return (
    <>
      {heading && <div className="emp-menu__group">{heading}</div>}
      {defaultChoice ? (
        <div className="emp-menu__choice">
          {item}
          <button
            type="button"
            className="emp-menu__default"
            aria-label={`Set ${o.label} as default for new threads`}
            aria-pressed={isDefault}
            title={isDefault ? "Use automatic selection for new threads" : `Use ${o.label} for new threads`}
            disabled={o.disabled}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => defaultChoice.onChange(isDefault ? null : o.id)}
          >
            {isDefault ? "Default" : "Set default"}
          </button>
        </div>
      ) : item}
    </>
  );
}
