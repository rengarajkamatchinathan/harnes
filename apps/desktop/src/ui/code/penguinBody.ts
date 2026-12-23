// The penguin's anatomy for penguin3d.ts: one continuous body-and-head surface (so the head
// turns on a neck instead of sitting on the body like a snowman), feathered markings painted on
// it rather than pasted-on parts, and the separate pieces a real penguin has (flippers, webbed
// feet, stiff tail, hooked beak). Units: the penguin stands on y = 0, faces +z, about 1.83 tall.
// Pure geometry and textures, no scene: penguin3d.ts builds the rig around them.
import * as THREE from "three";

const TAU = Math.PI * 2;
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** One cross-section: height, half-width, depth in front and behind the centre, centre's z. */
interface Row {
  y: number;
  w: number;
  f: number;
  b: number;
  z: number;
}

/** The silhouette from the feet up: a full lower belly, sloping shoulders, a slim neck waist,
 *  a sleek head a little forward of the body. Real penguins are pear-shaped, not egg-shaped. */
const PROFILE: Row[] = [
  { y: 0, w: 0, f: 0, b: 0, z: 0.02 },
  { y: 0.03, w: 0.27, f: 0.25, b: 0.25, z: 0.02 },
  { y: 0.13, w: 0.44, f: 0.42, b: 0.4, z: 0.03 },
  { y: 0.32, w: 0.545, f: 0.53, b: 0.47, z: 0.045 },
  { y: 0.53, w: 0.565, f: 0.55, b: 0.46, z: 0.05 },
  { y: 0.76, w: 0.53, f: 0.52, b: 0.42, z: 0.045 },
  { y: 0.96, w: 0.455, f: 0.45, b: 0.36, z: 0.035 },
  { y: 1.12, w: 0.365, f: 0.37, b: 0.3, z: 0.03 },
  { y: 1.25, w: 0.315, f: 0.315, b: 0.29, z: 0.035 },
  { y: 1.37, w: 0.315, f: 0.33, b: 0.3, z: 0.05 },
  { y: 1.5, w: 0.33, f: 0.34, b: 0.31, z: 0.06 },
  { y: 1.63, w: 0.29, f: 0.3, b: 0.285, z: 0.06 },
  { y: 1.74, w: 0.21, f: 0.215, b: 0.215, z: 0.05 },
  { y: 1.81, w: 0.1, f: 0.1, b: 0.1, z: 0.045 },
  { y: 1.835, w: 0, f: 0, b: 0, z: 0.045 },
];
export const HEAD_TOP = 1.835;
/** Where the head bone pivots (the base of the neck). */
export const NECK = new THREE.Vector3(0, 1.26, 0.05);

const cr = (p0: number, p1: number, p2: number, p3: number, t: number) =>
  0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t);

/** The profile resampled into `n + 1` smooth rings (Catmull-Rom through the rows). */
function rings(n: number): Row[] {
  const out: Row[] = [];
  const last = PROFILE.length - 1;
  for (let i = 0; i <= n; i++) {
    const u = (i / n) * last;
    const k = Math.min(last - 1, Math.floor(u));
    const t = u - k;
    const r = (d: number) => PROFILE[Math.max(0, Math.min(last, k + d))];
    const at = (key: keyof Row) => cr(r(-1)[key], r(0)[key], r(1)[key], r(2)[key], t);
    out.push({ y: at("y"), w: Math.max(0, at("w")), f: Math.max(0, at("f")), b: Math.max(0, at("b")), z: at("z") });
  }
  out[0] = { ...PROFILE[0] };
  out[n] = { ...PROFILE[last] };
  return out;
}

const DENSE = rings(240);
/** The body's surface at height `y`, `ang` radians round from straight ahead (+ toward +x). */
export function surfaceAt(y: number, ang: number): THREE.Vector3 {
  let i = 1;
  while (i < DENSE.length - 1 && DENSE[i].y < y) i++;
  const a = DENSE[i - 1];
  const b = DENSE[i];
  const t = b.y === a.y ? 0 : (y - a.y) / (b.y - a.y);
  const L = (k: keyof Row) => a[k] + (b[k] - a[k]) * t;
  const c = Math.cos(ang);
  return new THREE.Vector3(Math.sin(ang) * L("w"), y, L("z") + c * (c > 0 ? L("f") : L("b")));
}

// ── Colours (sRGB; THREE.Color converts them to linear for vertex colours). ──
const C = {
  head: new THREE.Color("#101116"),
  back: new THREE.Color("#1A1D25"),
  slate: new THREE.Color("#2B303C"),
  belly: new THREE.Color("#F2F1EC"),
  bellyEdge: new THREE.Color("#C9CACF"),
};

