import { describe, expect, it } from "vitest";
import { fileLinkPath } from "./fileLink";

describe("fileLinkPath", () => {
  it("decodes paths once and preserves literal punctuation", () => {
    expect(fileLinkPath("/Movies/Cover%20%231.png", null)).toBe("/Movies/Cover #1.png");
    expect(fileLinkPath("~/100% done (1).png", null)).toBe("~/100% done (1).png");
    expect(fileLinkPath("file://localhost/Films/100%2520.mov", null)).toBe("/Films/100%20.mov");
    expect(fileLinkPath("file:/Films/clip.mp4#t=10", null)).toBe("/Films/clip.mp4");
  });

  it("uses only the transcript folder as a relative base", () => {
    expect(fileLinkPath("project.zip", null)).toBeNull();
    expect(fileLinkPath("project.zip", "/")).toBe("/project.zip");
    expect(fileLinkPath("./docs/notes.md#L2-L5", "/work/")).toBe("/work/docs/notes.md");
    expect(fileLinkPath("src/view.tsx:12:5", "/work")).toBe("/work/src/view.tsx");
  });

  it("rejects nonlocal or ambiguous targets before calling the host", () => {
    for (const href of ["", "javascript:alert(1)", "file://remote/p.png", "//server/p.png", "%2F%2Fserver/x", "ftp://a/b", "#page.1", "a%00b.txt", "~//path"]) {
      expect(fileLinkPath(href, "/work")).toBeNull();
    }
  });
});
