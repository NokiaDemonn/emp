import type { DevServer } from "@emp/protocol";
import { describe, expect, it } from "vitest";
import { address, filePreview, imagePath, localSites, signIn, visit, webPreview } from "./model";

describe("Preview destinations", () => {
  it("supports an address, bare local port, or a local project file on Mac", () => {
    expect(address("  5173 ", null, false)?.value).toBe("http://localhost:5173/");
    expect(address("127.0.0.1:3000/a", null, false)?.value).toBe("http://127.0.0.1:3000/a");
    expect(address("[::1]:9000", null, false)?.value).toBe("http://[::1]:9000/");
    expect(address("example.org/docs", "/project", true)?.value).toBe("https://example.org/docs");
    expect(address("./site/My%20Page.HTML", "/project", true)?.value).toBe("/project/site/My Page.HTML");
    expect(address("file:///tmp/page.pdf", null, true)?.value).toBe("/tmp/page.pdf");
    expect(address("https://example.org/app.pdf", "/project", true)?.kind).toBe("web");
    expect(address("~/Videos/clip.mp4", null, true)?.kind).toBe("file");
    expect(address("/tmp/picture.png", "/work", false)).toBeNull();
    expect(address("99999", null, true)).toBeNull();
    expect(address("0", null, true)).toBeNull();
  });

  it("only gives local picture files the image viewer", () => {
    for (const ext of ["PNG", "jpg", "JpEg", "webp", "avif", "heic", "bmp", "tiff", "tif", "gif", "ico", "svg"]) {
      const path = "~/Downloads/test screenshot." + ext;
      expect(imagePath(filePreview(path)!)).toBe(path);
    }
    expect(imagePath(webPreview("https://example.org/image.png")!)).toBeUndefined();
    expect(imagePath(filePreview("/tmp/image.png.html")!)).toBeUndefined();
    expect(imagePath(filePreview("/tmp/report.pdf")!)).toBeUndefined();
    expect(imagePath()).toBeUndefined();
  });

  it("rejects ambiguous schemes, credentials, control characters and remote file URLs", () => {
    for (const unsafe of ["javascript:alert(1)", "data:text/plain,hi", "tauri://localhost", "https://u:p@site.test",
      "http://localhost:99999/", "//remote/photo.png", "https://s.test\\@t.test", "https://x\n.test", "file://other/hi.pdf"]) {
      expect(webPreview(unsafe)).toBeNull();
      expect(address(unsafe, "/work", true)).toBeNull();
    }
    for (const file of ["//server/clip.mp4", "~//site.html", "page.html", "/tmp/ok.mp3.command", "/etc/passwd", "/tmp/a.js", "/tmp/a\n.svg"]) {
      expect(filePreview(file)).toBeNull();
    }
  });

  it("recognizes authentication links that should stay in the user's browser", () => {
    for (const url of ["https://auth.example.net/start", "https://example.net/oauth2/auth", "https://example.net/login?return=/",
      "https://example.net/start?client_id=abc&response_type=code"]) expect(signIn(url)).toBe(true);
    expect(signIn("https://docs.example.net/login-help")).toBe(false);
    expect(signIn("http://localhost:8080/")).toBe(false);
  });

  it("offers only the current project’s dev ports, without duplicates", () => {
    const server = (cwd: string | null, ports: number[], kind: DevServer["kind"] = "dev", protectedProcess = false): DevServer => ({
      pid: 1, ppid: 0, name: "Site", command: "vite", cwd, ports, exposed: false, kind, connections: 0, startedAt: 0,
      memory: 0, terminalId: null, protected: protectedProcess,
    });
    const servers = [server("/a", [5173, 0, -1]), server("/a/web", [5173, 8080]), server("/abc", [1234]),
      server(null, [18]), server("/a", [123], "service"), server("/a", [33], "dev", true)];
    expect(localSites(servers, null)).toEqual([]);
    expect(localSites(servers, "/a/").map((s) => s.value)).toEqual(["http://localhost:5173", "http://localhost:8080"]);
  });

  it("bounds per-tab history and discards the forward branch on a new visit", () => {
    let page = visit();
    for (let i = 0; i < 25; i++) page = visit(page, webPreview("https://example.org/" + i)!);
    expect(page.entries).toHaveLength(20);
    expect(page.index).toBe(19);
    const last = page.entries.at(-1)!;
    expect(visit(page, last)).toEqual(page);
    const next = filePreview("/tmp/site/index.html")!;
    const branch = visit({ ...page, index: 0 }, next);
    expect(branch).toEqual({ entries: [page.entries[0], next], index: 1 });
  });
});
