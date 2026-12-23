// The wardrobe in 3D: procedural hats, glasses and neckwear, plus board paint. Each piece is
// modelled around its attach point (hats: the top of the head; glasses: between the eyes;
// neckwear: the middle of the neck), in the penguin's units; a pet's Fit (mascots.ts) moves,
// scales and tilts it from there. penguin3d.ts adds them to the head and body groups.
import * as THREE from "three";
import type { Fit } from "./mascots";
import type { BoardId, GlassesId, HatId, NeckId } from "./wardrobe";

const TAU = Math.PI * 2;

/** Attach points in the penguin's head group (hat, glasses) and body group (neck). */
export const ATTACH = {
  hat: new THREE.Vector3(0, 0.71, 0),
  glasses: new THREE.Vector3(0, 0.3, 0.47),
  neck: new THREE.Vector3(0, 1.14, 0),
} as const;

const mat = (color: string, o: THREE.MeshPhysicalMaterialParameters = {}) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.6, ...o });
/** Wool and cotton: matte, with a soft sheen in a lighter shade of their own colour. */
const knit = (color: string) => mat(color, { roughness: 0.95, sheen: 0.6, sheenColor: new THREE.Color(color).lerp(new THREE.Color("#FFFFFF"), 0.35), sheenRoughness: 0.7 });
const gold = () => mat("#E8B53A", { metalness: 1, roughness: 0.22 });

function add(parent: THREE.Object3D, g: THREE.BufferGeometry, m: THREE.Material, pos: [number, number, number] = [0, 0, 0], scale?: [number, number, number], rot?: [number, number, number]) {
  const x = new THREE.Mesh(g, m);
  x.position.set(...pos);
  if (scale) x.scale.set(...scale);
  if (rot) x.rotation.set(...rot);
  parent.add(x);
  return x;
}
const ball = (r = 1, w = 24, h = 16) => new THREE.SphereGeometry(r, w, h);
const dome = () => new THREE.SphereGeometry(1, 40, 16, 0, TAU, 0, Math.PI / 2);
const ring = (r: number, tube: number, arc = TAU) => new THREE.TorusGeometry(r, tube, 12, 48, arc);
const flat = (x: THREE.Mesh) => ((x.rotation.x = Math.PI / 2), x);

/** Wrap a piece so its pet's fit applies around the attach point. */
function fitted(piece: THREE.Object3D, at: THREE.Vector3, fit: Fit): THREE.Group {
  const g = new THREE.Group();
  g.position.set(at.x + fit.at[0], at.y + fit.at[1], at.z + fit.at[2]);
  g.scale.setScalar(fit.scale);
  g.rotation.z = fit.tilt;
  g.add(piece);
  return g;
}

