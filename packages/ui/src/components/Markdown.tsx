import { createContext, Fragment, memo, useContext, useMemo, useState, type ReactNode } from "react";
import { Lexer, type Token, type Tokens } from "marked";
import { fileLinkPath } from "../lib/fileLink";
import { taskOffsets } from "../lib/noteTasks";
import { filePreview, signIn, webPreview } from "../preview/model";
import { useHost, useWorkspaceStore } from "../store/context";

/** Each transcript resolves relative links from its own thread, including in Suki. */
export const MarkdownDirectory = createContext<string | null>(null);

/**
 * Agent replies as Markdown (GFM: headings, lists, tasks, tables, code, quotes, links).
 * `marked` only tokenizes; every node is built here as a React element, so agent text never
 * becomes HTML: raw HTML in a reply shows as text, and images show as links (the sandbox only
 * loads data/blob images anyway).
 */
export const Markdown = memo(function Markdown({ text, limit, className }: { text: string; limit?: number; className?: string }) {
  const [full, setFull] = useState(false);
  const clipped = limit !== undefined && !full && text.length > limit;
  const tokens = useMemo(() => lex(clipped ? `${text.slice(0, limit)}…` : text), [text, clipped, limit]);
  return (
    <>
      <div className={className ? `emp-md ${className}` : "emp-md"}>
        <Blocks tokens={tokens} />
      </div>
      {limit !== undefined && text.length > limit && (
        <button type="button" className="emp-link" onClick={() => setFull((v) => !v)}>
          {full ? "Show less" : `Show all (${text.length.toLocaleString()} chars)`}
        </button>
      )}
    </>
  );
});

function lex(text: string): Token[] {
  try {
    return Lexer.lex(text, { gfm: true, breaks: false });
  } catch {
    return [{ type: "paragraph", raw: text, text, tokens: [{ type: "text", raw: text, text }] }];
  }
}

/** Only owner-authored notes allow edits. Transcript checkboxes stay passive. */
export function NotePreview({ text, change }: { text: string; change(text: string): void }) {
  const tokens = useMemo(() => lex(text), [text]);
  const offsets = useMemo(() => taskOffsets(text, tokens), [text, tokens]);
  const task = (item: Tokens.ListItem) => {
    const at = offsets.get(item);
    if (at === undefined) return null;
    return <input type="checkbox" className="emp-note-check" checked={!!item.checked}
      aria-label={item.text.split("\n", 1)[0] || "Task"}
      onChange={() => change(text.slice(0, at) + (item.checked ? " " : "x") + text.slice(at + 1))} />;
  };
  return <div className="emp-md emp-note-read"><Blocks tokens={tokens} task={task} /></div>;
}

type Task = (item: Tokens.ListItem) => ReactNode;

function Blocks({ tokens, task }: { tokens: Token[]; task?: Task }) {
  return (
    <>
      {tokens.map((t, i) => (
        <Block key={i} token={t} task={task} />
      ))}
    </>
  );
}

