import type { HandoffOrigin, MemorySkill, CodeExcerpt, MemoryEntry, MemoryLibrary, MemoryTarget, MemoryTurn } from "@emp/protocol";

/** Persist these with the unsent draft, including across tab switches. The pasted marker
 * cannot be cleared by enabling learning for a single send. */
export type MemoryChoice = {
  external?: boolean;
  handoff?: HandoffOrigin;
  originTitle?: string;
  references?: CodeExcerpt[];
  notes?: { id: string; title: string; version: string }[];
  skipAutoCode?: boolean;
  skipLearning?: boolean;
  skipRecall?: boolean;
  omitted?: string[];
  added?: string[];
};

const filler = new Set("the with for project this that and our you use prefer always please remember from now never when should every default make want have one are using keep need give".split(" "));
const families = [
  ["style", "glass", "frost", "tint", "accent", "highlight", "shadow", "panel", "blur", "card", "corner", "rim", "theme", "border", "appearance", "color", "colour"],
  ["writing", "spelling", "spell", "wording", "write", "word", "copy", "paragraph", "rewrite", "language", "grammar", "draft", "wording", "essay", "resume", "résumé"],
  ["test", "check", "verify", "coverage", "vitest", "jest", "playwright", "cargo", "build", "ci", "typecheck"],
  ["package", "dependency", "dependencies", "install", "pnpm", "npm", "yarn", "bun"],
];

function terms(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
    .map((word) => word.length > 4 ? word.replace(/(ed|(?<!s)s)$/u, "") : word)
    .filter((word) => word.length > 1 && !filler.has(word)));
}

/** Owner-defined phrases use complete words. A match offers instructions to the
 * selected agent. No procedure runs as a side effect of matching text. */
export function skillMatches(skill: MemorySkill, text: string) {
  const normalize = (s: string) => s.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "";
  const query = " " + normalize(text.slice(0, 4096)) + " ";
  return [skill.name, ...skill.trigger.split(",")].some((raw) => {
    const phrase = normalize(raw);
    return phrase.replaceAll(" ", "").length >= 2 && query.includes(" " + phrase + " ");
  });
}

/** A local ranking only. Folders and agent ids are matched by the daemon, never by their
 * words. Show durable project defaults even for a short, ambiguous follow-up. */
export function recall(library: MemoryLibrary, text: string, choice: MemoryChoice): MemoryEntry[] {
  if (!library.policy.recall || choice.skipRecall || text.trimStart().startsWith("/")) return [];
  const query = terms(text.slice(0, 4096));
  const ignoreDefaults = /\b(ignore|skip|forget|without) (?:my |the |all )?(?:memories|preferences|skills|usual rules)\b/i.test(text);
  const ranked = library.entries.flatMap((entry) => {
    if (entry.scope.kind === "design" || entry.skill?.pending || entry.conflictsWith || library.delivered.includes(entry.version) || choice.omitted?.includes(entry.version)) return [];
    if (choice.added?.includes(entry.version)) return [{ entry, score: 10000 }];
    if (ignoreDefaults) return [];
    if (entry.skill) return skillMatches(entry.skill, text) ? [{ entry, score: 100 }] : [];
    const keys = terms(entry.text);
    let matches = 0;
    for (const w of keys) if (query.has(w)) matches += 1;
    const related = families.filter((group) => group.some((k) => keys.has(k)));
    const topic = related.some((group) => group.some((k) => query.has(k)));
    const general = entry.scope.kind === "personal" || /(?:\b(?:all|every) (?:messages?|responses?|replies|answers?|tasks?)\b|\bspelling\b|\bconcise\b)/i.test(entry.text);
    if (query.size > 0 && !general && !matches && related.length && !topic) return [];
    const priority = entry.scope.kind === "project" ? 2 : 1;
    return [{ entry, score: matches * 12 + (topic ? 6 : 0) + (entry.manual ? 4 : 0) + priority }];
  });
  const seen = new Set<string>();
  return ranked.sort((a, b) => b.score - a.score).flatMap(({ entry }) => {
    const key = entry.text.toLowerCase();
    if (seen.has(key)) return [];
    seen.add(key);
    return [entry];
  }).slice(0, 5);
}

export function memoryTurn(library: MemoryLibrary | null, text: string, choice: MemoryChoice): MemoryTurn | undefined {
  if (!library?.target || text.trimStart().startsWith("/")) return undefined;
  return {
    target: library.target,
    ...(choice.notes?.length ? { notes: choice.notes.map((n) => n.version) } : {}),
    include: recall(library, text, choice).map((item) => item.version),
    learn: library.policy.learning && !choice.external && !choice.skipLearning,
  };
}

/** An explicit mention is intentionally narrower than a bare filename. */
export function explicitCode(text: string) {
  const match = /(?:^|\s)@((?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_.-]+\.[a-zA-Z]+(?::[1-9]\d{0,6}|#[\p{L}\p{N}_$]+))(?=\s|$|[,.)])/u.exec(text);
  return match?.[1] ?? null;
}

export function referencesFor(scope: MemoryTarget | null, choice: MemoryChoice, automatic?: CodeExcerpt) {
  if (!scope?.projectId) return [];
  const manual = (choice.references ?? []).filter((r) => r.source.projectId === scope.projectId);
  if (!choice.external && !choice.skipAutoCode && automatic && automatic.source.projectId === scope.projectId &&
      !manual.some((r) => r.source.path === automatic.source.path && r.source.line === automatic.source.line))
    return [...manual, automatic].slice(0, 3);
  return manual.slice(0, 3);
}
