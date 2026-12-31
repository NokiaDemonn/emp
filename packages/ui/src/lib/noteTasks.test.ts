import { Lexer } from "marked";
import { describe, expect, it } from "vitest";
import { checklistLine, continueList, taskOffsets } from "./noteTasks";

describe("note tasks", () => {
  it("adds a box to the current line, preserves indentation and checks it off", () => {
    const first = checklistLine("Idea\n  - Test", 13);
    expect(first).toEqual({ body: "Idea\n  - [ ] Test", cursor: 17 });
    expect(checklistLine(first.body, first.cursor)).toEqual({ body: "Idea\n  - [x] Test", cursor: 17 });
    expect(checklistLine("", 0)).toEqual({ body: "- [ ] ", cursor: 6 });
    expect(checklistLine("\nText", 0)).toEqual({ body: "- [ ] \nText", cursor: 6 });
  });
  it("continues a task unchecked and ends a list on an empty line", () => {
    expect(continueList("- [x] Task\nText", 10)).toEqual({ body: "- [x] Task\n- [ ] \nText", cursor: 17 });
    expect(continueList("- [ ] \nText", 6)).toEqual({ body: "\nText", cursor: 0 });
    expect(continueList("- [x] Task", 8)).toBeUndefined();
    expect(continueList("Idea", 4)).toBeUndefined();
  });
  it("maps only real tasks, including nested and repeated items, to the source", () => {
    const text = ["~~~", "- [ ] Test", "~~~", "", "- [ ] Test", "  - [x] Sub", "- [ ] Test"].join("\r\n");
    const offsets = taskOffsets(text, Lexer.lex(text, { gfm: true }));
    expect([...offsets.values()]).toEqual([text.indexOf("~~~\r\n\r\n-") + 10, text.indexOf("[x]") + 1, text.lastIndexOf("[ ]") + 1]);
    expect([...offsets.keys()].map((item) => item.checked)).toEqual([false, true, false]);
  });
});
