// Built-in slide design systems. The engine prompt names the same ids (artifacts.md).

export interface Theme {
  id: string;
  name: string;
  bg: string;
  fg: string;
  muted: string;
  accent: string;
  /** Section/title slides. */
  heroBg: string;
  heroFg: string;
  font: string;
  headFont: string;
}

const SANS = `"Inter", "Segoe UI", system-ui, -apple-system, sans-serif`;
const SERIF = `"Iowan Old Style", "Palatino Linotype", Georgia, serif`;
const MONO = `"JetBrains Mono", "Cascadia Code", Consolas, monospace`;

export const THEMES: Theme[] = [
  { id: "paper", name: "Paper", bg: "#fbf8f3", fg: "#22201c", muted: "#6f685e", accent: "#c2410c", heroBg: "#f1eadf", heroFg: "#22201c", font: SANS, headFont: SERIF },
  { id: "midnight", name: "Midnight", bg: "#0f1424", fg: "#e8ecf7", muted: "#9aa3bd", accent: "#7c9cff", heroBg: "#070a14", heroFg: "#ffffff", font: SANS, headFont: SANS },
  { id: "ocean", name: "Ocean", bg: "#ffffff", fg: "#0f2a3d", muted: "#557086", accent: "#0e7490", heroBg: "#0e4f6b", heroFg: "#ffffff", font: SANS, headFont: SANS },
  { id: "ember", name: "Ember", bg: "#1c1412", fg: "#f6ece6", muted: "#c3a89c", accent: "#fb923c", heroBg: "#7c2d12", heroFg: "#fff7ed", font: SANS, headFont: SERIF },
  { id: "mono", name: "Mono", bg: "#ffffff", fg: "#111111", muted: "#666666", accent: "#111111", heroBg: "#111111", heroFg: "#ffffff", font: MONO, headFont: MONO },
];

export const themeOf = (id: string | undefined) => THEMES.find((t) => t.id === id) ?? THEMES[0];
