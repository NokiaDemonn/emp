import { describe, expect, it } from "vitest";
import { fitScale, screenSize, zoomOffset } from "./geometry";

describe("Preview geometry", () => {
  it("fits a wide screenshot into a tall split without cropping or stretching it", () => {
    const source = { width: 1632, height: 972 };
    const scale = fitScale(source, { width: 544, height: 720 });
    expect(source.width * scale).toBe(544);
    expect(source.height * scale).toBe(324);
    expect(fitScale(source, { width: 1376, height: 780 })).toBe(780 / 972);
  });

  it("respects portrait images and doesn't enlarge icons on open", () => {
    const space = { width: 1376, height: 780 };
    expect(fitScale({ width: 1124, height: 1652 }, space)).toBe(780 / 1652);
    expect(fitScale({ width: 32, height: 32 }, space)).toBe(1);
    expect(fitScale({ width: 0, height: 32 }, space)).toBe(0);
    expect(fitScale(space, { width: 400, height: 0 })).toBe(0);
  });

  it("keeps the selected detail anchored as a zoomed view grows", () => {
    expect(zoomOffset(0, 300, 2, 400, 600)).toBe(200);
    expect(zoomOffset(200, 400, .5, 600, 400)).toBe(0);
    expect(zoomOffset(120, 200, 1.5, 600, 600)).toBe(280);
  });

  it("fits actual device proportions in either orientation", () => {
    expect(screenSize(1440, { width: 600, height: 800 })).toEqual({ width: 600, height: 375 });
    expect(screenSize(390, { width: 600, height: 422 })).toEqual({ width: 195, height: 422 });
    expect(screenSize(390, { width: 1400, height: 1000 })).toEqual({ width: 390, height: 844 });
    expect(screenSize(1440, { width: 1600, height: 450 })).toEqual({ width: 720, height: 450 });
  });
});
