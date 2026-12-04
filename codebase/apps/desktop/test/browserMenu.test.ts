// Browser pane ⋯ menu helpers: viewport presets, fitting a fixed page, screenshot names.
import { describe, expect, it } from "vitest";
import { fitBox, screenshotName, viewportPreset } from "../src/ui/panel/BrowserPanel";

describe("browser viewport presets", () => {
  it("responsive has no fixed size; presets do", () => {
    expect(viewportPreset("responsive")).toBeNull();
    expect(viewportPreset("bogus")).toBeNull();
    expect(viewportPreset("mobile")).toEqual({ w: 390, h: 844 });
  });
  it("scales a fixed page down to fit, never up", () => {
    expect(fitBox({ w: 640, h: 800 }, { w: 1280, h: 800 })).toEqual({ width: 640, height: 400 });
    expect(fitBox({ w: 2000, h: 2000 }, { w: 390, h: 844 })).toEqual({ width: 390, height: 844 });
  });
});

describe("screenshot names", () => {
  it("uses the host and a timestamp", () => {
    const at = new Date(2026, 11, 4, 14, 3, 9);
    expect(screenshotName("https://www.google.com/search?q=x", at)).toBe("google.com 2026-12-04 14.03.09.png");
    expect(screenshotName(undefined, at)).toBe("page 2026-12-04 14.03.09.png");
  });
});