/** The colour of the feathers at a point: black back and head, white front with a crisp but
 *  soft edge that rises to a throat line under the chin, slate sheen on the upper back, and
 *  occlusion baked in where the body meets the ground. */
function feather(y: number, front: number, out: THREE.Color) {
  // How far round the sides the white reaches: wide on the belly, narrowing to the throat.
  const thr = 0.3 + 0.3 * smooth(0.85, 1.3, y) - 0.15 * (1 - smooth(0.05, 0.45, y));
  const chin = 1.3 - 0.07 * (1 - front);
  const white = smooth(thr - 0.08, thr + 0.08, front) * (1 - smooth(chin - 0.018, chin + 0.018, y));
  const dark = out.copy(C.back).lerp(C.head, smooth(1.15, 1.45, y));
  // Slate on the upper back and shoulders, where real feathers catch the sky.
  dark.lerp(C.slate, smooth(0.0, -0.8, front) * smooth(0.55, 1.05, y) * (1 - smooth(1.2, 1.4, y)) * 0.8);
  const w = C.belly.clone().lerp(C.bellyEdge, 1 - smooth(thr + 0.05, thr + 0.45, front));
  dark.lerp(w, white);
  // Occlusion toward the ground.
  dark.multiplyScalar(0.45 + 0.55 * smooth(0, 0.2, y));
  return dark;
}

/** The body and head as one skinned surface: weights blend from the body bone (0) to the head
 *  bone (1) through the neck, so turning the head bends the neck. */
export function bodyGeometry(): THREE.BufferGeometry {
  const R = rings(96);
  const SEG = 80;
  const pos: number[] = [];
  const uv: number[] = [];
  const col: number[] = [];
  const si: number[] = [];
  const sw: number[] = [];
  const c = new THREE.Color();
  for (const r of R) {
    for (let s = 0; s <= SEG; s++) {
      // s = 0 is straight behind (the UV seam is at the back), half way round is straight ahead.
      const ang = (s / SEG) * TAU + Math.PI;
      const front = Math.cos(ang);
      pos.push(Math.sin(ang) * r.w, r.y, r.z + front * (front > 0 ? r.f : r.b));
      uv.push(s / SEG, r.y / HEAD_TOP);
      feather(r.y, front, c);
      col.push(c.r, c.g, c.b);
      const h = smooth(1.1, 1.36, r.y);
      si.push(0, 1, 0, 0);
      sw.push(1 - h, h, 0, 0);
    }
  }
  const idx: number[] = [];
  const W = SEG + 1;
  for (let i = 0; i < R.length - 1; i++)
    for (let s = 0; s < SEG; s++) {
      const a = i * W + s;
      const b = a + W;
      idx.push(a, a + 1, b, a + 1, b + 1, b);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(si, 4));
  g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(sw, 4));
  g.setIndex(idx);
  g.computeVertexNormals();
  // Weld the seam's normals, and point the poles straight down and up.
  const n = g.getAttribute("normal") as THREE.BufferAttribute;
  for (let i = 0; i < R.length; i++) {
    const a = i * W;
    const b = a + SEG;
    const v = new THREE.Vector3(n.getX(a) + n.getX(b), n.getY(a) + n.getY(b), n.getZ(a) + n.getZ(b)).normalize();
    n.setXYZ(a, v.x, v.y, v.z);
    n.setXYZ(b, v.x, v.y, v.z);
  }
  for (let s = 0; s <= SEG; s++) {
    n.setXYZ(s, 0, -1, 0);
    n.setXYZ((R.length - 1) * W + s, 0, 1, 0);
  }
  return g;
}

/** A flipper: a thin, tapered, slightly swept-back blade hanging from y = 0, white underneath.
 *  Built for the right side (outer face +x); mirror it with scale.x = -1 for the left. */
export function flipperGeometry(len = 0.62): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 22, 18);
  const p = g.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const t = (1 - y) / 2; // 0 at the shoulder, 1 at the tip
    const taper = 1 - 0.6 * t * t;
    p.setXYZ(i, x * 0.042 * (1 - 0.45 * t) + 0.05 * t * t, y * (len / 2) - len / 2, z * 0.14 * taper - 0.07 * t * t + 0.02);
  }
  g.computeVertexNormals();
  const nrm = g.getAttribute("normal") as THREE.BufferAttribute;
  const col: number[] = [];
  const c = new THREE.Color();
  const under = new THREE.Color("#E4E3DF");
  for (let i = 0; i < p.count; i++) {
    const inner = smooth(-0.25, -0.7, nrm.getX(i));
    c.copy(C.back).lerp(under, inner * 0.9);
    col.push(c.r, c.g, c.b);
  }
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  return g;
}