// ── Hats (origin: the top of the head; the head is ~0.46 in radius, its centre 0.45 below). ──
function hat(id: HatId): THREE.Group | null {
  const g = new THREE.Group();
  switch (id) {
    case "none":
      return null;
    case "beanie": {
      const wool = knit("#2FA4A0");
      add(g, dome(), wool, [0, -0.35, -0.01], [0.5, 0.44, 0.49]);
      flat(add(g, ring(0.47, 0.075), knit("#23807D"), [0, -0.33, -0.01], [1, 1, 1.4]));
      for (let i = 0; i < 12; i++) {
        // Ribbing on the cuff.
        const a = (i / 12) * TAU;
        add(g, new THREE.BoxGeometry(0.02, 0.11, 0.02), knit("#1C6E6B"), [Math.sin(a) * 0.54, -0.33, Math.cos(a) * 0.54 - 0.01], undefined, [0, a, 0]);
      }
      add(g, ball(0.12, 20, 14), knit("#F6F1EA"), [0, 0.12, -0.02]);
      g.rotation.x = -0.12;
      return g;
    }
    case "cap": {
      const cloth = mat("#D9443A", { roughness: 0.8, sheen: 0.5 });
      add(g, dome(), cloth, [0, -0.32, 0], [0.49, 0.36, 0.49]);
      const brim = add(g, new THREE.CylinderGeometry(1, 1, 0.035, 40, 1, false, -Math.PI / 2, Math.PI), cloth, [0, -0.3, -0.38], [0.34, 1, 0.32]);
      brim.rotation.x = -0.18;
      add(g, ball(0.045), cloth, [0, 0.04, 0]);
      // A white front panel (now at the back) and the snap strap gap facing the camera.
      add(g, new THREE.SphereGeometry(1, 24, 12, -0.7, 1.4, 0.2, 1.1), mat("#F6F1EA", { roughness: 0.8 }), [0, -0.31, 0], [0.495, 0.365, 0.495]).rotation.y = Math.PI;
      add(g, new THREE.TorusGeometry(0.07, 0.018, 8, 20, Math.PI), mat("#8E2A22"), [0, -0.33, 0.47]);
      return g;
    }
    case "party": {
      const cone = new THREE.Group();
      const h = 0.6;
      add(cone, new THREE.ConeGeometry(0.21, h, 40), mat("#8E6FD8", { roughness: 0.45, clearcoat: 0.6 }), [0, h / 2, 0]);
      for (const f of [0.18, 0.45, 0.7]) flat(add(cone, ring(0.21 * (1 - f) + 0.005, 0.018), mat("#FFE08A", { roughness: 0.4 }), [0, h * f, 0]));
      add(cone, ball(0.07, 16, 12), mat("#FFE08A", { roughness: 0.9, sheen: 1 }), [0, h + 0.02, 0]);
      cone.position.set(0.06, -0.08, 0);
      cone.rotation.z = -0.22;
      g.add(cone);
      // The elastic under the chin, just visible at the cheek.
      add(g, new THREE.TorusGeometry(0.43, 0.007, 6, 40, 0.9), mat("#DCD6F0"), [0, -0.5, 0.05], undefined, [0, Math.PI / 2, -0.2]);
      return g;
    }
    case "wizard": {
      const felt = mat("#2D2E6E", { roughness: 0.85, sheen: 0.6, sheenColor: new THREE.Color("#7C7FD8") });
      add(g, new THREE.CylinderGeometry(0.64, 0.64, 0.035, 56), felt, [0, -0.13, 0]);
      add(g, new THREE.CylinderGeometry(0.22, 0.36, 0.5, 40), felt, [0, 0.13, 0]);
      flat(add(g, ring(0.355, 0.03), gold(), [0, -0.08, 0]));
      const tip = add(g, new THREE.ConeGeometry(0.22, 0.5, 40), felt, [0.09, 0.58, 0]);
      tip.rotation.z = -0.38;
      for (const [x, y, z, s] of [[0.2, 0.15, 0.25, 1], [-0.18, 0.3, 0.17, 0.8], [0.05, 0.48, 0.17, 0.7], [-0.25, 0.02, 0.24, 0.7]] as const)
        add(g, new THREE.OctahedronGeometry(0.045 * s), mat("#FFD45E", { emissive: "#FFB020", emissiveIntensity: 0.6, metalness: 0.5, roughness: 0.3 }), [x, y, z], [1, 1.3, 0.5]);
      return g;
    }
    case "crown": {
      const au = gold();
      add(g, new THREE.CylinderGeometry(0.3, 0.28, 0.16, 48, 1, true), Object.assign(au, { side: THREE.DoubleSide }), [0, -0.1, 0]);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU;
        add(g, new THREE.ConeGeometry(0.06, 0.17, 4), au, [Math.sin(a) * 0.29, 0.06, Math.cos(a) * 0.29]);
        add(g, ball(0.028, 12, 8), au, [Math.sin(a) * 0.29, 0.155, Math.cos(a) * 0.29]);
      }
      const gems = ["#D9443A", "#3E7BE0", "#3FAF63"];
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * TAU + TAU / 12;
        add(g, ball(0.035, 14, 10), mat(gems[i % 3], { roughness: 0.05, clearcoat: 1, transmission: 0.3 }), [Math.sin(a) * 0.3, -0.1, Math.cos(a) * 0.3]);
      }
      g.rotation.z = 0.12;
      g.position.y = -0.04;
      return g;
    }
    case "santa": {
      const red = mat("#C9302C", { roughness: 0.85, sheen: 0.8, sheenColor: new THREE.Color("#FF8C8C") });
      const fur = knit("#FFFFFF");
      add(g, new THREE.CylinderGeometry(0.16, 0.41, 0.42, 40), red, [0, -0.02, -0.02]);
      const tip = new THREE.Group();
      tip.position.set(0, 0.19, -0.02);
      tip.rotation.z = -1.1;
      g.add(tip);
      add(tip, new THREE.ConeGeometry(0.16, 0.42, 32), red, [0, 0.21, 0]);
      add(tip, ball(0.09, 18, 12), fur, [0, 0.43, 0]);
      flat(add(g, ring(0.42, 0.085), fur, [0, -0.24, -0.02]));
      return g;
    }
  }
}

