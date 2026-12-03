// The Code empty-state mascots (Settings → Code → Mascot). Each is a pixel grid: one character
// per cell, `.` empty, others looked up in PALETTE. Eye cells blink and shut when asleep; `q`
// cells blink like a cursor. Drawn by CodeMascot.tsx.

export type MascotGroup = "cats" | "critters" | "genie";

export interface Mascot {
  id: string;
  name: string;
  group: MascotGroup;
  grid: string[];
}

/** `o`/`d`/`l`/`p` follow --genie-accent so the brand colour carries over. */
export const PALETTE: Record<string, string> = {
  o: "var(--genie-accent)",
  d: "color-mix(in srgb, var(--genie-accent) 72%, #000)",
  l: "color-mix(in srgb, var(--genie-accent) 45%, #fff)",
  p: "color-mix(in srgb, var(--genie-accent) 55%, #f6a3a3)",
  q: "var(--genie-accent)",
  k: "#1c1a19",
  x: "#3a1d12",
  w: "#f4f1ec",
  u: "#c9bdb1",
  s: "#efe6dd",
  g: "#f2be4a",
  h: "#c68a2a",
  y: "#ffe08a",
  m: "#8e6fd8",
  n: "#474c59",
  z: "#15202b",
  Y: "#f2d14e",
  e: "#ffffff",
  c: "#7fd4ff",
  G: "#6cc46a",
  D: "#3f8f45",
  L: "#cdefb0",
  A: "#f4a6c0",
  B: "#d9658f",
  r: "#d9443a",
  b: "#5b7bd5",
};
export const EYES = new Set(["k", "e", "Y", "c"]);

export const DEFAULT_MASCOT = "kit";
/** Settings value for "no mascot": the empty state shows the Genie mark instead. */
export const NO_MASCOT = "none";

