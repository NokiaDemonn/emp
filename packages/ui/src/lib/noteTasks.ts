import type { Token, Tokens } from "marked";

/** Map parsed tasks back to the original source. Use line numbers because marked
 * removes indentation from nested items. Leave ambiguous targets read-only. */
export function taskOffsets(text: string, tokens: Token[]) {
  const offsets = new Map<Tokens.ListItem, number>();
  const starts = [0];
  for (const m of text.matchAll(/\r\n?|\n/g)) starts.push(m.index + m[0].length);
  const lines = (raw: string) => raw.split("\n").length - 1;
  function visit(blocks: Token[], line: number) {
    for (const block of blocks) {
      if (block.type === "list") {
        let row = line;
        for (const item of (block as Tokens.List).items) {
          const start = starts[row];
          if (item.task && start !== undefined) {
            const source = text.slice(start, starts[row + 1]).trimEnd();
            const prefix = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\[([ xX])\]/.exec(source);
            if (prefix && source.trimStart() === item.raw.split("\n", 1)[0]?.trim() &&
                (prefix[1] !== " ") === !!item.checked) {
              offsets.set(item, start + prefix[0].length - 2);
            }
          }
          visit(item.tokens, row);
          row += lines(item.raw);
        }
      }
      line += lines(block.raw);
    }
  }
  visit(tokens, 0);
  return offsets;
}

export function checklistLine(text: string, cursor: number) {
  const start = text.slice(0, cursor).lastIndexOf("\n") + 1;
  const line = text.slice(start);
  const [prefix, indent, bullet, checked] = /^([ \t]*)(?:([-*+] )(?:\[([ xX])\] )?)?/.exec(line)!;
  const next = indent + (bullet ?? "- ") + (checked === " " ? "[x] " : "[ ] ");
  return {
    body: text.slice(0, start) + next + line.slice(prefix.length),
    cursor: Math.max(start + next.length, cursor + next.length - prefix.length),
  };
}

export function continueList(text: string, cursor: number) {
  if (cursor !== text.length && text[cursor] !== "\n") return;
  const before = text.slice(0, cursor);
  const line = before.slice(before.lastIndexOf("\n") + 1);
  const prefix = /^[ \t]*[-*+] (?:\[[ xX]\] )?/.exec(line)?.[0];
  if (!prefix) return;
  if (line === prefix) {
    return { body: before.slice(0, -prefix.length) + text.slice(cursor), cursor: cursor - prefix.length };
  }
  return {
    body: before + "\n" + prefix.replace(/\[x\]/i, "[ ]") + text.slice(cursor),
    cursor: cursor + prefix.length + 1,
  };
}
