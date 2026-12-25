import type { MemorySkill } from "@emp/protocol";

export const MAX_SKILL_BYTES = 12 * 1024;

/** Only the procedure travels. Never serialize scope, approval, thread or profile data. */
export function exportSkill(skill: MemorySkill) {
  if (skill.pending) throw new Error("Approve this skill before exporting it.");
  const slug = skill.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 54).replace(/^-|-$/g, "") || "workflow";
  return [
    "---", "name: emp-" + slug, "description: " + JSON.stringify("Use for " + skill.trigger), "---",
    "", "# " + skill.name, "", "## When to use", "", skill.trigger,
    "", "## Steps", "", skill.steps, "", "## Verification", "", skill.verify, "",
  ].join("\n");
}

function plainScalar(text: string) {
  const raw = text.trim();
  if (raw.startsWith('"')) {
    try {
      const value: unknown = JSON.parse(raw);
      if (typeof value === "string" && !/[\p{Cc}<>]/u.test(value)) return value.trim();
    } catch { /* show the same short explanation for all unsupported metadata */ }
  } else if (/^'[^']*(?:''[^']*)*'$/u.test(raw)) {
    return raw.slice(1, -1).replaceAll("''", "'").trim();
  } else if (raw && !/^[|>{[*&!#@]/.test(raw)) return raw;
  throw new Error("Use a single line of plain text for the name and description.");
}

/** An intentionally small SKILL.md subset. No YAML plugins, links, code, or includes
 * are evaluated, and an imported document can only become an unapproved draft. */
export function importSkill(text: string): MemorySkill {
  if (new TextEncoder().encode(text).length > MAX_SKILL_BYTES) throw new Error("Choose a Markdown file under 12 KiB.");
  const body = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  if (/[\p{Cc}<>\u202a-\u202e\u2066-\u2069]/u.test(body.replaceAll("\n", ""))
      || /^(?:\s{0,3})(?:\u0060{3}|~~~)/m.test(body)) {
    throw new Error("Use plain instructions without scripts, code blocks, HTML or control characters.");
  }
  const header = /^---\n([\s\S]*?)\n---\n+([\s\S]+)$/.exec(body);
  if (!header) throw new Error("Expected a SKILL.md with a name, description and plain instructions.");
  const fields = new Map<string, string>();
  for (const line of header[1]!.split("\n")) {
    if (!line.trim()) continue;
    const match = /^(name|description):\s*(.*)$/.exec(line);
    if (!match || fields.has(match[1]!)) throw new Error("Only a name and description are supported. Leave out tools, permissions and other metadata.");
    fields.set(match[1]!, plainScalar(match[2]!));
  }
  const description = fields.get("description");
  if (!fields.get("name") || !description) throw new Error("Include both name and description.");
  const section = header[2]!.trim();
  const heading = /^# ([^\n]+)\n+/.exec(section);
  const name = (heading?.[1] ?? fields.get("name")!).trim();
  const content = section.slice(heading?.[0].length ?? 0).trim();
  const parts = /^## When to use\n+([^\n]+)\n+## Steps\n+([\s\S]+)\n+## Verification\n+([^\n]+)$/.exec(content);
  const steps = (parts?.[2] ?? content).trim();
  const trigger = parts?.[1]?.trim() ?? (description.length <= 160 ? description : "");
  const verify = parts?.[3]?.trim() ?? "";
  if (!name || !steps || name.length > 72 || trigger.length > 160 || verify.length > 320 || steps.length > 1600) {
    throw new Error("Use a short title and up to 1,600 characters of steps. Nothing was imported.");
  }
  return { name, trigger, steps, verify, pending: true };
}
