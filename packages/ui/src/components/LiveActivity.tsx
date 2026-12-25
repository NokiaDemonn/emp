import { useLayoutEffect, useRef, useState } from "react";
import { IconChevron, IconSuki } from "./icons";
import { ClampedText } from "./common";
import { scheduleDone, stripMarkdown } from "../lib/format";
import type { LiveView } from "../store/workspace";
import { Markdown } from "./Markdown";

/** Characters shown before "Show all" in expanded tool output and long messages. */
export const LONG_TEXT_LIMIT = 20_000;

function WorkingDots() {
  return <span className="emp-working__dots" aria-hidden="true"><span /><span /><span /></span>;
}

function ToolOutput({ text }: { text: string }) {
  const output = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const el = output.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  return (
    <div className="emp-msg emp-collapsible" data-kind="toolResult" data-streaming="true">
      <pre className="emp-pre emp-mono" ref={output} onScroll={({ currentTarget: el }) => {
        following.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
      }}>{text.slice(-4000)}</pre>
    </div>
  );
}

/** Show the current driver block, falling back to a status while the harness is quiet. */
export function LiveActivity({ partial, status, suki }: { partial: LiveView["partial"]; status: string | null; suki?: boolean }) {
  return (
    <>
      {partial?.kind === "assistant" && (
        <div className={suki ? "emp-suki__msg emp-msg" : "emp-msg"} data-kind="assistant" data-streaming="true">
          <Markdown className="emp-prose" text={scheduleDone(partial.text).text} />
        </div>
      )}
      {partial?.kind === "thinking" && (
        <Collapsible
          kind="thinking"
          label="Thinking"
          preview={stripMarkdown(partial.text.slice(-180)).replace(/\s+/g, " ").trim()}
          body={partial.text}
          markdown
          streaming
        />
      )}
      {partial?.kind === "tool" && <ToolOutput text={partial.text} />}
      {status && !partial && (
        <div className="emp-working" role="status">
          {suki ? <IconSuki /> : <WorkingDots />}
          {status}
        </div>
      )}
    </>
  );
}

interface CollapsibleProps {
  kind: string;
  label: string;
  preview: string;
  body: string;
  mono?: boolean;
  markdown?: boolean;
  error?: boolean;
  streaming?: boolean;
}

/** Collapsed by default; the body is only rendered once expanded. */
export function Collapsible({ kind, label, preview, body, mono, markdown, error, streaming }: CollapsibleProps) {
  const [open, setOpen] = useState(false);
  return (
    <div className="emp-msg emp-collapsible" data-kind={kind} data-error={error || undefined} data-streaming={streaming || undefined}>
      <button type="button" className="emp-collapsible__toggle" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <span className="emp-collapsible__chevron">
          <IconChevron open={open} />
        </span>
        {streaming && <WorkingDots />}
        <span className="emp-collapsible__label">{label}</span>
        {!open && preview && (
          <span className="emp-collapsible__preview emp-truncate" data-orion-ui="muted">
            {preview}
          </span>
        )}
      </button>
      {open &&
        (markdown ? (
          <Markdown className="emp-collapsible__body" text={body} limit={LONG_TEXT_LIMIT} />
        ) : (
          <ClampedText className={mono ? "emp-pre emp-mono" : "emp-msg__text"} text={body} limit={LONG_TEXT_LIMIT} />
        ))}
    </div>
  );
}
