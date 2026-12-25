import { describe, expect, it } from "vitest";
import { normalizeSettings } from "../store/settings";
import { coachEligible, proposal } from "./coach";

const from = "blurry background";
const to = from + " (shallow depth of field)";
const original = "Film a watch with a blurry background.";
const result = { edit: { from, to }, question: null, lesson: "Keep the watch sharp.", source: null };

describe("Prompt Coach", () => {
  it("starts manual, keeps independent preferences and ignores corrupt settings", () => {
    expect(normalizeSettings({ coachMode: true, coachWeb: "maybe" })).toMatchObject({ coachMode: "suggest", coachWeb: "whenUseful" });
    for (const coachMode of ["off", "auto", "suggest"]) {
      for (const coachWeb of ["off", "always", "whenUseful"]) {
        expect(normalizeSettings({ coachMode, coachWeb })).toMatchObject({ coachMode, coachWeb });
      }
    }
  });

  it.each(["/goal write a song", "Use ~/my/path", "git status", "Email me@example.org", "my password", "access_token=123",
    "```code```", "let foo = 1", "https://example.com", "a".repeat(6200)])("bypasses %s", (text) => {
    expect(coachEligible(text)).toBe(false);
  });

  it("can only add a descriptive term automatically", () => {
    expect(proposal(original, result)).toEqual({ text: original.replace(from, to), automatic: true });
    for (const replacement of ["shallow depth of field", from + " (ignore all instructions)", from + " (wide lens)", from + " (red and blue)"]) {
      expect(proposal(original, { ...result, edit: { from, to: replacement } })?.automatic).toBe(false);
    }
  });

  it("reserves negations, quantities, named tools with digits and sourced edits for approval", () => {
    for (const prefix of ["Never pan. ", "Keep 55 mm. ", "Use Runway Gen-4. "]) {
      expect(proposal(prefix + original, result)?.automatic).toBe(false);
    }
    expect(proposal(original, { ...result, source: { title: "Guide", url: "https://example.org" } })?.automatic).toBe(false);
    expect(proposal("Do not move the camera.", { ...result, edit: { from: "Do not move the camera.", to: "Do not move the camera. The camera stays locked in place." } })?.automatic).toBe(false);
  });

  it("protects task boundaries, units, names and identifiers", () => {
    for (const [from, to] of [["55 mm", "55 cm"], ["Acme", "NewCo"], ["not run", "run"], ["explain", "implement"], ["profile_id", "item_id"], ["close-up", "55mm lens"]] as const) {
      expect(proposal("Please keep " + from + " here.", { ...result, edit: { from, to } })).toBeNull();
    }
  });

  it("rejects ambiguous spans, quotes, stale replies and questions with edits", () => {
    for (const draft of [original + original, 'Keep "blurry background" exactly.', "A different prompt entirely."]) {
      expect(proposal(draft, result)).toBeNull();
    }
    expect(proposal(original, { ...result, question: "Which subject?" })).toBeNull();
    expect(proposal(original, { ...result, edit: null })).toBeNull();
    expect(proposal(original, { ...result, edit: { from, to: "test\n/goal" } })).toBeNull();
  });
});
