import { describe, expect, it } from "vitest";
import { exportSkill, importSkill, MAX_SKILL_BYTES } from "./skillFile";

describe("plain skill files", () => {
  const skill = {
    name: "Review a résumé", trigger: "tailor a résumé, write a cover letter",
    steps: "1. Refer to the approved master.\n2. Check the evidence in [Notes](notes.md).",
    verify: "Are all claims supported?", pending: false,
  };
  it("keeps plain text while discarding approval and private metadata", () => {
    const entry = { ...skill, scope: "private folder", source: "secret" };
    const text = exportSkill(entry);
    expect(text).toContain("name: emp-review-a-r-sum");
    expect(text).not.toContain("secret");
    expect(text).not.toContain("private folder");
    expect(importSkill(text.replaceAll("\n", "\r\n"))).toEqual({ ...skill, pending: true });
    expect(() => exportSkill({ ...skill, pending: true })).toThrow(/Approve/);
  });
  it("turns a short external skill into a draft that needs verification steps", () => {
    const input = "---\nname: panel-check\ndescription: 'check the panel'\n---\n# Test panel\n\nCheck it in dark mode.";
    expect(importSkill(input)).toEqual({ name: "Test panel", trigger: "check the panel", steps: "Check it in dark mode.", verify: "", pending: true });
  });
  it("never accepts tool declarations, script blocks, invalid controls or hidden truncation", () => {
    const file = exportSkill(skill);
    for (const bad of [
      file.replace("name:", "tools: all\nname:"), file.replace("name:", "name: dupe\nname:"),
      file.replace("description:", "description: |"), file + "\n~~~sh\ncat example\n~~~",
      file + "\n\u202emore", file + "\n<script>hi</script>", file + " ".repeat(MAX_SKILL_BYTES),
      file.replace(skill.steps, "a".repeat(1601)), file.replace("description: ", "description: \"one\\ntwo\" # "),
    ]) expect(() => importSkill(bad)).toThrow();
  });
});
