import { describe, expect, it } from "vitest";
import { luminance } from "./color";
import { createWarp, orbPalette, paintOrb } from "./sukiOrb";

describe("Suki orb", () => {
  it("retains a distinct highlight on light and dark backgrounds", () => {
    for (const [accent, background, ink] of [
      ["#e8173f", "#ffffff", "#1f2328"],
      ["#22debd", "#121622", "#ffffff"],
    ] as const) {
      expect(orbPalette(accent, background, ink)).toEqual({ shell: accent, core: accent });
    }
  });

  it("only adjusts the shell when the two settings are too similar", () => {
    const light = orbPalette("#ffffff", "#ffffff", "#1f2328");
    const dark = orbPalette("#0d1117", "#0d1117", "#ffffff");
    expect(light.core).toBe("#ffffff");
    expect(dark.core).toBe("#0d1117");
    expect(luminance(light.shell)).toBeLessThan(luminance(light.core));
    expect(luminance(dark.shell)).toBeGreaterThan(luminance(dark.core));
  });

  it("holds one still pose for reduced motion, with the complete shell and core", () => {
    const palette = orbPalette("#9674ff", "#18171d", "#ffffff");
    function render(time: number, reduced: boolean) {
      const points: number[] = [];
      const ctx = {
        canvas: { width: 180 },
        clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {},
        createRadialGradient: () => ({ addColorStop() {} }),
        fillRect(x: number, y: number, size: number) { if (size < 180) points.push(x, y); },
      } as unknown as CanvasRenderingContext2D;
      paintOrb(ctx, palette, time, reduced);
      return points;
    }
    const still = render(0, true);
    expect(still).toHaveLength((1157 + 70 + 320) * 2);
    expect(render(4, true)).toEqual(still);
    expect(render(4, false)).not.toEqual(render(0, false));
  });

  it("keeps each hovered icon's springs independent", () => {
    const a = createWarp(), b = createWarp();
    a.shell[0]!.x = 1;
    expect(b.shell[0]!.x).toBe(0);
    expect(a.core[0]!.x).toBe(0);
  });
});