// ── Glasses (origin: between the eyes, just in front of them; eyes are 0.15 either side). ──
function glasses(id: GlassesId): THREE.Group | null {
  const g = new THREE.Group();
  const arms = (m: THREE.Material) => {
    for (const s of [-1, 1]) {
      const arm = add(g, new THREE.BoxGeometry(0.02, 0.022, 0.3), m, [s * 0.32, 0.02, -0.14]);
      arm.rotation.y = s * 0.55;
    }
  };
  switch (id) {
    case "none":
      return null;
    case "nerd": {
      const frame = mat("#2A1C12", { roughness: 0.3, clearcoat: 1 });
      for (const s of [-1, 1]) {
        add(g, ring(0.115, 0.018), frame, [s * 0.15, 0, 0]);
        add(g, new THREE.CircleGeometry(0.11, 32), mat("#DDEEFF", { transparent: true, opacity: 0.18, roughness: 0, side: THREE.DoubleSide }), [s * 0.15, 0, 0.003]);
      }
      add(g, new THREE.TorusGeometry(0.04, 0.014, 6, 16, Math.PI), frame, [0, 0.03, 0.01]);
      arms(frame);
      return g;
    }
    case "sunglasses": {
      const frame = mat("#1A1A1F", { metalness: 0.6, roughness: 0.25 });
      const lens = mat("#151826", { roughness: 0.05, clearcoat: 1, metalness: 0.2, iridescence: 0.6, iridescenceIOR: 1.8 });
      for (const s of [-1, 1]) {
        add(g, new THREE.CylinderGeometry(1, 1, 0.025, 36), lens, [s * 0.155, -0.005, 0], [0.13, 1, 0.105]).rotation.x = Math.PI / 2;
        add(g, ring(0.12, 0.014), frame, [s * 0.155, -0.005, 0], [1.08, 0.86, 1]);
      }
      add(g, new THREE.BoxGeometry(0.1, 0.018, 0.02), frame, [0, 0.07, 0]);
      arms(frame);
      return g;
    }
    case "pixel": {
      // Stepped, blocky shades: X black, W shine.
      const rows = ["XXXXXXXXXXXXXXXX", ".XWWXXX..XWWXXX.", ".XXWWXX..XXWWXX.", "..XXXX....XXXX.."];
      const c = 0.036;
      const black = mat("#0E0E12", { roughness: 0.35 });
      const white = new THREE.MeshBasicMaterial({ color: "#FFFFFF" });
      const cube = new THREE.BoxGeometry(c, c, 0.03);
      rows.forEach((row, y) =>
        [...row].forEach((ch, x) => {
          if (ch !== ".") add(g, cube, ch === "W" ? white : black, [(x - (row.length - 1) / 2) * c, (1 - y) * c + 0.02, 0]);
        }),
      );
      return g;
    }
    case "monocle": {
      const rim = gold();
      add(g, ring(0.12, 0.016), rim, [0.15, 0, 0.01]);
      add(g, new THREE.CircleGeometry(0.115, 32), mat("#E8F4FF", { transparent: true, opacity: 0.22, roughness: 0, side: THREE.DoubleSide }), [0.15, 0, 0.012]);
      const pts = [new THREE.Vector3(0.24, -0.06, 0.01), new THREE.Vector3(0.3, -0.2, 0.0), new THREE.Vector3(0.3, -0.35, -0.06), new THREE.Vector3(0.24, -0.46, -0.1)];
      add(g, new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.007, 6), rim);
      return g;
    }
  }
}

