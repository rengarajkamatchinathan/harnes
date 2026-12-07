// The coder penguin in 3D (three.js): a charcoal penguin in orange studio headphones on a glossy
// hoverboard, lit by a warm key light, a cool rim light, an environment map and the orange glow
// of its thrusters. Everything that moves is a joint (rig, bank, body, head, flippers, jaw, lids,
// irises) driven each frame towards the pose for the current action, so poses blend smoothly.
// Not React: CodeMascot.tsx owns one per sprite, calls setState, and disposes it on unmount.
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { BOARD_PAINT, buildOutfit, disposePiece, type Outfit } from "./accessories3d";
import { petById } from "./mascots";
import { DEFAULT_LOOK, sameLook, type PetLook } from "./wardrobe";

export interface Penguin3DState {
  action?: string;
  asleep?: boolean;
  eyes?: "open" | "droopy" | "x" | "swirl";
  /** -1 … 1: look left … right. */
  eyeShift?: number;
  /** Hold still: draw only when the state changes. */
  still?: boolean;
}

/** The sprite box is BOX world units wide; the canvas shows CANVAS_SCALE times that. */
export const BOX = 3;
export const CANVAS_SCALE = 1.5;
/** Where the canvas sits over the sprite box, as fractions of the box size. */
export const CANVAS_OFFSET = { left: -0.25, top: -0.3 };
/** World y of the top of the sprite box (the board's underside sits near its bottom). */
const BOX_TOP = 2.64;

/** What the camera frames: the whole pet in its sprite box, or a close-up for wardrobe thumbnails. */
export type Framing = "full" | "hat" | "glasses" | "neck" | "board";
/** Close-ups: centre height, height shown, and how far above the camera looks down (radians). */
const CLOSE_UPS: Record<Exclude<Framing, "full">, { y: number; h: number; tilt: number }> = {
  hat: { y: 1.95, h: 1.55, tilt: 0.12 },
  glasses: { y: 1.62, h: 0.95, tilt: 0.05 },
  neck: { y: 1.4, h: 1.45, tilt: 0.1 },
  board: { y: 0.55, h: 3, tilt: 0.42 },
};

const GLOW = new THREE.Color("#FFC36B");
const FPS = 30;

const TAU = Math.PI * 2;
/** 0 → 1 → 0 over [a, b] of a 0…1 phase, held at 1 between rise and fall. */
function envelope(p: number, rise: number, fall: number): number {
  if (p <= 0 || p >= 1) return 0;
  if (p < rise) return p / rise;
  if (p > fall) return (1 - p) / (1 - fall);
  return 1;
}
const ease = (x: number) => x * x * (3 - 2 * x);

interface Joints {
  rigY: number;
  rigPitch: number;
  bankZ: number;
  bankX: number;
  yaw: number;
  squash: number;
  lean: number;
  pitch: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  /** Flipper raise (out and up), forward swing, and inward sweep (across the body), per side. */
  lRaise: number;
  lFwd: number;
  lIn: number;
  rRaise: number;
  rFwd: number;
  rIn: number;
  jaw: number;
  /** 0 open … 1 shut (negative: wide). */
  lid: number;
  irisX: number;
  irisY: number;
  thrust: number;
}

const REST: Joints = {
  rigY: 0,
  rigPitch: 0,
  bankZ: 0,
  bankX: 0,
  yaw: 0,
  squash: 1,
  lean: 0,
  pitch: 0,
  headYaw: 0,
  headPitch: 0,
  headRoll: 0,
  lRaise: 0.22,
  lFwd: 0,
  lIn: 0,
  rRaise: 0.22,
  rFwd: 0,
  rIn: 0,
  jaw: 0,
  lid: 0.18,
  irisX: 0,
  irisY: 0,
  thrust: 0.45,
};