export const MASCOTS: Mascot[] = [
  // Cats
  { id: "kit", name: "Kit", group: "cats", grid: ["..o......o......", "..oo....oo......", "..oooooooo......", ".oooooooooo.....", ".ookooookoo.....", ".ookooookoo.....", ".opooxxoopo.....", "..oooooooo......", "..oolllloo..oo..", "..oolllloo...o..", "..oolllloooooo..", "..dd..dd........"] },
  { id: "tabby", name: "Tabby", group: "cats", grid: ["..o......o......", "..oo....oo......", "..ooododoo......", ".ooododoooo.....", ".ookooookoo.....", ".ookooookoo.....", ".dpooxxoopd.....", "..oooooooo......", "..oolllldo..dd..", "..dolllldo...d..", "..oollllooodod..", "..dd..dd........"] },
  { id: "tux", name: "Tux", group: "cats", grid: ["..n......n......", "..nn....nn......", "..nnnnnnnn......", ".nnnnnnnnnn.....", ".nnYnnnnYnn.....", ".nnYnnnnYnn.....", ".nnwwppwwnn.....", "..nwwwwwwn......", "..nnwwwwnn..nn..", "..nnwwwwnn...n..", "..nnwwwwnnnnnn..", "..ww..ww........"] },
  { id: "calico", name: "Calico", group: "cats", grid: ["..o......n......", "..oo....nn......", "..oowwwwnn......", ".ooowwwwnnn.....", ".ookwwwwknn.....", ".ookwwwwknn.....", ".opwwxxwwpw.....", "..wwwwwwww......", "..wwwwwwnn..oo..", "..oowwwwnn...n..", "..oowwwwwwnnoo..", "..oo..ww........"] },
  { id: "loaf", name: "Loaf", group: "cats", grid: ["...o.......o....", "...oo.....oo....", "..ooooooooooo...", ".ooookkoookkooo.", ".oopoooxxooopoo.", ".oooooooooooooo.", "oolllllllllloooo", "oolllllllllloooo", ".dddddddddddddd."] },
  { id: "wizard-kit", name: "Wizard Kit", group: "cats", grid: ["......m.........", ".....mmm........", "....mmymm.......", "...mmmmmmm......", "mmmmmmmmmmmm....", ".oooooooooo.....", ".ookooookoo.....", ".ookooookoo.....", ".opooxxoopo.....", "..oooooooo......", "..oolllloo..oo..", "..oolllloo...o..", "..oolllloooooo..", "..dd..dd........"] },
  { id: "lamp-cat", name: "Lamp Cat", group: "cats", grid: ["....o....o......", "....oo..oo......", "...oooooooo.....", "...okooooko.....", "...okooooko.....", "...opoxxopo.....", "...yyyyyyyy.....", ".gggggggggggg..g", "h.ggggggggggggg.", ".hhggggggggggg..", "...hhhhhhhhh....", ".....hgggh......", "....hhhhhhh....."] },
  { id: "kitten", name: "Kitten", group: "cats", grid: ["..o.......o.....", "..oo.....oo.....", "..ooooooooo.....", ".ooooooooooo....", ".ookwoookwoo....", ".ookkoookkoo....", ".oppooxooppo....", "..ooooooooo.....", "...olllllo..o...", "...ollllloooo...", "...dd...dd......"] },
  // Other critters
  { id: "dino", name: "Dino", group: "critters", grid: ["........GGGGGG..", ".......GGGGkGGG.", ".......GGGGGGGGG", ".......GGGGGpGGG", ".......GGGGG....", "......DGGGGGGG..", "D....DGGLLLGGG..", "DD..DGGGLLLGG...", "DDGGGGGGLLLGG...", ".DGGGGGGLLLG....", "..GGGGGGGGG.....", "...GG...GG......", "...DDD..DDD....."] },
  { id: "panda", name: "Panda", group: "critters", grid: ["..nn......nn....", ".nnnwwwwwwnnn...", "..wwwwwwwwww....", ".wwnnwwwwnnww...", ".wnnewwwwennw...", ".wnnnwwwwnnnw...", ".wwwpwxxwpwww...", "..wwwwwwwwww....", "..nnwwwwwwnn....", ".nnnwwwwwwnnn...", "..nnwwwwwwnn....", "..nnn....nnn...."] },
  { id: "fox", name: "Fox", group: "critters", grid: [".o.......o......", ".oo.....oo......", ".ooo...ooo......", ".ooooooooo......", ".ookoookoo......", ".owwwwwwwo......", "..wwwxwww.......", "...wwwww........", "...oooooo..ooo..", "...owwwoo.ooooo.", "...owwwooooooww.", "...dd..dd......."] },
  { id: "bunny", name: "Bunny", group: "critters", grid: ["...ww...ww......", "...wpw.wpw......", "...wpw.wpw......", "...wpw.wpw......", "..wwwwwwwww.....", ".wwwwwwwwwww....", ".wwkwwwwwkww....", ".wpwwwxwwwpw....", "..wwwwwwwww.....", "..wwwwwwwwwww...", "..uuu...uuu....."] },
  { id: "penguin", name: "Penguin", group: "critters", grid: ["....nnnnnn......", "...nnnnnnnn.....", "...nwwnnwwn.....", "...nwknnkwn.....", "...nwwggwwn.....", "..nnwwwwwwnn....", ".nnnwwwwwwnnn...", ".n.nwwwwwwn.n...", "...nwwwwwwn.....", "...nnwwwwnn.....", "....gg..gg......"] },
  { id: "frog", name: "Frog", group: "critters", grid: ["..www....www....", ".wwkww..wwkww...", ".GwwwGGGGwwwG...", "GGGGGGGGGGGGGG..", "GGpGGGGGGGGpGG..", "GGGxxxxxxxxGGG..", ".GGGGGGGGGGGG...", ".GLLLLLLLLLLG...", "DDGLLLLLLLLGDD..", "DD..GG..GG..DD.."] },
  { id: "axolotl", name: "Axolotl", group: "critters", grid: [".B..........B...", "BB.AAAAAAAA.BB..", ".BAAAAAAAAAAB...", "BBAAkAAAAkAABB..", ".BAAAAxxAAAAB...", "..AApAAAApAA....", "...AAAAAAAA.....", "..AAAAAAAAAAAA..", "...AAAAAAAA..AA.", "...BB....BB....."] },
  { id: "hoot", name: "Hoot", group: "critters", grid: ["..o........o..", "..oo......oo..", "..oooooooooo..", ".oowwwoowwwoo.", ".owkkwoowkkwo.", ".owkkwoowkkwo.", ".oowwwyywwwoo.", ".oolllyyllloo.", ".oollllllllo..", ".ddolllllodd..", "..dddddddddd..", "...yy....yy..."] },
  // Genie family
  { id: "wisp", name: "Wisp", group: "genie", grid: [".......oo.....", "......loo.....", ".....looo.....", "....loooo.....", "...looooood...", "..looooooood..", ".loooooooooood", ".lokkoooookkod", ".lokkoooookkod", ".oopooooooopod", ".ooooooooooood", "..ooooooooodd.", "...dddddddd..."] },
  { id: "lampy", name: "Lampy", group: "genie", grid: ["........yy........", ".......gggg.......", "......hhhhhh......", "....yggggggggh....", "..hhygggggggggh..g", ".h..ygkkgggkkggghg", ".h..ygkkgggkkggggg", "..hhygpggggggpggg.", "....hgggggggggh...", ".....hhhhhhhhh....", ".......hggh.......", ".....hhhhhhhh....."] },
  { id: "djinni", name: "Djinni", group: "genie", grid: [".....oooo.......", "....oloooo......", "....okkokko.....", "....ooooooo.....", "..o..ooooo..o...", "...oo.ooo.oo....", "......ooo.......", ".......oo.......", "........o.......", ".......yy.......", "....gggggggg..g.", "..h.ggggggggggg.", "...hhgggggggg...", ".....hhhhhh....."] },
  { id: "jinn", name: "Jinn", group: "genie", grid: ["......mmmm......", "....mmmmmmmm....", "...mmmmyymmmm...", "...oooooooooo...", "...ookkookkoo...", "...ookkookkoo...", "...opoooooopo...", "....oooxxooo....", ".o...oooooo...o.", "..oo.gyyyyg.oo..", "....oooooooo....", ".....oooooo.....", "......oooo......", ".......oo.......", "........ol......"] },
  { id: "byte", name: "Byte", group: "genie", grid: ["......y.......", "......h.......", "..dddddddddd..", "..dooooooood..", "..donnnnnnod..", "..doncnncnod..", "..doncnncnod..", "..donnnnnnod..", "..dooooooood..", "..dddddddddd..", ".oddooooooddo.", "....oo..oo....", "...ddd..ddd..."] },
  { id: "prompt", name: "Prompt", group: "genie", grid: ["..nnnnnnnnnnnn..", ".nzzzzzzzzzzzzn.", ".nzozzzzzzzzzzn.", ".nzzozzzczzczzn.", ".nzozzzzczzczzn.", ".nzzzzzzzzzzzzn.", ".nzzzqqqzzzzzzn.", ".nzzzzzzzzzzzzn.", "..nnnnnnnnnnnn..", "....oo....oo....", "...ooo...ooo...."] },
  { id: "puff", name: "Puff", group: "genie", grid: [".....sss........", "...ssssss.sss...", "..ssssssssssss..", ".ssssssssssssss.", "sssskksssskkssss", "sssskksssskkssss", "ssspssssssssspss", ".ssssssxxssssss.", "..uuuuuuuuuuuu.."] },
  { id: "ember", name: "Ember", group: "genie", grid: ["......o.......", ".....oo...o...", ".....ooo.oo...", "....oooooooo..", "...ooooyyoooo.", "..oooyyyyyyoo.", "..ooykkyykkyoo", "..ooykkyykkyoo", "..ooyyywwyyyoo", "..oooyyyyyyooo", "...ooooooooo..", "....ddddddd..."] },
];

