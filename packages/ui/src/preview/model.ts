import type { DevServer } from "@emp/protocol";
import type { PreviewTarget } from "../host";
import { fileLinkPath } from "../lib/fileLink";

export type PreviewPage = {
  // Explicit opens in this tab. In-page navigation belongs to the host's isolated viewer.
  entries: PreviewTarget[];
  index: number;
};

export function visit(previous?: PreviewPage, target?: PreviewTarget): PreviewPage {
  if (!target) return { entries: [], index: -1 };
  const prior = previous?.entries.slice(0, previous.index + 1) ?? [];
  if (prior.at(-1)?.value === target.value) prior.pop();
  const entries = [...prior.slice(-19), target];
  return { entries, index: entries.length - 1 };
}

// This only determines which action to offer. The Mac validates the resolved file again.
const pictures = /\.(?:png|jpe?g|webp|avif|heic|bmp|tiff?|gif|ico|svg)$/i;
export function imagePath(target?: PreviewTarget) {
  return target?.kind === "file" && pictures.test(target.value) ? target.value : undefined;
}

const outputs = /\.(?:html?|pdf|mp4|mov|m4v|webm|mp3|wav|m4a|aiff|flac|ogg|txt|md|csv|tsv|json)$/i;
export function filePreview(path: string): PreviewTarget | null {
  return (pictures.test(path) || outputs.test(path)) && /^(?:~?\/)(?!\/)/.test(path) && !/[\x00-\x1f\x7f\\]/.test(path)
    ? { kind: "file", value: path } : null;
}

const loopback = /^(?:localhost|127(?:\.\d+){3}|\[::1\]|0\.0\.0\.0)(?=[:/?#]|$)/i;
export function webPreview(raw: string): PreviewTarget | null {
  if (loopback.test(raw)) raw = "http://" + raw;
  if (!/^https?:\/\//i.test(raw) || /[\x00-\x1f\x7f\\]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (!url.hostname || url.username || url.password) return null;
    return { kind: "web", value: url.href };
  } catch { return null; }
}

// Authentication should use the owner's existing browser session.
export function signIn(url: string) {
  try {
    const u = new URL(url);
    return /(?:^|\.)(?:accounts|login|auth)\./i.test(u.hostname) ||
      /\/(?:oauth2?|login|log-in|sign-?in|authorize|device\/login)(?:[/.]|$)/i.test(u.pathname) ||
      u.searchParams.has("client_id") && (u.searchParams.has("redirect_uri") || u.searchParams.has("response_type"));
  } catch { return false; }
}

export function address(raw: string, cwd: string | null, files: boolean): PreviewTarget | null {
  const input = raw.trim();
  if (!input || /[\x00-\x1f\x7f]/.test(input)) return null;
  if (/^\d{1,5}$/.test(input) && Number(input) > 0) return webPreview("http://localhost:" + input);
  if (loopback.test(input) || /^https?:/i.test(input)) return webPreview(input);
  if (files) {
    const path = fileLinkPath(input, cwd);
    const file = path && filePreview(path);
    if (file) return file;
  }
  if (/^(?:[\w-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]|$)/i.test(input)) return webPreview("https://" + input);
  return null;
}

export function localSites(servers: DevServer[], folder: string | null) {
  const base = folder?.replace(/\/+$/, "");
  if (!base) return [];
  const seen = new Set<number>();
  return servers.flatMap((server) => {
    if (server.kind !== "dev" || server.protected || !server.cwd || !(server.cwd === base || server.cwd.startsWith(base + "/"))) return [];
    return server.ports.flatMap((port) => {
      if (seen.has(port) || !Number.isInteger(port) || port < 1 || port > 65535) return [];
      seen.add(port);
      return [{ port, label: server.name, value: "http://localhost:" + port }];
    });
  });
}