/** The pose for `action` at time `t`, `at` seconds after the action started. */
function poseFor(action: string, t: number, at: number, s: Penguin3DState): Joints {
  const j: Joints = { ...REST };
  // Resting: a slow hover and the faintest bank and breath.
  j.rigY = Math.sin((t * TAU) / 4) * 0.06;
  j.bankZ = Math.sin((t * TAU) / 6) * 0.02;
  j.squash = 1 + Math.sin((t * TAU) / 4) * 0.01;
  if (s.eyes === "droopy") j.lid = 0.55;
  const shift = Math.max(-1, Math.min(1, s.eyeShift ?? 0));
  j.irisX = shift * 0.035;
  j.headYaw = shift * 0.18;

  const k = (dur: number, rise = 0.2, fall = 0.8) => ease(envelope(at / dur, rise, fall));
  switch (action) {
    case "look": {
      const p = at / 2.6;
      const side = p < 0.5 ? -1 : 1;
      const amt = ease(envelope(p < 0.5 ? p * 2 : (p - 0.5) * 2, 0.35, 0.75));
      j.headYaw = side * 0.65 * amt;
      j.irisX = side * 0.03 * amt;
      break;
    }
    case "glance":
      j.headPitch = 0.12;
      j.headYaw = shift * 0.35;
      j.irisX = shift * 0.04;
      break;
    case "headphones": {
      const a = k(2.2);
      j.rRaise = 0.22 + 2.25 * a;
      j.rFwd = 0.35 * a;
      j.headRoll = -0.18 * a;
      break;
    }
    case "scratch": {
      const a = k(2, 0.15, 0.85);
      j.rRaise = 0.22 + (2.45 + Math.sin(at * 40) * 0.12) * a;
      j.rFwd = 0.2 * a;
      j.lid = 0.18 + 0.35 * a;
      j.headRoll = -0.12 * a;
      break;
    }
    case "peer": {
      const a = k(2.4, 0.25, 0.75);
      j.lean = -0.28 * a;
      j.headPitch = 0.42 * a;
      j.headYaw = -0.3 * a;
      j.irisY = -0.03 * a;
      break;
    }
    case "polish": {
      const a = k(2.6, 0.12, 0.88);
      j.lFwd = (0.9 + Math.sin(at * 14) * 0.25) * a;
      j.lRaise = 0.22 - 0.1 * a;
      j.lean = 0.1 * a;
      j.headPitch = 0.38 * a;
      j.irisY = -0.03 * a;
      break;
    }
    case "vibe": {
      const beat = Math.max(0, Math.sin((t * TAU) / 0.6));
      j.headPitch = 0.16 * beat;
      j.headRoll = Math.sin((t * TAU) / 1.2) * 0.08;
      j.lRaise = 0.22 + 0.3 * beat;
      j.rRaise = 0.22 + 0.25 * Math.max(0, Math.sin((t * TAU) / 1.2));
      j.lid = 0.45;
      j.thrust = 0.85;
      break;
    }
    case "yawn": {
      const a = k(2.2, 0.3, 0.7);
      j.jaw = 0.75 * a;
      j.headPitch = -0.3 * a;
      j.lid = 0.18 + 0.75 * a;
      j.lRaise = 0.22 + 0.6 * a;
      j.rRaise = 0.22 + 0.6 * a;
      break;
    }
    case "stretch": {
      const a = k(2, 0.3, 0.7);
      j.lRaise = 0.22 + 2.6 * a;
      j.rRaise = 0.22 + 2.6 * a;
      j.squash = 1 + 0.08 * a;
      j.headPitch = -0.2 * a;
      j.lid = 0.18 + 0.6 * a;
      break;
    }
    case "loaf":
      j.squash = 0.86;
      j.rigY *= 0.5;
      j.lRaise = 0.05;
      j.rRaise = 0.05;
      j.lid = 0.4;
      break;
    case "startle": {
      const a = envelope(at / 0.7, 0.3, 0.6);
      j.rigY += 0.3 * a;
      j.squash = 1 + 0.06 * a;
      j.lRaise = 0.22 + 1 * a;
      j.rRaise = 0.22 + 1 * a;
      j.lid = -0.25;
      j.thrust = 1;
      break;
    }
    case "fly":
      j.thrust = 1;
      j.bankZ = -0.16;
      j.bankX = 0.12;
      j.lRaise = 0.7;
      j.rRaise = 0.7;
      break;
    case "celebrate":
      j.yaw = ease(Math.min(1, at / 1.2)) * TAU;
      j.lRaise = 1.4 + Math.sin(at * 26) * 0.5;
      j.rRaise = 1.4 + Math.sin(at * 26 + Math.PI) * 0.5;
      j.thrust = 1;
      j.lid = 0.5;
      break;
    case "spin":
      j.yaw = ease(Math.min(1, at / 1)) * TAU;
      j.lRaise = 1.2;
      j.rRaise = 1.2;
      j.thrust = 1;
      break;
    case "flip":
      j.rigPitch = -ease(Math.min(1, at / 1)) * TAU;
      j.rigY += Math.sin(Math.min(1, at / 1) * Math.PI) * 0.7;
      j.thrust = 1;
      break;
    case "error":
      j.thrust = Math.sin(t * 37) > 0.2 ? 0.9 : 0.05;
      j.lRaise = 0.9;
      j.rRaise = 0.9;
      j.headPitch = -0.12;
      break;
    case "dizzy":
      j.headRoll = Math.sin(t * 9) * 0.22;
      j.lean = Math.sin(t * 9 + 1) * 0.12;
      break;
    case "raise":
      j.rRaise = 2.5 + Math.sin(t * 7) * 0.15;
      j.headRoll = -0.08;
      j.headPitch = -0.08;
      break;
    case "ponder":
      j.rFwd = 2.2;
      j.rIn = 0.8;
      j.rRaise = 0;
      j.headPitch = -0.2;
      j.headYaw = 0.15;
      j.headRoll = 0.08;
      j.irisX = 0.03;
      j.irisY = 0.035;
      break;
    case "sniff":
      j.pitch = 0.12;
      j.headPitch = 0.32 + Math.sin(t * 12) * 0.06;
      j.headYaw = Math.sin(t * 2.2) * 0.25;
      j.irisY = -0.03;
      break;
    case "type":
      j.lFwd = 1.15 + Math.sin(t * 24) * 0.14;
      j.rFwd = 1.15 + Math.sin(t * 24 + Math.PI) * 0.14;
      j.lIn = 0.45;
      j.rIn = 0.45;
      j.lRaise = 0;
      j.rRaise = 0;
      j.headPitch = 0.34;
      j.irisY = -0.03;
      break;
    case "tool":
      j.rFwd = 0.95 + Math.sin(t * 14) * 0.3;
      j.rRaise = 0.6;
      j.headPitch = 0.2;
      break;
    case "juggle":
      j.lFwd = 0.9 + Math.sin(t * 8) * 0.35;
      j.rFwd = 0.9 + Math.sin(t * 8 + Math.PI) * 0.35;
      j.lRaise = 0.6;
      j.rRaise = 0.6;
      j.headPitch = -0.25;
      break;
    case "watch":
      j.lFwd = 1.95;
      j.lIn = 0.7;
      j.lRaise = 0;
      j.headPitch = 0.36;
      j.headYaw = -0.32;
      j.irisX = -0.03;
      j.irisY = -0.03;
      break;
    case "wave":
      j.rRaise = 2.3 + Math.sin(t * 14) * 0.35;
      j.headRoll = -0.1;
      break;
    case "pet":
      j.lid = 0.85;
      j.headRoll = Math.sin(t * 6) * 0.1;
      break;
    case "hello": {
      // Picked in the pet studio: crouch, hop with flippers up, land with a little squash.
      const p = at / 0.9;
      if (p >= 1) break;
      const up = p < 0.2 ? 0 : Math.sin(((p - 0.2) / 0.8) * Math.PI);
      j.rigY += 0.5 * up;
      j.squash = p < 0.2 ? 1 - 0.12 * Math.sin((p / 0.2) * Math.PI) : 1 + 0.05 * up;
      j.lRaise = 0.22 + 1.3 * up;
      j.rRaise = 0.22 + 1.3 * up;
      j.lid = 0.18 + 0.4 * up;
      j.thrust = 1;
      break;
    }
  }
  if (s.asleep) {
    j.rigY = -0.2 + Math.sin((t * TAU) / 5) * 0.015;
    j.bankZ = 0;
    j.squash = 0.9 + Math.sin((t * TAU) / 3.6) * 0.012;
    j.headPitch = 0.38;
    j.headRoll = 0.1;
    j.lRaise = 0.05;
    j.rRaise = 0.05;
    j.lid = 1;
    j.thrust = 0;
  }
  return j;
}