// ── Neckwear (origin: the middle of the neck, on the body's axis; the body is ~0.5 across here). ──
function neck(id: NeckId): THREE.Group | null {
  const g = new THREE.Group();
  switch (id) {
    case "none":
      return null;
    case "scarf": {
      const wool = knit("#D9443A");
      const stripe = knit("#F6F1EA");
      flat(add(g, ring(0.5, 0.1), wool, [0, 0, 0], [1, 1, 1.6]));
      flat(add(g, ring(0.5, 0.102, TAU), stripe, [0, 0, 0], [1, 1, 0.25]));
      const tail = new THREE.Group();
      tail.position.set(0.22, -0.06, 0.46);
      tail.rotation.set(0.25, 0, 0.12);
      g.add(tail);
      add(tail, new THREE.BoxGeometry(0.16, 0.36, 0.05), wool, [0, -0.18, 0]);
      add(tail, new THREE.BoxGeometry(0.165, 0.05, 0.055), stripe, [0, -0.22, 0]);
      for (let i = 0; i < 4; i++) add(tail, new THREE.BoxGeometry(0.018, 0.07, 0.03), stripe, [-0.06 + i * 0.04, -0.39, 0]);
      return g;
    }
    case "bowtie": {
      const silk = mat("#C2304A", { roughness: 0.35, sheen: 0.8, sheenColor: new THREE.Color("#FF9AB0"), clearcoat: 0.4 });
      for (const s of [-1, 1]) add(g, new THREE.ConeGeometry(0.1, 0.17, 24), silk, [s * 0.09, -0.02, 0.55], [1, 1, 0.45], [0, 0, (s * Math.PI) / 2]);
      add(g, ball(0.045, 16, 12), silk, [0, -0.02, 0.57], [1, 1, 0.7]);
      return g;
    }
    case "hoodie": {
      const cotton = knit("#7D8596");
      flat(add(g, ring(0.5, 0.13), cotton, [0, 0, 0], [1, 1, 0.75]));
      // The hood bunched up behind the head.
      add(g, ball(1, 32, 16), cotton, [0, 0.16, -0.42], [0.46, 0.28, 0.2]);
      for (const s of [-1, 1]) {
        add(g, new THREE.CylinderGeometry(0.012, 0.012, 0.3, 8), mat("#F6F1EA"), [s * 0.1, -0.2, 0.58], undefined, [0.25, 0, 0]);
        add(g, new THREE.CylinderGeometry(0.018, 0.018, 0.05, 10), mat("#C9BDB1", { metalness: 0.5 }), [s * 0.1, -0.37, 0.62], undefined, [0.25, 0, 0]);
      }
      return g;
    }
  }
}

export interface Outfit {
  hat: THREE.Group | null;
  glasses: THREE.Group | null;
  neck: THREE.Group | null;
}

/** Build the hat, glasses and neckwear for a look, fitted to a pet. */
export function buildOutfit(look: { hat: HatId; glasses: GlassesId; neck: NeckId }, fit: { hat: Fit; glasses: Fit; neck: Fit }): Outfit {
  const wrap = (piece: THREE.Group | null, at: THREE.Vector3, f: Fit) => (piece ? fitted(piece, at, f) : null);
  return {
    hat: wrap(hat(look.hat), ATTACH.hat, fit.hat),
    glasses: wrap(glasses(look.glasses), ATTACH.glasses, fit.glasses),
    neck: wrap(neck(look.neck), ATTACH.neck, fit.neck),
  };
}

/** Free a piece's geometry and materials (some geometry is shared between meshes; disposing twice is harmless). */
export function disposePiece(o: THREE.Object3D | null) {
  o?.removeFromParent();
  o?.traverse((x) => {
    if (x instanceof THREE.Mesh) {
      x.geometry.dispose();
      (Array.isArray(x.material) ? x.material : [x.material]).forEach((m) => m.dispose());
    }
  });
}

/** Board paint: the shell, its underside, and the glow of the rim and thrusters. `holo` cycles hue. */
/** Paint for each board (the bare option has no board to paint). */
export const BOARD_PAINT: Record<Exclude<BoardId, "none">, { shell: string; under: string; glow: string; shellOpts: THREE.MeshPhysicalMaterialParameters }> = {
  orange: { shell: "#F2762E", under: "#7A300A", glow: "#FFC36B", shellOpts: { metalness: 0, roughness: 0.3, iridescence: 0 } },
  teal: { shell: "#1FA7A0", under: "#0C4A47", glow: "#7FF5E6", shellOpts: { metalness: 0, roughness: 0.3, iridescence: 0 } },
  midnight: { shell: "#22243A", under: "#0B0B12", glow: "#8FA8FF", shellOpts: { metalness: 0.35, roughness: 0.25, iridescence: 0 } },
  holo: { shell: "#DCDCF2", under: "#5B4F9A", glow: "#FF9AE6", shellOpts: { metalness: 0.65, roughness: 0.18, iridescence: 1, iridescenceIOR: 1.7, iridescenceThicknessRange: [200, 900] } },
};
