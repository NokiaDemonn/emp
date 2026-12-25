/** Resolve Markdown destinations without using the webview's own URL as a base.
 * The Mac opener checks what the path actually points to at click time. */
export function fileLinkPath(href: string, cwd: string | null): string | null {
  let path = href.trim();
  if (/^file:/i.test(path)) {
    // Accept file:/path, file:///path and file://localhost/path only.
    if (!/^file:(?:\/\/(?:localhost)?)?\/(?!\/)/i.test(path)) return null;
    path = path.replace(/^file:(?:\/\/(?:localhost)?)?/i, "").replace(/[?#].*$/, "");
  } else {
    // Source references often include a line or range. Open the containing file.
    path = path.replace(/(?:#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?|:\d+(?::\d+)?)$/, "");
  }
  try {
    path = decodeURIComponent(path);
  } catch {
    // A literal % in a Mac filename is valid.
  }
  if (!path || /[\x00-\x1f\x7f\\]/.test(path) || /^(?:\/\/|~\/\/|[?#]|[a-z][a-z\d+.-]*:)/i.test(path)) return null;
  if (path.startsWith("/") || path.startsWith("~/")) return path;
  if (!cwd?.startsWith("/") || (!path.includes("/") && !path.includes("."))) return null;
  return cwd.replace(/\/$/, "") + "/" + path.replace(/^\.\//, "");
}