export const mascotById = (id: string): Mascot | undefined => MASCOTS.find((m) => m.id === id);

/** Small pixel props drawn with a mascot: hats, held items, things beside it, bubbles. */
export type PropId = "santa" | "party" | "nightcap" | "coffee" | "diya" | "magnifier" | "hammer" | "pencil" | "globe" | "laptop" | "thought" | "bang";
export type PropSlot = "hat" | "hand" | "ground" | "front" | "bubble";

export const PROPS: Record<PropId, { slot: PropSlot; grid: string[] }> = {
  santa: { slot: "hat", grid: [".....w", "...rr.", "..rrr.", ".rrrrr", "wwwwww"] },
  party: { slot: "hat", grid: ["..y..", "..m..", ".mym.", ".ymy.", "mymym"] },
  nightcap: { slot: "hat", grid: ["......w", "....bb.", "..bbb..", ".bbbb..", "wwwwww."] },
  coffee: { slot: "hand", grid: ["..w..", ".w...", "uuuu.", "uxxuu", "uxxu.", "uuuu."] },
  magnifier: { slot: "hand", grid: [".nnn..", "nc..n.", "n...n.", ".nnn..", "....h.", ".....h"] },
  hammer: { slot: "hand", grid: ["nnnn", "nnnn", ".h..", ".h..", ".h.."] },
  pencil: { slot: "hand", grid: ["mm", "yy", "yy", "yy", "ww", ".x"] },
  globe: { slot: "hand", grid: [".ccc.", "cGcGc", "ccGcc", "cGccc", ".ccc."] },
  diya: { slot: "ground", grid: ["..y..", "..o..", "hgggh", ".hhh."] },
  laptop: { slot: "front", grid: [".nnnnnnnn.", ".nzcczczn.", ".nzczcczn.", ".nnnnnnnn.", "uuuuuuuuuu"] },
  thought: { slot: "bubble", grid: [".wwwwwww.", "wwkwkwkww", ".wwwwwww.", "..ww.....", ".w......."] },
  bang: { slot: "bubble", grid: [".wwwww.", "wwwrwww", "wwwrwww", "wwwwwww", "wwwrwww", ".wwwww.", ".w....."] },
};