function physical(color: string, o: THREE.MeshPhysicalMaterialParameters = {}) {
  return new THREE.MeshPhysicalMaterial({ color, roughness: 0.5, ...o });
}

export class Penguin3D {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(26, 1, 0.1, 50);
  private env: THREE.WebGLRenderTarget;
  private parts: Record<string, THREE.Object3D> = {};
  private flames: THREE.Mesh[] = [];
  private sparks: { mesh: THREE.Mesh; x: number; phase: number }[] = [];
  private glowMats: THREE.MeshStandardMaterial[] = [];
  /** Everything tinted by the board's glow colour: flames, sparks (basic materials). */
  private glowTints: THREE.MeshBasicMaterial[] = [];
  private shellMat!: THREE.MeshPhysicalMaterial;
  private underMat!: THREE.MeshPhysicalMaterial;
  /** The headphone band and its sliders, hidden under a hat. */
  private band: THREE.Object3D[] = [];
  private outfit: Outfit = { hat: null, glasses: null, neck: null };
  private look: PetLook = DEFAULT_LOOK;
  private pet = "";
  private framing: Framing = "full";
  /** Draw only the worn accessories (wardrobe tiles): the pet itself is hidden. */
  private solo = false;
  private underLight: THREE.PointLight;
  private bounceLight: THREE.PointLight;
  private eyeMarks: { x: THREE.Object3D[]; swirl: THREE.Object3D[]; irises: THREE.Object3D[] } = { x: [], swirl: [], irises: [] };
  private lids: THREE.Object3D[] = [];
  private cur: Joints = { ...REST };
  private state: Penguin3DState = {};
  private action = "";
  private actionAt = 0;
  private nextBlink = 2;
  private raf = 0;
  private last = 0;
  private lastDraw = 0;
  private clock = 0;
  private disposed = false;
  /** Called each frame with the hover offset in world units (for overlays that follow it). */
  onFrame: ((rigY: number) => void) | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "low-power" });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.setClearColor(0x000000, 0);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.env = pmrem.fromScene(new RoomEnvironment(), 0.04);
    pmrem.dispose();
    this.scene.environment = this.env.texture;
    this.scene.environmentIntensity = 0.55;

    // Lights: soft sky/ground fill, warm key from front-right, cool rim from back-left, and the
    // thrusters' orange glow from under the board and off the deck.
    this.scene.add(new THREE.HemisphereLight("#E8EEFF", "#4A3426", 0.7));
    const key = new THREE.DirectionalLight("#FFF4E6", 2.1);
    key.position.set(3, 5, 5);
    this.scene.add(key);
    const rim = new THREE.DirectionalLight("#9FB4FF", 1.6);
    rim.position.set(-4, 3, -4);
    this.scene.add(rim);
    this.underLight = new THREE.PointLight("#FF8A3C", 6, 3, 2);
    this.underLight.position.set(0, -0.45, 0.4);
    this.scene.add(this.underLight);
    this.bounceLight = new THREE.PointLight("#FF9A50", 1.6, 2.2, 2);
    this.bounceLight.position.set(0, 0.25, 1);

    this.build();
    this.frameCamera();
  }

  private frameCamera() {
    // Full: the canvas covers CANVAS_SCALE × the box; aim at its centre from a little above.
    const close = this.framing === "full" ? null : CLOSE_UPS[this.framing];
    const viewH = close ? close.h : BOX * CANVAS_SCALE;
    const centerY = close ? close.y : BOX_TOP - (CANVAS_OFFSET.top + CANVAS_SCALE / 2) * BOX;
    const dist = viewH / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const tilt = close ? close.tilt : 0.16;
    this.camera.position.set(0, centerY + Math.sin(tilt) * dist, Math.cos(tilt) * dist);
    this.camera.lookAt(0, centerY, 0);
  }

  private build() {
    const S = this.scene;
    const p = this.parts;
    const body = physical("#2B2B33", { roughness: 0.62, sheen: 0.6, sheenColor: new THREE.Color("#8A8AA0"), sheenRoughness: 0.5 });
    const belly = physical("#F6F1EA", { roughness: 0.7, sheen: 0.4, sheenColor: new THREE.Color("#FFFFFF") });
    const beak = physical("#F2992E", { roughness: 0.35, clearcoat: 0.6, clearcoatRoughness: 0.3 });
    const dark = physical("#17171B", { roughness: 0.4 });
    const orange = physical("#F2762E", { roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.15 });
    const metal = physical("#4A4A55", { metalness: 0.9, roughness: 0.28 });
    const white = physical("#FFFFFF", { roughness: 0.15, clearcoat: 1 });
    const iris = physical("#2A1C12", { roughness: 0.1, clearcoat: 1 });
    const lidMat = physical("#E9DFD2", { roughness: 0.6 });
    const glow = () => {
      const m = new THREE.MeshStandardMaterial({ color: GLOW, emissive: GLOW, emissiveIntensity: 2 });
      this.glowMats.push(m);
      return m;
    };
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material, parent: THREE.Object3D, pos?: [number, number, number], scale?: [number, number, number]) => {
      const x = new THREE.Mesh(g, m);
      if (pos) x.position.set(...pos);
      if (scale) x.scale.set(...scale);
      parent.add(x);
      return x;
    };
    const sphere = new THREE.SphereGeometry(1, 40, 28);

    // turn: the pet studio's turntable, under everything the poses move.
    const turn = (p.turn = new THREE.Group());
    S.add(turn);
    const rig = (p.rig = new THREE.Group());
    turn.add(rig);
    const bank = (p.bank = new THREE.Group());
    rig.add(bank);
    const spin = (p.spin = new THREE.Group());
    bank.add(spin);
    spin.add(this.bounceLight);

    // ── The board: glossy orange shell, dark grip, glowing rim, two thruster pads. ──
    const board = (p.board = new THREE.Group());
    spin.add(board);
    const disc = new THREE.CylinderGeometry(1, 1, 1, 72);
    this.underMat = physical("#7A300A", { roughness: 0.5 });
    mesh(disc, this.underMat, board, [0, -0.13, 0], [1.26, 0.1, 0.56]);
    this.shellMat = physical("#F2762E", { roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.15 });
    mesh(disc, this.shellMat, board, [0, -0.04, 0], [1.36, 0.18, 0.63]);
    mesh(disc, physical("#26262C", { roughness: 0.95 }), board, [0, 0.055, 0], [1.2, 0.02, 0.52]);
    const rimRing = mesh(new THREE.TorusGeometry(1, 0.028, 8, 120), glow(), board, [0, -0.06, 0]);
    rimRing.rotation.x = Math.PI / 2;
    rimRing.scale.set(1.37, 0.64, 1);
    for (const x of [-0.62, 0.62]) {
      mesh(new THREE.CylinderGeometry(0.2, 0.25, 0.12, 32), physical("#1E1E24", { roughness: 0.35, metalness: 0.5 }), board, [x, -0.17, 0]);
      const ring = mesh(new THREE.TorusGeometry(0.15, 0.025, 8, 40), glow(), board, [x, -0.235, 0]);
      ring.rotation.x = Math.PI / 2;
      const flameMat = new THREE.MeshBasicMaterial({ color: GLOW, transparent: true, opacity: 0.75, blending: THREE.AdditiveBlending, depthWrite: false });
      this.glowTints.push(flameMat);
      const flame = mesh(new THREE.ConeGeometry(0.14, 0.55, 24, 1, true), flameMat, board, [x, -0.5, 0]);
      flame.rotation.x = Math.PI;
      const core = mesh(new THREE.ConeGeometry(0.07, 0.3, 16, 1, true), new THREE.MeshBasicMaterial({ color: "#FFFFFF", transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }), board, [x, -0.38, 0]);
      core.rotation.x = Math.PI;
      this.flames.push(flame, core);
      for (let i = 0; i < 3; i++) {
        const spMat = new THREE.MeshBasicMaterial({ color: GLOW, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
        this.glowTints.push(spMat);
        const sp = mesh(new THREE.SphereGeometry(0.025, 8, 6), spMat, board, [x, -0.3, 0]);
        this.sparks.push({ mesh: sp, x, phase: Math.random() });
      }
    }

    // ── The penguin: egg body, belly, head with face mask, eyes, beak, headphones. ──
    const peng = (p.peng = new THREE.Group());
    peng.position.y = 0.06;
    spin.add(peng);
    const egg = [
      [0, 0],
      [0.32, 0.04],
      [0.52, 0.18],
      [0.62, 0.42],
      [0.62, 0.72],
      [0.55, 0.98],
      [0.42, 1.18],
      [0.26, 1.32],
      [0, 1.4],
    ].map(([r, y]) => new THREE.Vector2(r, y));
    mesh(new THREE.LatheGeometry(egg, 64), body, peng, [0, 0.08, 0]);
    mesh(sphere, belly, peng, [0, 0.68, 0.33], [0.47, 0.58, 0.32]);
    for (const x of [-0.19, 0.19]) {
      const foot = mesh(sphere, beak, peng, [x, 0.1, 0.32], [0.15, 0.06, 0.2]);
      foot.rotation.y = x < 0 ? 0.25 : -0.25;
    }

    // Flippers hang from shoulder pivots; raise = out and up, forward = towards the camera.
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.56, 1.0, 0.04);
      peng.add(pivot);
      mesh(sphere, body, pivot, [0, -0.38, 0], [0.1, 0.42, 0.22]);
      p[side < 0 ? "flipL" : "flipR"] = pivot;
      if (side < 0) {
        const watch = new THREE.Group();
        watch.position.set(0, -0.62, 0.06);
        pivot.add(watch);
        const band = mesh(new THREE.TorusGeometry(0.1, 0.025, 8, 24), orange, watch);
        band.rotation.x = Math.PI / 2;
        mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.03, 24), physical("#FFF3E6", { roughness: 0.2, clearcoat: 1 }), watch, [0, 0, 0.1]).rotation.x = Math.PI / 2;
        p.watch = watch;
      }
    }

    const head = (p.head = new THREE.Group());
    head.position.set(0, 1.28, 0);
    peng.add(head);
    mesh(sphere, body, head, [0, 0.26, 0], [0.47, 0.45, 0.45]);
    mesh(sphere, belly, head, [0, 0.22, 0.24], [0.36, 0.3, 0.24]);
    for (const side of [-1, 1]) {
      const eye = new THREE.Group();
      eye.position.set(side * 0.15, 0.3, 0.38);
      head.add(eye);
      mesh(sphere, white, eye, [0, 0, 0], [0.1, 0.11, 0.08]);
      const irisG = new THREE.Group();
      eye.add(irisG);
      mesh(sphere, iris, irisG, [0, -0.01, 0.05], [0.06, 0.065, 0.045]);
      mesh(sphere, new THREE.MeshBasicMaterial({ color: "#FFFFFF" }), irisG, [0.022, 0.022, 0.093], [0.018, 0.018, 0.01]);
      this.eyeMarks.irises.push(irisG);
      const lid = new THREE.Group();
      eye.add(lid);
      // Lids in the face's colour, with a dark lash line along the edge.
      mesh(new THREE.SphereGeometry(1, 24, 12, 0, TAU, 0, Math.PI / 2), lidMat, lid, [0, 0, 0], [0.108, 0.118, 0.09]);
      const lash = mesh(new THREE.TorusGeometry(1, 0.06, 6, 32, Math.PI), dark, lid, [0, 0, 0], [0.108, 0.09, 0.118]);
      lash.rotation.set(Math.PI / 2, 0, 0);
      this.lids.push(lid);
      // ✕ eyes and dizzy swirls, hidden until needed.
      const xg = new THREE.Group();
      xg.position.z = 0.085;
      eye.add(xg);
      for (const r of [Math.PI / 4, -Math.PI / 4]) mesh(new THREE.BoxGeometry(0.17, 0.035, 0.02), dark, xg).rotation.z = r;
      this.eyeMarks.x.push(xg);
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 60; i++) {
        const a = (i / 60) * TAU * 2.5;
        const r = 0.01 + (i / 60) * 0.08;
        pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0));
      }
      const sw = mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 80, 0.011, 6), dark, eye, [0, 0, 0.085]);
      this.eyeMarks.swirl.push(sw);
    }
    for (const side of [-1, 1]) mesh(sphere, new THREE.MeshStandardMaterial({ color: "#F49BB0", transparent: true, opacity: 0.55, roughness: 0.8 }), head, [side * 0.27, 0.13, 0.33], [0.07, 0.04, 0.03]);
    mesh(sphere, physical("#3A1408"), head, [0, 0.15, 0.4], [0.06, 0.05, 0.04]);
    const upper = mesh(new THREE.ConeGeometry(0.095, 0.24, 24), beak, head, [0, 0.19, 0.5], [1.25, 1, 0.55]);
    upper.rotation.x = Math.PI / 2;
    const jaw = (p.jaw = new THREE.Group());
    jaw.position.set(0, 0.155, 0.42);
    head.add(jaw);
    const lower = mesh(new THREE.ConeGeometry(0.075, 0.18, 24), physical("#C0620E", { roughness: 0.4 }), jaw, [0, -0.005, 0.07], [1.15, 1, 0.45]);
    lower.rotation.x = Math.PI / 2;

    // Headphones: a metal band over the head, glossy orange cups, black cushions, a status LED.
    const band = mesh(new THREE.TorusGeometry(0.5, 0.042, 14, 64, Math.PI), metal, head, [0, 0.24, -0.04]);
    band.rotation.x = -0.12;
    this.band.push(band);
    for (const side of [-1, 1]) {
      const cup = mesh(new THREE.CylinderGeometry(0.17, 0.17, 0.13, 40), orange, head, [side * 0.52, 0.22, -0.02]);
      cup.rotation.z = Math.PI / 2;
      const cushion = mesh(new THREE.TorusGeometry(0.12, 0.045, 12, 32), physical("#17171B", { roughness: 0.8 }), head, [side * 0.44, 0.22, -0.02]);
      cushion.rotation.y = Math.PI / 2;
      this.band.push(mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.14, 12), metal, head, [side * 0.5, 0.42, -0.04]));
    }
    mesh(new THREE.SphereGeometry(0.025, 10, 8), glow(), head, [0.6, 0.14, 0.08]);
  }

  setSize(px: number) {
    const s = this.framing === "full" ? px * CANVAS_SCALE : px;
    this.renderer.setSize(s, s, false);
    this.draw();
  }

  /** Dress the pet: hat, glasses, neckwear (fitted per pet) and board paint. */
  setLook(look: PetLook, pet: string) {
    if (pet === this.pet && sameLook(look, this.look)) return;
    const prev = this.look;
    const refit = pet !== this.pet;
    this.look = look;
    this.pet = pet;
    if (refit || look.hat !== prev.hat || look.glasses !== prev.glasses || look.neck !== prev.neck) {
      for (const k of ["hat", "glasses", "neck"] as const) disposePiece(this.outfit[k]);
      this.outfit = buildOutfit(look, petById(pet).fit);
      if (this.outfit.hat) this.parts.head.add(this.outfit.hat);
      if (this.outfit.glasses) this.parts.head.add(this.outfit.glasses);
      if (this.outfit.neck) this.parts.peng.add(this.outfit.neck);
      // A hat goes over the headphones' band; the cups stay on as earmuffs.
      for (const b of this.band) b.visible = !this.outfit.hat;
      this.applySolo();
    }
    const paint = BOARD_PAINT[look.board];
    this.shellMat.color.set(paint.shell);
    this.shellMat.setValues(paint.shellOpts);
    this.underMat.color.set(paint.under);
    this.tintGlow(new THREE.Color(paint.glow));
    this.draw();
  }

  private tintGlow(c: THREE.Color) {
    for (const m of this.glowMats) {
      m.color.copy(c);
      m.emissive.copy(c);
    }
    for (const m of this.glowTints) m.color.copy(c);
    this.underLight.color.copy(c).lerp(new THREE.Color("#FF8A3C"), 0.4);
  }

  /** Turn the whole pet about its vertical axis (the studio's turntable), in radians. */
  setTurn(rad: number) {
    this.parts.turn.rotation.y = rad;
    if (!this.raf) this.draw();
  }

  /** Aim the camera at the whole pet or at one slot (for thumbnails). */
  setFraming(f: Framing) {
    this.framing = f;
    this.frameCamera();
    this.applySolo();
  }

  /** Show only the accessories (true) or the whole dressed pet (false). The board counts as an
   *  accessory only when the camera is on it. */
  setSolo(on: boolean) {
    this.solo = on;
    this.applySolo();
  }

  private applySolo() {
    const { peng, head, board } = this.parts;
    const worn = new Set<THREE.Object3D>();
    for (const piece of [this.outfit.hat, this.outfit.glasses, this.outfit.neck]) if (piece) worn.add(piece);
    const onBoard = this.framing === "board";
    board.visible = !this.solo || onBoard;
    peng.visible = !this.solo || !onBoard;
    for (const c of peng.children) if (c !== head && !worn.has(c)) c.visible = !this.solo;
    for (const c of head.children) if (!worn.has(c)) c.visible = !this.solo && !(this.outfit.hat && this.band.includes(c));
  }

  /** Draw one still frame now, in the rest pose (for thumbnails). */
  snapshot(): string {
    this.stop();
    this.apply(poseFor("", 0, 1, { still: true }), 1);
    this.draw();
    return this.renderer.domElement.toDataURL("image/png");
  }

  /** Start `action` from its beginning, even if it is the current one. */
  replay(action: string) {
    this.action = action;
    this.actionAt = this.clock;
    this.state = { ...this.state, action };
    if (this.state.still) this.setState(this.state);
    else this.start();
  }

  setState(next: Penguin3DState) {
    const action = next.action ?? "";
    if (action !== this.action) {
      this.action = action;
      this.actionAt = this.clock;
    }
    this.state = next;
    if (next.still) {
      this.stop();
      // Hold the action's middle frame, without the hover.
      this.apply(poseFor(action, 0, 1, next), 1);
      this.draw();
    } else this.start();
  }

  private start() {
    if (this.raf || this.disposed) return;
    this.last = performance.now();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      if (document.hidden || now - this.lastDraw < 1000 / FPS - 2) return;
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      this.lastDraw = now;
      this.tick(dt);
    };
    this.raf = requestAnimationFrame(loop);
  }

  private stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private tick(dt: number) {
    this.clock += dt;
    const t = this.clock;
    const target = poseFor(this.action, t, t - this.actionAt, this.state);
    // Blinks: every few seconds unless the lids are already doing something.
    if (t > this.nextBlink) this.nextBlink = t + 3 + Math.random() * 4;
    const blinking = this.nextBlink - t > 3 - 0.14 && !this.state.asleep;
    if (blinking) target.lid = 1;
    this.apply(target, 1 - Math.exp(-dt * 12), t);
    this.draw();
  }

  private apply(j: Joints, k: number, t = 0) {
    const c = this.cur;
    // Spins and flips snap back to 0 between actions rather than unwinding.
    if (j.yaw === 0 && Math.abs(c.yaw) > Math.PI) c.yaw = 0;
    if (j.rigPitch === 0 && Math.abs(c.rigPitch) > Math.PI) c.rigPitch = 0;
    for (const key of Object.keys(j) as (keyof Joints)[]) c[key] += (j[key] - c[key]) * (key === "lid" ? Math.min(1, k * 2.5) : k);
    const p = this.parts;
    p.rig.position.y = c.rigY;
    p.rig.rotation.x = c.rigPitch;
    p.bank.rotation.set(c.bankX, 0, c.bankZ);
    p.spin.rotation.y = c.yaw;
    p.peng.scale.set(1 + (1 - c.squash) * 0.5, c.squash, 1 + (1 - c.squash) * 0.5);
    p.peng.rotation.set(c.pitch, 0, c.lean);
    p.head.rotation.set(c.headPitch, c.headYaw, c.headRoll, "YXZ");
    // Raise first, then swing forward, then sweep in across the body.
    p.flipL.rotation.set(-c.lFwd, c.lIn, -c.lRaise, "YXZ");
    p.flipR.rotation.set(-c.rFwd, -c.rIn, c.rRaise, "YXZ");
    p.jaw.rotation.x = c.jaw;
    for (const lid of this.lids) lid.rotation.x = -1.25 + Math.max(-0.4, c.lid) * 2.85;
    const eyes = this.state.eyes ?? "open";
    for (const ir of this.eyeMarks.irises) {
      ir.position.set(c.irisX, c.irisY, 0);
      ir.visible = eyes !== "x" && eyes !== "swirl";
    }
    for (const x of this.eyeMarks.x) x.visible = eyes === "x";
    for (const s of this.eyeMarks.swirl) {
      s.visible = eyes === "swirl";
      s.rotation.z = -t * 9;
    }
    if (eyes === "x" || eyes === "swirl") for (const lid of this.lids) lid.rotation.x = -1.6;
    p.watch.visible = this.action === "watch";
    // Thrusters: flame length, flicker, glow and the light they throw.
    const flick = 0.85 + Math.sin(t * 61) * 0.08 + Math.sin(t * 37) * 0.07;
    const thrust = c.thrust;
    this.flames.forEach((f, i) => {
      const len = Math.max(0.001, thrust * flick * (i % 2 ? 0.9 : 1));
      f.scale.set(0.7 + 0.3 * thrust, len, 0.7 + 0.3 * thrust);
      f.position.y = -0.235 - 0.275 * len * (i % 2 ? 0.55 : 1);
      f.visible = thrust > 0.03;
    });
    if (this.look.board === "holo" && t) this.tintGlow(new THREE.Color().setHSL((t * 0.08) % 1, 0.85, 0.72));
    for (const m of this.glowMats) m.emissiveIntensity = 0.4 + 1.8 * Math.max(0.15, thrust) * flick;
    this.underLight.intensity = 7 * thrust * flick;
    this.bounceLight.intensity = 0.5 + 1.4 * thrust;
    for (const s of this.sparks) {
      const ph = (t * 1.3 + s.phase) % 1;
      s.mesh.visible = thrust > 0.7;
      s.mesh.position.set(s.x + Math.sin(s.phase * 40) * 0.12 * ph, -0.3 - ph * 0.75, Math.cos(s.phase * 40) * 0.05);
      const sc = 1 - ph;
      s.mesh.scale.setScalar(sc);
    }
    this.onFrame?.(c.rigY);
  }

  private draw() {
    if (!this.disposed) this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      }
    });
    this.env.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.renderer.domElement.remove();
  }
}

/** A penguin on a fresh canvas inside `host`. Each mount gets its own canvas: a canvas whose
 *  context was lost (dispose) can't make another one, which React's dev double-mount would hit. */
export function mountPenguin(host: HTMLElement): Penguin3D {
  const canvas = document.createElement("canvas");
  host.append(canvas);
  try {
    return new Penguin3D(canvas);
  } catch (err) {
    canvas.remove();
    throw err;
  }
}

let glOk: boolean | null = null;
/** Whether this page can draw WebGL (false under jsdom and on blocked GPUs). */
export function canUseWebGL(): boolean {
  if (glOk != null) return glOk;
  try {
    if (typeof navigator !== "undefined" && /jsdom/i.test(navigator.userAgent)) return (glOk = false);
    const c = document.createElement("canvas");
    const ctx = c.getContext("webgl2") ?? c.getContext("webgl");
    glOk = !!ctx;
    (ctx as WebGLRenderingContext | null)?.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    glOk = false;
  }
  return glOk;
}
