import { describe, expect, it } from "vitest";
import { insertSpeech } from "./dictation";

describe("voice drafts", () => {
  it("adds a phrase at the cursor and leaves the caret after it", () => {
    expect(insertSpeech("Open Blender", 4, 4, " this in ")).toEqual({ text: "Open this in Blender", caret: 12 });
    expect(insertSpeech("Open", 4, 4, "Blender.")).toEqual({ text: "Open Blender.", caret: 13 });
    expect(insertSpeech("today", 0, 0, "Do it")).toEqual({ text: "Do it today", caret: 5 });
  });
  it("replaces only the selected text and preserves punctuation, emoji and newlines", () => {
    expect(insertSpeech("🎤 (red).\nNext", 4, 7, "blue").text).toBe("🎤 (blue).\nNext");
    expect(insertSpeech("Plan\n", 5, 5, "Review").text).toBe("Plan\nReview");
  });
  it("leaves a selected draft intact on silence", () => {
    expect(insertSpeech("typed", 0, 5, "  ").text).toBe("typed");
  });
});
