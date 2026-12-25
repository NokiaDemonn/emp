import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown, MarkdownDirectory } from "./Markdown";
import type { EmpHost } from "../host";
import { WorkspaceProvider } from "../store/context";

function html(text: string, actions: Partial<EmpHost> = {}, cwd: string | null = null) {
  const host: EmpHost = {
    kind: "browser", notify() {}, prefs: { get: async () => undefined, set: async () => {} },
    theme: { get: () => ({}), subscribe: () => () => {} }, ...actions,
  };
  return renderToStaticMarkup(
    <WorkspaceProvider store={null as never} host={host} client={null as never}>
      <MarkdownDirectory value={cwd}><Markdown text={text} /></MarkdownDirectory>
    </WorkspaceProvider>,
  );
}

describe("Markdown", () => {
  it("renders emphasis, code, lists and tables as elements", () => {
    const out = html("**Bold** and `code`\n\n- [x] done\n- two\n\n| a | b |\n|---|--:|\n| 1 | 2 |\n\n```ts\nx < y\n```");
    expect(out).toContain("<strong>Bold</strong>");
    expect(out).toContain('<code class="emp-md__code-inline">code</code>');
    expect(out).toContain('<li data-task="done">');
    expect(out).toContain("<table>");
    expect(out).toContain('style="text-align:right"');
    expect(out).toContain("<code>x &lt; y</code>");
    expect(out).not.toContain("**");
  });

  it("never turns agent text into HTML", () => {
    const out = html('<img src=x onerror="alert(1)"> and <b>hi</b>\n\n<script>alert(1)</script>');
    expect(out).not.toContain("<img");
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<b>");
    expect(out).toContain("&lt;script&gt;");
  });

  it("keeps web links when file opening isn't available, without styling inert links as clickable", () => {
    const out = html("[site](https://x.io) [file](/etc/passwd) ![pic](https://x.io/a.png) [js](javascript:alert(1))", { openExternal() {} });
    expect(out).toContain('<a class="emp-md__link" href="https://x.io"');
    expect(out).not.toContain('href="/etc/passwd"');
    expect(out).not.toContain('href="javascript:');
    expect(out).not.toContain("<img");
    expect(out.match(/class="emp-md__link"/g)).toHaveLength(2);
  });

  it("renders local outputs as keyboard links, without navigating to file URLs or loading images", () => {
    const out = html("[Cover image](</Movies/Suki Red - Cover.png>) · [Silent version](file:///Movies/Silent%20version.mp4) · [Editable project](project.zip) ![image](~/pic.png)", { openFile: async () => {} }, "/work");
    expect(out.match(/<button type="button" role="link"/g)).toHaveLength(4);
    for (const path of ["/Movies/Suki Red - Cover.png", "/Movies/Silent version.mp4", "/work/project.zip", "~/pic.png"]) {
      expect(out).toContain(`title="${path}`);
    }
    expect(out).not.toContain("href=");
    expect(out).not.toContain("<img");
  });

  it("recognizes bare project servers and inline output paths without nesting links or linking commands", () => {
    const out = html("Try localhost:5173/p?q=4, `http://127.0.0.1:4010/` and `./public/index.html`. [`localhost:3000`](https://example.org) `curl http://localhost:9030` example.localhost:6000", {
      openExternal() {}, openFile: async () => {}, preview: { mount() { throw new Error("must be click-driven"); } },
    }, "/work");
    expect(out).toContain('href="http://localhost:5173/p?q=4"');
    expect(out).toContain('href="http://127.0.0.1:4010/"');
    expect(out).toContain('title="/work/public/index.html');
    expect(out).toContain('href="https://example.org"');
    expect(out.match(/class="emp-md__link"/g)).toHaveLength(4);
    expect(out.match(/⌘-click to open in your browser/g)).toHaveLength(3);
    expect(out).toContain("Shift-click to open in the default app");
  });

  it("keeps arbitrary schemes, remote file hosts and anchors inert even on Mac", () => {
    const out = html("[js](javascript:alert(1)) [custom](app:run/file.txt) [cmd](data:text/html,hi) [remote](file://other/file.png) [anchor](#here) [net](//host/a.png)", { openFile: async () => {}, openExternal() {} }, "/work");
    expect(out).not.toContain("emp-md__link");
    expect(out).not.toContain("href=");
  });
});