/** A webbed foot with three toes, flat on y = 0, toes toward +z. */
export function footGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-0.065, 0);
  s.lineTo(-0.115, 0.15);
  s.quadraticCurveTo(-0.05, 0.125, 0, 0.19);
  s.quadraticCurveTo(0.05, 0.125, 0.115, 0.15);
  s.lineTo(0.065, 0);
  s.quadraticCurveTo(0, -0.05, -0.065, 0);
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.02, bevelEnabled: true, bevelThickness: 0.014, bevelSize: 0.014, bevelSegments: 2, curveSegments: 8 });
  g.rotateX(Math.PI / 2);
  g.translate(0, 0.034, 0);
  return g;
}

/** The upper beak: short, slim and hooked at the tip, base at z = 0, tip toward +z. */
export function beakGeometry(len: number, r: number, hook: number): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(r, len, 20, 6);
  g.rotateX(Math.PI / 2);
  g.translate(0, 0, len / 2);
  const p = g.getAttribute("position") as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const t = p.getZ(i) / len;
    p.setY(i, p.getY(i) * 0.72 - hook * t * t * t);
  }
  g.computeVertexNormals();
  return g;
}

/** The stiff tail feathers: a flat wedge pointing back and down. */
export function tailGeometry(): THREE.BufferGeometry {
  const g = new THREE.ConeGeometry(0.15, 0.3, 18, 1);
  g.scale(1, 1, 0.32);
  g.rotateX(-Math.PI / 2 - 0.42);
  return g;
}

// ── Textures, made once and shared by every penguin on the page. ──

/** A tiny seeded random, so every penguin gets the same feathers. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let feathers: THREE.Texture | null = null;
/** A tiling bump map of small overlapping feathers, tips down, each raised toward its tip. */
export function featherBump(): THREE.Texture {
  if (feathers) return feathers;
  const N = 256;
  const cv = document.createElement("canvas");
  cv.width = cv.height = N;
  const g = cv.getContext("2d")!;
  g.fillStyle = "#7a7a7a";
  g.fillRect(0, 0, N, N);
  const rnd = seeded(7);
  const rows = 16;
  const cols = 16;
  const fw = N / cols;
  const fh = N / rows;
  // Higher rows are drawn last, so their tips lie over the roots of the row below.
  for (let r = rows - 1; r >= 0; r--)
    for (let k = 0; k < cols; k++) {
      const x = (k + (r % 2) * 0.5 + (rnd() - 0.5) * 0.7) * fw;
      const y = (r + (rnd() - 0.5) * 0.7) * fh;
      const lift = 0.6 + rnd() * 0.4;
      const ew = fw * (0.5 + rnd() * 0.3);
      const eh = fh * (0.8 + rnd() * 0.5);
      const rot = (rnd() - 0.5) * 0.5;
      for (const dx of [-N, 0, N])
        for (const dy of [-N, 0, N]) {
          const cx = x + dx;
          const cy = y + dy;
          const gr = g.createLinearGradient(cx, cy - fh, cx, cy + fh * 0.9);
          const hi = Math.round(122 + 60 * lift);
          gr.addColorStop(0, "#6c6c6c");
          gr.addColorStop(0.78, `rgb(${hi},${hi},${hi})`);
          gr.addColorStop(1, "#5a5a5a");
          g.fillStyle = gr;
          g.beginPath();
          g.ellipse(cx, cy, ew, eh, rot, 0, TAU);
          g.fill();
        }
    }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(6, 7);
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 4;
  return (feathers = t);
}

let shadowTex: THREE.Texture | null = null;
/** A soft round shadow (black, fading to clear at the edge) for contact shadows. */
export function shadowTexture(): THREE.Texture {
  if (shadowTex) return shadowTex;
  const N = 128;
  const cv = document.createElement("canvas");
  cv.width = cv.height = N;
  const g = cv.getContext("2d")!;
  const gr = g.createRadialGradient(N / 2, N / 2, 0, N / 2, N / 2, N / 2);
  gr.addColorStop(0, "rgba(0,0,0,0.9)");
  gr.addColorStop(0.35, "rgba(0,0,0,0.6)");
  gr.addColorStop(0.7, "rgba(0,0,0,0.18)");
  gr.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = gr;
  g.fillRect(0, 0, N, N);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return (shadowTex = t);
}

/** A contact-shadow disc lying flat (y up), `w` by `d` across. */
export function shadowMesh(w: number, d: number): THREE.Mesh {
  const m = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false, toneMapped: false }),
  );
  m.rotation.x = -Math.PI / 2;
  m.scale.set(w, d, 1);
  m.renderOrder = -1;
  return m;
}
