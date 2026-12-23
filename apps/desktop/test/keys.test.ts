import { describe, expect, it } from "vitest";
import { isTypingTarget } from "../src/ui/keys";

/** A stand-in for a DOM element: just what isTypingTarget reads. */
const fake = (tagName: string, o: { type?: string; editable?: boolean; inside?: string } = {}) =>
  ({
    tagName,
    type: o.type ?? "",
    isContentEditable: !!o.editable,
    closest: (sel: string) => (o.inside && sel.split(",").some((s) => s.trim() === o.inside) ? {} : null),
  }) as unknown as EventTarget;

describe("isTypingTarget", () => {
  it("is true for text fields, editable elements and the terminal", () => {
    expect(isTypingTarget(fake("TEXTAREA"))).toBe(true);
    expect(isTypingTarget(fake("INPUT", { type: "text" }))).toBe(true);
    expect(isTypingTarget(fake("INPUT", { type: "search" }))).toBe(true);
    expect(isTypingTarget(fake("DIV", { editable: true }))).toBe(true);
    expect(isTypingTarget(fake("SPAN", { inside: ".xterm" }))).toBe(true);
    expect(isTypingTarget(fake("DIV", { inside: ".browser__keys" }))).toBe(true);
  });

  it("is false for buttons, checkboxes and plain content", () => {
    expect(isTypingTarget(fake("BUTTON"))).toBe(false);
    expect(isTypingTarget(fake("INPUT", { type: "checkbox" }))).toBe(false);
    expect(isTypingTarget(fake("P"))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});