function Block({ token: t, task }: { token: Token; task?: Task }): ReactNode {
  switch (t.type) {
    case "space":
    case "def":
      return null;
    case "heading": {
      const h = t as Tokens.Heading;
      const Tag = (`h${Math.min(Math.max(h.depth, 1), 4)}` as "h1" | "h2" | "h3" | "h4");
      return (
        <Tag className="emp-md__h">
          <Inline tokens={h.tokens} />
        </Tag>
      );
    }
    case "paragraph":
      return (
        <p>
          <Inline tokens={(t as Tokens.Paragraph).tokens} />
        </p>
      );
    case "text": {
      // Block-level text: the body of a tight list item.
      const x = t as Tokens.Text;
      return x.tokens ? <Inline tokens={x.tokens} /> : x.text;
    }
    case "code":
      return <CodeBlock code={(t as Tokens.Code).text} lang={(t as Tokens.Code).lang ?? ""} />;
    case "blockquote":
      return (
        <blockquote>
          <Blocks tokens={(t as Tokens.Blockquote).tokens} />
        </blockquote>
      );
    case "list": {
      const l = t as Tokens.List;
      const items = l.items.map((item, i) => (
        <li key={i} data-task={item.task ? (item.checked ? "done" : "open") : undefined}>
          {item.task && (task?.(item) ?? <span className="emp-md__check" aria-label={item.checked ? "Done" : "Not done"} />)}
          <Blocks tokens={item.tokens.filter((x) => x.type !== "checkbox")} task={task} />
        </li>
      ));
      return l.ordered ? (
        <ol start={typeof l.start === "number" && l.start !== 1 ? l.start : undefined} data-loose={l.loose || undefined}>
          {items}
        </ol>
      ) : (
        <ul data-loose={l.loose || undefined}>{items}</ul>
      );
    }
    case "table": {
      const tb = t as Tokens.Table;
      return (
        <div className="emp-md__table">
          <table>
            <thead>
              <tr>
                {tb.header.map((c, i) => (
                  <th key={i} style={c.align ? { textAlign: c.align } : undefined}>
                    <Inline tokens={c.tokens} />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tb.rows.map((row, r) => (
                <tr key={r}>
                  {row.map((c, i) => (
                    <td key={i} style={c.align ? { textAlign: c.align } : undefined}>
                      <Inline tokens={c.tokens} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    }
    case "hr":
      return <hr />;
    case "html":
      return <p className="emp-md__raw">{(t as Tokens.HTML).text}</p>;
    default:
      return "tokens" in t && Array.isArray(t.tokens) ? <Inline tokens={t.tokens as Token[]} /> : (t.raw ?? null);
  }
}

function Inline({ tokens, links = true }: { tokens: Token[] | undefined; links?: boolean }) {
  if (!tokens) return null;
  return (
    <>
      {tokens.map((t, i) => (
        <Fragment key={i}>{inline(t, links)}</Fragment>
      ))}
    </>
  );
}

// Replies often put a live dev URL in backticks or omit its protocol. Leave
// prose, commands and the labels of existing links alone.
function localLinks(text: string): ReactNode {
  if (!text.includes(":")) return text;
  const matches = /(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):\d{1,5}(?![\w:])(?:[/?#][^\s<>"']*)?/gi;
  let offset = 0;
  const parts: ReactNode[] = [];
  for (const m of text.matchAll(matches)) {
    if (m.index > 0 && /[\w./:@-]/.test(text[m.index - 1]!)) continue;
    const href = m[0].replace(/[.,;:!?)\]}]+$/, "");
    if (!webPreview(href)) continue;
    parts.push(text.slice(offset, m.index), <ExternalLink key={m.index} href={href}>{href}</ExternalLink>);
    offset = m.index + href.length;
  }
  return offset ? [...parts, text.slice(offset)] : text;
}

function inline(t: Token, links: boolean): ReactNode {
  switch (t.type) {
    case "text": {
      const x = t as Tokens.Text;
      return x.tokens ? <Inline tokens={x.tokens} links={links} /> : links ? localLinks(x.text) : x.text;
    }
    case "escape":
      return (t as Tokens.Escape).text;
    case "strong":
      return (
        <strong>
          <Inline tokens={(t as Tokens.Strong).tokens} links={links} />
        </strong>
      );
    case "em":
      return (
        <em>
          <Inline tokens={(t as Tokens.Em).tokens} links={links} />
        </em>
      );
    case "del":
      return (
        <del>
          <Inline tokens={(t as Tokens.Del).tokens} links={links} />
        </del>
      );
    case "codespan": {
      const text = (t as Tokens.Codespan).text;
      const code = <code className="emp-md__code-inline">{text}</code>;
      const file = /^(?:file:\/|\/|~\/|\.{1,2}\/)/i.test(text) && filePreview(fileLinkPath(text, "/") ?? "");
      if (!links || (!file && (/\s/.test(text) || !webPreview(text)))) return code;
      return <ExternalLink href={text}>{code}</ExternalLink>;
    }
    case "br":
      return <br />;
    case "link": {
      const l = t as Tokens.Link;
      return (
        <ExternalLink key={l.href} href={l.href}>
          <Inline tokens={l.tokens} links={false} />
        </ExternalLink>
      );
    }
    case "image": {
      const im = t as Tokens.Image;
      return <ExternalLink key={im.href} href={im.href}>{im.text || im.href}</ExternalLink>;
    }
    case "html":
      return (t as Tokens.HTML).text;
    default:
      return t.raw ?? null;
  }
}

/** Never navigate the transcript itself, or put a local path in a browser href. */
function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  const host = useHost();
  const cwd = useContext(MarkdownDirectory);
  const store = useWorkspaceStore();
  const [error, setError] = useState("");
  const web = webPreview(href);
  const path = !web && host.openFile ? fileLinkPath(href, cwd) : null;
  const target = host.preview && (path ? filePreview(path) : web && !signIn(web.value) ? web : null);
  if (!path && (!web || (!host.openExternal && !target))) return <span title={href}>{children}</span>;

  async function open(modified: boolean, external = false) {
    setError("");
    try {
      if (!modified && !external && target) store.getState().openPreview(target);
      else if (path) await host.openFile?.(path, modified);
      else if (web && (await host.openExternal?.(web.value)) === false) setError("Couldn't open the browser.");
    } catch (err) {
      setError(typeof err === "string" && err ? err : "Couldn't open this link.");
    }
  }
  return (
    <>
      {path ? (
        <button
          type="button"
          role="link"
          className="emp-md__link"
          title={`${path}\n⌘-click to show in Finder${target ? "\nShift-click to open in the default app" : ""}`}
          onClick={(e) => void open(e.metaKey || e.ctrlKey, e.shiftKey)}
        >
          {children}
        </button>
      ) : (
        <a
          className="emp-md__link"
          href={/^https?:/i.test(href) ? href : web?.value}
          title={target ? href + "\n⌘-click to open in your browser" : href}
          onClick={(e) => {
            e.preventDefault();
            void open(e.metaKey || e.ctrlKey || e.shiftKey);
          }}
        >
          {children}
        </a>
      )}
      {error && <span className="emp-md__link-error" role="alert"> ({error})</span>}
    </>
  );
}

function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const host = useHost();
  const [copied, setCopied] = useState(false);
  const label = lang.split(/\s/)[0] ?? "";
  return (
    <div className="emp-md__code">
      <div className="emp-md__code-bar">
        <span>{label || "code"}</span>
        {host.clipboard && (
          <button
            type="button"
            className="emp-md__copy"
            onClick={() => {
              void host.clipboard?.write(code).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              });
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        )}
      </div>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}