export interface EyeSpot {
  /** Centre of one eye, in sprite-box units. */
  x: number;
  y: number;
  /** Its colour, and the colour of the fur beside it (drawn under an ✕). */
  color: string;
  bg: string;
}

/** Where things attach to a mascot, in the square sprite box (feet on the bottom edge). */
export interface Anchors {
  size: number;
  ox: number;
  oy: number;
  /** Highest painted row (top of the head or ears). */
  top: number;
  /** Midpoint between the eyes. */
  eyeX: number;
  /** A point just past the right side of the body, a little below the middle. */
  handX: number;
  handY: number;
  eyes: EyeSpot[];
}

const anchorCache = new Map<string, Anchors>();
export function anchorsOf(m: Mascot): Anchors {
  const hit = anchorCache.get(m.id);
  if (hit) return hit;
  const w = Math.max(...m.grid.map((r) => r.length));
  const h = m.grid.length;
  const size = Math.max(w, h);
  const ox = Math.floor((size - w) / 2);
  const oy = size - h;
  const cells: { x: number; y: number; c: string }[] = [];
  m.grid.forEach((row, y) => [...row].forEach((c, x) => PALETTE[c] && cells.push({ x, y, c })));
  const top = Math.min(...cells.map((c) => c.y));
  // Eyes: eye cells grouped into clusters by horizontal gaps.
  const eyeCells = cells.filter((c) => EYES.has(c.c)).sort((a, b) => a.x - b.x);
  const clusters: (typeof eyeCells)[] = [];
  for (const c of eyeCells) {
    const last = clusters[clusters.length - 1];
    if (last && c.x - Math.max(...last.map((l) => l.x)) <= 1) last.push(c);
    else clusters.push([c]);
  }
  const eyes = clusters.map((cl) => {
    const minX = Math.min(...cl.map((c) => c.x));
    const y0 = cl[0].y;
    const beside = m.grid[y0]?.[minX - 1];
    return {
      x: cl.reduce((s, c) => s + c.x, 0) / cl.length + 0.5 + ox,
      y: cl.reduce((s, c) => s + c.y, 0) / cl.length + 0.5 + oy,
      color: PALETTE[cl[0].c],
      bg: (beside && PALETTE[beside]) || PALETTE.o,
    };
  });
  const eyeX = eyes.length ? eyes.reduce((s, e) => s + e.x, 0) / eyes.length : size / 2;
  const handRow = Math.min(h - 1, Math.round(top + (h - top) * 0.55));
  const rowCells = cells.filter((c) => c.y === handRow);
  const handX = (rowCells.length ? Math.max(...rowCells.map((c) => c.x)) + 1 : w) + ox;
  const a: Anchors = { size, ox, oy, top: top + oy, eyeX, handX, handY: handRow + oy, eyes };
  anchorCache.set(m.id, a);
  return a;
}

/** Top-left of a prop placed on a mascot, in sprite-box units. */
export function placeProp(a: Anchors, id: PropId): { x: number; y: number } {
  const { slot, grid } = PROPS[id];
  const w = Math.max(...grid.map((r) => r.length));
  const h = grid.length;
  switch (slot) {
    case "hat":
      return { x: Math.round(a.eyeX - w / 2), y: a.top - h + 1 };
    case "hand":
      return { x: a.handX - 1, y: a.handY - Math.floor(h / 2) };
    case "ground":
      return { x: a.handX + 1, y: a.size - h };
    case "front":
      return { x: Math.round(a.eyeX - w / 2), y: a.size - h };
    case "bubble":
      return { x: Math.round(a.eyeX + 2), y: a.top - h - 1 };
  }
}
