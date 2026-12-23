// The coder penguin in 3D (three.js): a black-and-white penguin built like a real one (one
// feathered body and head bending at the neck, swept-back flippers, webbed feet, a stiff tail;
// penguinBody.ts) that can wear studio headphones and ride a glossy hoverboard (both wardrobe
// items, off by default), lit by a warm key light, a cool rim light, an environment map and the
// glow of its thrusters, and grounded by a soft contact shadow. Everything that moves is a joint
// (rig, bank, body, head, flippers, jaw, lids, brows, irises) driven each frame by a spring
// towards the pose for the current action, so poses blend with weight, overshoot and settle; the
// head moves like a bird's, in quick glances that then hold.
// Not React: CodeMascot.tsx owns one per sprite, calls setState, and disposes it on unmount.
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { BOARD_PAINT, buildOutfit, disposePiece, type Outfit } from "./accessories3d";
import { petById } from "./mascots";
import { beakGeometry, bodyGeometry, featherBump, flipperGeometry, footGeometry, NECK, shadowMesh, surfaceAt, tailGeometry } from "./penguinBody";
import { REST_POSES, type RestPose } from "./restPoses";
import { DEFAULT_LOOK, sameLook, type PetLook } from "./wardrobe";

export interface Penguin3DState {
  action?: string;
  asleep?: boolean;
  eyes?: "open" | "droopy" | "x" | "swirl";
  /** -1 … 1: look left … right. */
  eyeShift?: number;
  /** Hold still: draw only when the state changes. */
  still?: boolean;
  /** How it stands while resting (restPoses.ts); none = flippers down, neutral face. */
  rest?: RestPose;
}

/** The sprite box is BOX world units wide; the canvas shows CANVAS_SCALE times that. */
export const BOX = 3;
export const CANVAS_SCALE = 1.5;
/** Where the canvas sits over the sprite box, as fractions of the box size. */
export const CANVAS_OFFSET = { left: -0.25, top: -0.3 };
/** World y of the top of the sprite box (the board's underside sits near its bottom). */
const BOX_TOP = 2.64;
/** Without a board the pet stands on the ground (the sprite box's bottom edge, where a dozing
 *  board settles): the rig drops by this much so its feet land there instead of on a deck. */
const GROUND_DROP = -0.42;

/** What the camera frames: the whole pet in its sprite box, or a close-up for wardrobe thumbnails. */
export type Framing = "full" | "hat" | "glasses" | "neck" | "ears" | "board";
/** Close-ups: centre height, height shown, and how far above the camera looks down (radians). */
const CLOSE_UPS: Record<Exclude<Framing, "full">, { y: number; h: number; tilt: number }> = {
  hat: { y: 1.82, h: 1.35, tilt: 0.12 },
  glasses: { y: 1.56, h: 0.85, tilt: 0.05 },
  neck: { y: 1.3, h: 1.3, tilt: 0.1 },
  ears: { y: 1.6, h: 1.15, tilt: 0.08 },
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
  /** Feather brows: 0 level, + lowered at the inner end (cool, unimpressed), − raised (surprised). */
  brow: number;
  irisX: number;
  irisY: number;
  thrust: number;
}

/** Flipper raise at rest: held a little out from the body, as real penguins do. */
const FR = 0.42;
/** Lids at rest: relaxed and a touch heavy, which reads as unbothered rather than startled. */
const LID = 0.4;

const REST: Joints = {
  rigY: 0,
  rigPitch: 0,
  bankZ: 0,
  bankX: 0,
  yaw: 0,
  squash: 1,
  lean: 0,
  pitch: -0.03,
  headYaw: 0,
  headPitch: -0.04,
  headRoll: 0,
  // Never quite symmetric: one flipper a little further out and back than the other.
  lRaise: FR + 0.03,
  lFwd: -0.14,
  lIn: 0,
  rRaise: FR,
  rFwd: -0.08,
  rIn: 0,
  jaw: 0,
  lid: LID,
  brow: 0.15,
  irisX: 0,
  irisY: 0,
  thrust: 0.45,
};

/** Every joint a pose can set (restPoses.ts names only these). */
export const JOINT_NAMES = Object.keys(REST) as readonly string[];

/** How each joint follows its target: natural frequency (rad/s) and damping ratio. Heavy body,
 *  loose flippers that overshoot, a quick bird's head, near-instant lids and eyes. */
const SPRING: Record<keyof Joints, [number, number]> = {
  rigY: [11, 0.7],
  rigPitch: [12, 0.9],
  bankZ: [7, 0.7],
  bankX: [7, 0.7],
  yaw: [12, 0.9],
  squash: [16, 0.45],
  lean: [7, 0.65],
  pitch: [7, 0.7],
  headYaw: [24, 0.82],
  headPitch: [22, 0.8],
  headRoll: [18, 0.8],
  lRaise: [12, 0.5],
  lFwd: [12, 0.5],
  lIn: [12, 0.55],
  rRaise: [12, 0.5],
  rFwd: [12, 0.5],
  rIn: [12, 0.55],
  jaw: [20, 0.8],
  lid: [50, 1],
  brow: [16, 0.85],
  irisX: [40, 1],
  irisY: [40, 1],
  thrust: [10, 1],
};

/** Smooth noise from a few incommensurate sines: −1 … 1, never repeating in practice. */
const noise = (t: number, seed = 0) => (Math.sin(t * 0.71 + seed) + 0.6 * Math.sin(t * 1.37 + seed * 2.3 + 1.3) + 0.3 * Math.sin(t * 2.69 + seed * 3.1 + 2.1)) / 1.9;

/** The pose for `action` at time `t`, `at` seconds after the action started. `grounded`: no board,
 *  so it stands still on the ground instead of hovering (hops and jumps still leave the ground). */
function poseFor(action: string, t: number, at: number, s: Penguin3DState, grounded = false): Joints {
  const j: Joints = { ...REST };
  // Resting: a slow hover (on a board), the faintest bank, breathing in the chest, and every few
  // seconds the weight shifting from one foot to the other.
  j.rigY = grounded ? 0 : Math.sin((t * TAU) / 4) * 0.06;
  j.bankZ = grounded ? 0 : Math.sin((t * TAU) / 6) * 0.02;
  j.squash = 1 + Math.sin((t * TAU) / 3.6) * 0.012;
  const shift = Math.tanh(Math.sin((t * TAU) / 9 + 0.6) * 3);
  j.lean = (grounded ? 0.035 : 0.015) * shift;
  j.headRoll = -0.02 * shift + 0.03 * noise(t * 0.5, 1);
  j.headPitch += 0.025 * noise(t * 0.4, 2);
  j.lRaise += 0.03 * noise(t * 0.6, 3);
  j.rRaise += 0.03 * noise(t * 0.6, 4);
  // Resting in its conversation's pose; any action starts from the plain one.
  if (!action && s.rest) Object.assign(j, REST_POSES[s.rest]);
  if (s.eyes === "droopy") j.lid = Math.max(j.lid, 0.55);
  // Looking toward you turns the head and eyes on top of the pose.
  const look = Math.max(-1, Math.min(1, s.eyeShift ?? 0));
  j.irisX += look * 0.035;
  j.headYaw += look * 0.18;

  const k = (dur: number, rise = 0.2, fall = 0.8) => ease(envelope(at / dur, rise, fall));
  switch (action) {
    case "look": {
      // A bird's look: snap to one side, hold, snap to the other, hold, back.
      const p = at / 2.6;
      const side = p < 0.5 ? -1 : 1;
      const q = p < 0.5 ? p * 2 : (p - 0.5) * 2;
      const hold = q > 0.1 && q < 0.85 ? 1 : 0;
      j.headYaw = side * 0.7 * hold;
      j.headRoll = side * 0.08 * hold;
      j.irisX = side * 0.03 * hold;
      break;
    }
    case "glance":
      j.headPitch = 0.1;
      j.headYaw = look * 0.4;
      j.irisX = look * 0.04;
      j.brow = 0.05;
      break;
    case "headphones": {
      const a = k(2.2);
      j.rRaise = FR + 2.2 * a;
      j.rFwd = 0.35 * a;
      j.headRoll = -0.18 * a;
      j.lid = LID + 0.25 * a;
      break;
    }
    case "scratch": {
      const a = k(2, 0.15, 0.85);
      j.rRaise = FR + (2.35 + Math.sin(at * 40) * 0.12) * a;
      j.rFwd = 0.2 * a;
      j.lid = LID + 0.3 * a;
      j.headRoll = -0.14 * a;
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
      j.lRaise = FR - 0.1 * a;
      j.lean = 0.1 * a;
      j.headPitch = 0.38 * a;
      j.irisY = -0.03 * a;
      break;
    }
    case "vibe": {
      const beat = Math.max(0, Math.sin((t * TAU) / 0.6));
      j.headPitch = 0.16 * beat - 0.05;
      j.headRoll = Math.sin((t * TAU) / 1.2) * 0.08;
      j.lean = Math.sin((t * TAU) / 1.2) * 0.04;
      j.lRaise = FR + 0.3 * beat;
      j.rRaise = FR + 0.25 * Math.max(0, Math.sin((t * TAU) / 1.2));
      j.lid = 0.5;
      j.brow = 0.25;
      j.thrust = 0.85;
      break;
    }
    case "preen": {
      // Beak into the chest feathers on one side, a few quick nibbles, then back.
      const a = k(2.6, 0.2, 0.8);
      j.headYaw = 0.75 * a;
      j.headPitch = (0.55 + Math.max(0, Math.sin(at * 17)) * 0.08) * a;
      j.headRoll = 0.25 * a;
      j.rRaise = FR + 0.35 * a;
      j.rFwd = -0.2 * a;
      j.lean = 0.05 * a;
      j.lid = LID + 0.35 * a;
      break;
    }
    case "shake": {
      // The full-body feather shake: fast, damped, with the flippers flung out.
      const a = k(1.6, 0.1, 0.75);
      const w = Math.sin(at * 42);
      j.headYaw = w * 0.4 * a;
      j.headRoll = -w * 0.12 * a;
      j.lean = Math.sin(at * 42 - 1.2) * 0.07 * a;
      j.lRaise = FR + (0.5 + w * 0.2) * a;
      j.rRaise = FR + (0.5 - w * 0.2) * a;
      j.squash = 1 + 0.03 * a;
      j.lid = LID + 0.6 * a;
      break;
    }
    case "nod": {
      // The cool "sup": chin up and a beat of eye contact, then back down.
      const a = ease(envelope(at / 1.6, 0.15, 0.55));
      j.headPitch = -0.32 * a;
      j.headYaw = 0.12 * a;
      j.lid = LID + 0.15 * a;
      j.brow = 0.3;
      j.pitch = -0.05 * a;
      break;
    }
    case "walk":
    case "run": {
      const fast = action === "run";
      // Turned to the way it's going (the sprite is mirrored for walking left).
      j.yaw = fast ? 1 : 0.85;
      if (grounded) {
        // The waddle: rock from foot to foot, flippers out for balance, head kept level.
        const ph = t * TAU * (fast ? 3.2 : 1.9);
        const sw = Math.sin(ph);
        j.lean = sw * (fast ? 0.16 : 0.13);
        j.rigY = Math.abs(Math.cos(ph)) * (fast ? 0.05 : 0.025);
        j.pitch = fast ? 0.12 : 0.05;
        j.headRoll = -sw * 0.1;
        j.headPitch = fast ? -0.1 : -0.04;
        j.lRaise = FR + (fast ? 0.55 : 0.3) + sw * 0.08;
        j.rRaise = FR + (fast ? 0.55 : 0.3) - sw * 0.08;
        j.lFwd = j.rFwd = -0.2;
      } else {
        j.bankX = fast ? 0.2 : 0.1;
        j.thrust = fast ? 1 : 0.85;
        j.lRaise = j.rRaise = FR + 0.2;
      }
      break;
    }
    case "yawn": {
      const a = k(2.2, 0.3, 0.7);
      j.jaw = 0.75 * a;
      j.headPitch = -0.3 * a;
      j.lid = LID + 0.65 * a;
      j.lRaise = FR + 0.6 * a;
      j.rRaise = FR + 0.6 * a;
      break;
    }
    case "stretch": {
      const a = k(2, 0.3, 0.7);
      j.lRaise = FR + 2.4 * a;
      j.rRaise = FR + 2.4 * a;
      j.squash = 1 + 0.08 * a;
      j.headPitch = -0.3 * a;
      j.lid = LID + 0.55 * a;
      break;
    }
    case "loaf":
      j.squash = 0.86;
      j.rigY *= 0.5;
      j.lRaise = 0.12;
      j.rRaise = 0.12;
      j.lid = 0.5;
      break;
    case "startle": {
      const a = envelope(at / 0.7, 0.3, 0.6);
      j.rigY += 0.3 * a;
      j.squash = 1 + 0.06 * a;
      j.lRaise = FR + 1 * a;
      j.rRaise = FR + 1 * a;
      j.lid = -0.25;
      j.brow = -0.6;
      j.thrust = 1;
      break;
    }
    case "fly":
      j.thrust = 1;
      j.bankZ = -0.16;
      j.bankX = 0.12;
      j.lRaise = 0.8;
      j.rRaise = 0.8;
      break;
    case "celebrate":
      j.yaw = ease(Math.min(1, at / 1.2)) * TAU;
      j.lRaise = 1.4 + Math.sin(at * 26) * 0.5;
      j.rRaise = 1.4 + Math.sin(at * 26 + Math.PI) * 0.5;
      j.thrust = 1;
      j.lid = 0.5;
      j.brow = -0.2;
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
      j.brow = -0.4;
      break;
    case "dizzy":
      j.headRoll = Math.sin(t * 9) * 0.22;
      j.lean = Math.sin(t * 9 + 1) * 0.12;
      break;
    case "raise":
      j.rRaise = 2.5 + Math.sin(t * 7) * 0.15;
      j.headRoll = -0.08;
      j.headPitch = -0.08;
      j.brow = -0.2;
      j.lid = 0.15;
      break;
    case "ponder":
      j.rFwd = 2.0;
      j.rIn = 0.95;
      j.rRaise = 0.55;
      j.headPitch = -0.2;
      j.headYaw = 0.15;
      j.headRoll = 0.08;
      j.irisX = 0.03;
      j.irisY = 0.035;
      j.brow = 0.35;
      break;
    case "sniff":
      j.pitch = 0.12;
      j.headPitch = 0.32 + Math.sin(t * 12) * 0.06;
      j.headYaw = Math.sin(t * 2.2) * 0.25;
      j.irisY = -0.03;
      j.brow = 0.3;
      break;
    case "type":
      j.lFwd = 1.15 + Math.sin(t * 24) * 0.14;
      j.rFwd = 1.15 + Math.sin(t * 24 + Math.PI) * 0.14;
      j.lIn = 0.3;
      j.rIn = 0.3;
      j.lRaise = 0.6;
      j.rRaise = 0.6;
      j.headPitch = 0.34;
      j.irisY = -0.03;
      j.brow = 0.3;
      break;
    case "tool":
      j.rFwd = 0.95 + Math.sin(t * 14) * 0.3;
      j.rRaise = 0.6;
      j.headPitch = 0.2;
      j.brow = 0.3;
      break;
    case "juggle":
      j.lFwd = 0.9 + Math.sin(t * 8) * 0.35;
      j.rFwd = 0.9 + Math.sin(t * 8 + Math.PI) * 0.35;
      j.lRaise = 0.6;
      j.rRaise = 0.6;
      j.headPitch = -0.25;
      break;
    case "watch":
      j.lFwd = 1.85;
      j.lIn = 0.7;
      j.lRaise = 0.55;
      j.headPitch = 0.36;
      j.headYaw = -0.32;
      j.irisX = -0.03;
      j.irisY = -0.03;
      break;
    case "wave":
      j.rRaise = 2.3 + Math.sin(t * 14) * 0.35;
      j.headRoll = -0.1;
      j.lid = 0.2;
      break;
    case "pet":
      j.lid = 0.85;
      j.brow = -0.1;
      j.headRoll = Math.sin(t * 6) * 0.1;
      break;
    case "hello": {
      // Picked in the pet studio: crouch, hop with flippers up, land with a little squash.
      const p = at / 0.9;
      if (p >= 1) break;
      const up = p < 0.2 ? 0 : Math.sin(((p - 0.2) / 0.8) * Math.PI);
      j.rigY += 0.5 * up;
      j.squash = p < 0.2 ? 1 - 0.12 * Math.sin((p / 0.2) * Math.PI) : 1 + 0.05 * up;
      j.lRaise = FR + 1.3 * up;
      j.rRaise = FR + 1.3 * up;
      j.lid = LID + 0.3 * up;
      j.thrust = 1;
      break;
    }
  }
  if (s.asleep) {
    // The board settles to the ground; a pet already standing there just breathes.
    j.rigY = grounded ? 0 : -0.2 + Math.sin((t * TAU) / 5) * 0.015;
    j.bankZ = 0;
    j.lean = 0;
    j.squash = 0.9 + Math.sin((t * TAU) / 3.6) * 0.012;
    j.headPitch = 0.5;
    j.headRoll = 0.1;
    j.lRaise = 0.14;
    j.rRaise = 0.14;
    j.lid = 1;
    j.brow = 0;
    j.thrust = 0;
  }
  // Birds keep their heads level: the head leans against the body's bank.
  j.headRoll -= j.bankZ * 0.7;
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
  /** Every piece of the headphones (worn only when the look has them). */
  private phones: THREE.Object3D[] = [];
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
  private brows: { mesh: THREE.Object3D; side: number }[] = [];
  private skeleton!: THREE.Skeleton;
  private groundShadow!: THREE.Mesh;
  private deckShadow!: THREE.Mesh;
  private cur: Joints = { ...REST };
  /** Each joint's velocity, for the springs. */
  private vel: Joints = Object.fromEntries(Object.keys(REST).map((k) => [k, 0])) as unknown as Joints;
  /** The bird's glance while resting: where the head is held now, and when it moves next. */
  private glance = { yaw: 0, pitch: 0, roll: 0, next: 1.5 };
  private state: Penguin3DState = {};
  private action = "";
  private actionAt = 0;
  private nextBlink = 2;
  private blinkAt = -1;
  private raf = 0;
  private last = 0;
  private lastDraw = 0;
  /** Scrolled out of view (or hidden by a collapsed section): skip drawing until it is back. */
  private offscreen = false;
  private io: IntersectionObserver | null = null;
  private clock = 0;
  private disposed = false;
  /** Called each frame with the hover offset in world units (for overlays that follow it). */
  onFrame: ((rigY: number) => void) | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "low-power" });
    if (typeof IntersectionObserver === "function") {
      this.io = new IntersectionObserver(([e]) => void (this.offscreen = !e?.isIntersecting));
      this.io.observe(canvas);
    }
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
    // Close-ups on what the pet wears follow it down when it stands on the ground.
    const drop = close && this.framing !== "board" && this.grounded ? GROUND_DROP : 0;
    const centerY = close ? close.y + drop : BOX_TOP - (CANVAS_OFFSET.top + CANVAS_SCALE / 2) * BOX;
    const dist = viewH / 2 / Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const tilt = close ? close.tilt : 0.16;
    this.camera.position.set(0, centerY + Math.sin(tilt) * dist, Math.cos(tilt) * dist);
    this.camera.lookAt(0, centerY, 0);
  }

  private build() {
    const S = this.scene;
    const p = this.parts;
    const orange = physical("#F2762E", { roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.15 });
    const metal = physical("#4A4A55", { metalness: 0.9, roughness: 0.28 });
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

    // ── The penguin: one feathered body-and-head surface, skinned to a body bone and a head bone
    //    so the neck bends; flippers, feet and tail as their own pieces; eyes and beak on the head. ──
    const peng = (p.peng = new THREE.Group());
    peng.position.y = 0.06;
    spin.add(peng);
    const plumage = physical("#FFFFFF", {
      vertexColors: true,
      roughness: 0.8,
      sheen: 1,
      sheenColor: new THREE.Color("#4C5468"),
      sheenRoughness: 0.45,
      bumpMap: featherBump(),
      bumpScale: 0.5,
    });
    const blackFeathers = physical("#121318", { roughness: 0.75, sheen: 1, sheenColor: new THREE.Color("#4C5468"), sheenRoughness: 0.45 });
    const bodyBone = new THREE.Bone();
    peng.add(bodyBone);
    // The head is a bone that sits straight in the body group (not under the body bone), so the
    // wardrobe can hide everything else and still show what the head wears.
    const head = (p.head = new THREE.Bone());
    head.position.copy(NECK);
    peng.add(head);
    const skin = new THREE.SkinnedMesh(bodyGeometry(), plumage);
    peng.add(skin);
    peng.updateMatrixWorld(true);
    this.skeleton = new THREE.Skeleton([bodyBone, head]);
    skin.bind(this.skeleton);
    /** A point on the head's surface, in the head bone's frame, nudged `out` along the surface. */
    const onHead = (y: number, ang: number, out = 0) => {
      const v = surfaceAt(y, ang);
      v.x += Math.sin(ang) * out;
      v.z += Math.cos(ang) * out;
      return v.sub(NECK);
    };

    // Webbed feet, splayed and mostly under the belly with the toes showing; a stiff tail behind.
    const footMat = physical("#D79A92", { roughness: 0.55, sheen: 0.3, sheenColor: new THREE.Color("#FFD6CC") });
    for (const side of [-1, 1]) {
      const foot = mesh(footGeometry(), footMat, peng, [side * 0.18, 0, 0.24], [1.15, 1, 1.15]);
      foot.rotation.y = side * 0.32;
      p[side < 0 ? "footL" : "footR"] = foot;
    }
    mesh(tailGeometry(), blackFeathers, peng, [0, 0.12, -0.4]);

    // Flippers hang from shoulder pivots; raise = out and up, forward = towards the camera.
    const flipGeo = flipperGeometry();
    const flipMat = physical("#FFFFFF", { vertexColors: true, roughness: 0.78, sheen: 1, sheenColor: new THREE.Color("#4C5468"), sheenRoughness: 0.45 });
    for (const side of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.43, 1.02, -0.03);
      peng.add(pivot);
      mesh(flipGeo, flipMat, pivot, undefined, [side, 1, 1]);
      p[side < 0 ? "flipL" : "flipR"] = pivot;
      if (side < 0) {
        const watch = new THREE.Group();
        watch.position.set(-0.012, -0.4, -0.01);
        pivot.add(watch);
        const band = mesh(new THREE.TorusGeometry(0.06, 0.016, 8, 24), orange, watch, undefined, [0.75, 1.9, 1]);
        band.rotation.x = Math.PI / 2;
        mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.02, 24), physical("#FFF3E6", { roughness: 0.2, clearcoat: 1 }), watch, [0, 0, 0.115]).rotation.x = Math.PI / 2;
        p.watch = watch;
      }
    }

    // Eyes: small and dark, set to the sides of the head, each in a ring of white feathers, with
    // one sharp catchlight. A feather brow above each gives the face its attitude.
    const irisMat = physical("#1A0F0C", { roughness: 0.08, clearcoat: 1, clearcoatRoughness: 0.05 });
    const ringMat = physical("#F4F3EF", { roughness: 0.7 });
    const lidMat = physical("#16171C", { roughness: 0.7, sheen: 1, sheenColor: new THREE.Color("#4C5468") });
    const lashMat = physical("#5A5B63", { roughness: 0.6 });
    for (const side of [-1, 1]) {
      const eye = new THREE.Group();
      eye.position.copy(onHead(1.505, side * 0.74, 0.004));
      eye.rotation.set(-0.06, side * 0.62, 0, "YXZ");
      head.add(eye);
      mesh(new THREE.TorusGeometry(0.049, 0.011, 10, 32), ringMat, eye, [0, 0, 0.002], [1, 1, 0.6]);
      const irisG = new THREE.Group();
      eye.add(irisG);
      mesh(sphere, irisMat, irisG, [0, 0, 0], [0.042, 0.042, 0.024]);
      mesh(sphere, new THREE.MeshBasicMaterial({ color: "#FFFFFF" }), irisG, [0.013, 0.015, 0.022], [0.009, 0.009, 0.004]);
      this.eyeMarks.irises.push(irisG);
      const lid = new THREE.Group();
      lid.position.z = -0.018;
      eye.add(lid);
      // Lids in the head's black, wide enough to cut across the white ring: a half-shut eye is
      // the difference between startled and unbothered.
      mesh(new THREE.SphereGeometry(1, 24, 12, 0, TAU, 0, Math.PI / 2), lidMat, lid, [0, 0, 0], [0.066, 0.05, 0.066]);
      const lash = mesh(new THREE.TorusGeometry(1, 0.06, 6, 32, Math.PI), lashMat, lid, [0, 0, 0], [0.066, 0.066, 0.066]);
      lash.rotation.set(Math.PI / 2, 0, 0);
      this.lids.push(lid);
      const brow = mesh(sphere, blackFeathers, eye, [0, 0.058, -0.014], [0.07, 0.018, 0.03]);
      this.brows.push({ mesh: brow, side });
      // ✕ eyes and dizzy swirls, hidden until needed.
      const xg = new THREE.Group();
      xg.position.z = 0.03;
      xg.scale.setScalar(0.55);
      eye.add(xg);
      for (const r of [Math.PI / 4, -Math.PI / 4]) mesh(new THREE.BoxGeometry(0.17, 0.035, 0.02), ringMat, xg).rotation.z = r;
      this.eyeMarks.x.push(xg);
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= 60; i++) {
        const a = (i / 60) * TAU * 2.5;
        const r = 0.01 + (i / 60) * 0.08;
        pts.push(new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0));
      }
      const sw = mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 80, 0.011, 6), ringMat, eye, [0, 0, 0.03]);
      sw.scale.setScalar(0.55);
      this.eyeMarks.swirl.push(sw);
    }

    // The beak: short, slim and hooked, black with a warm stripe along the lower mandible.
    const base = onHead(1.44, 0, -0.035);
    const beakMat = physical("#1D1C20", { roughness: 0.42 });
    mesh(beakGeometry(0.27, 0.07, 0.045), beakMat, head, [base.x, base.y + 0.012, base.z]);
    const jaw = (p.jaw = new THREE.Group());
    jaw.position.set(base.x, base.y - 0.012, base.z);
    head.add(jaw);
    mesh(beakGeometry(0.22, 0.05, -0.004), physical("#B0502C", { roughness: 0.5 }), jaw, [0, -0.008, 0.005], [1, 0.7, 1]);

    // Headphones: a metal band over the head, glossy orange cups, black cushions, a status LED.
    const ear = onHead(1.47, Math.PI / 2).x;
    const band = mesh(new THREE.TorusGeometry(ear + 0.04, 0.034, 14, 64, Math.PI), metal, head, [0, 0.21, -0.03]);
    band.rotation.x = -0.12;
    this.band.push(band);
    for (const side of [-1, 1]) {
      const cup = mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.1, 40), orange, head, [side * (ear + 0.07), 0.2, -0.02]);
      cup.rotation.z = Math.PI / 2;
      const cushion = mesh(new THREE.TorusGeometry(0.09, 0.035, 12, 32), physical("#17171B", { roughness: 0.8 }), head, [side * (ear + 0.01), 0.2, -0.02]);
      cushion.rotation.y = Math.PI / 2;
      this.band.push(mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.12, 12), metal, head, [side * (ear + 0.05), 0.34, -0.035]));
      this.phones.push(cup, cushion);
    }
    this.phones.push(...this.band, mesh(new THREE.SphereGeometry(0.02, 10, 8), glow(), head, [ear + 0.12, 0.13, 0.04]));

    // Contact shadows: one on the ground (under the feet, or under a hovering board) and one on
    // the deck under the feet when riding.
    this.groundShadow = shadowMesh(1, 1);
    this.groundShadow.position.y = GROUND_DROP + 0.062;
    turn.add(this.groundShadow);
    this.deckShadow = shadowMesh(1.05, 0.72);
    this.deckShadow.position.set(0, 0.068, 0.04);
    (this.deckShadow.material as THREE.MeshBasicMaterial).opacity = 0.55;
    board.add(this.deckShadow);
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
    }
    this.applySolo();
    // Taking the board off (or putting it on) moves the pet at once, even when it's holding still.
    if (look.board === "none" !== (prev.board === "none")) {
      this.frameCamera();
      if (this.state.still) this.setState(this.state);
    }
    if (look.board === "none") return this.draw();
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

  /** No board: it stands on the ground rather than hovering. */
  private get grounded() {
    return this.look.board === "none";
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

  /** Show only the accessories (true) or the whole dressed pet (false). The board and the
   *  headphones count as accessories only when the camera is on them. */
  setSolo(on: boolean) {
    this.solo = on;
    this.applySolo();
  }

  private applySolo() {
    const { peng, head, board } = this.parts;
    const worn = new Set<THREE.Object3D>();
    for (const piece of [this.outfit.hat, this.outfit.glasses, this.outfit.neck]) if (piece) worn.add(piece);
    const onBoard = this.framing === "board";
    const onEars = this.framing === "ears";
    board.visible = this.look.board !== "none" && (!this.solo || onBoard);
    peng.visible = !this.solo || !onBoard;
    for (const c of peng.children) if (c !== head && !worn.has(c)) c.visible = !this.solo;
    for (const c of head.children) {
      if (worn.has(c)) continue;
      // A hat goes over the headphones' band; the cups stay on as earmuffs.
      if (this.phones.includes(c)) c.visible = this.look.ears === "headphones" && (!this.solo || onEars) && !(this.outfit.hat && this.band.includes(c));
      else c.visible = !this.solo;
    }
    this.groundShadow.visible = !this.solo;
    this.deckShadow.visible = !this.solo;
  }

  /** Draw one still frame now, in the rest pose (for thumbnails). */
  snapshot(): string {
    this.stop();
    this.apply(poseFor("", 0, 1, { still: true }, this.grounded), null);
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
      this.apply(poseFor(action, 0, 1, next, this.grounded), null);
      this.draw();
    } else this.start();
  }

  private start() {
    if (this.raf || this.disposed) return;
    this.last = performance.now();
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      if (document.hidden || this.offscreen || now - this.lastDraw < 1000 / FPS - 2) return;
      // rAF's timestamp can be a little before the performance.now() taken at start: never step
      // the springs backwards (they would run away).
      const dt = Math.max(0, Math.min(0.1, (now - this.last) / 1000));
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
    const target = poseFor(this.action, t, t - this.actionAt, this.state, this.grounded);
    // Resting, it looks about like a bird: the head snaps to a new angle, holds, snaps again.
    const g = this.glance;
    const resting = !this.action && !this.state.asleep;
    if (t > g.next) {
      const home = Math.random() < 0.35 || !resting;
      const calm = Math.abs(this.state.eyeShift ?? 0) > 0 ? 0.3 : 1;
      g.yaw = home ? 0 : (Math.random() - 0.5) * 0.7 * calm;
      g.pitch = home ? 0 : (Math.random() - 0.4) * 0.22 * calm;
      g.roll = home ? 0 : (Math.random() - 0.5) * 0.22 * calm;
      g.next = t + 0.7 + Math.random() * 2.6;
    }
    if (resting) {
      target.headYaw += g.yaw;
      target.headPitch += g.pitch;
      target.headRoll += g.roll;
      target.irisX += g.yaw * 0.03;
    }
    // Blinks: every few seconds (now and then twice) unless the lids are already doing something.
    if (t > this.nextBlink) {
      this.blinkAt = t;
      this.nextBlink = t + (Math.random() < 0.2 ? 0.3 : 2.5 + Math.random() * 4.5);
    }
    const blinking = t - this.blinkAt < 0.12 && !this.state.asleep;
    if (blinking) target.lid = 1;
    this.apply(target, dt, t);
    this.draw();
  }

  /** Move the joints towards `j`: by springs over `dt` seconds, or straight there (null). */
  private apply(j: Joints, dt: number | null, t = 0) {
    const c = this.cur;
    const v = this.vel;
    // Spins and flips snap back to 0 between actions rather than unwinding.
    if (j.yaw === 0 && Math.abs(c.yaw) > Math.PI) (c.yaw = 0), (v.yaw = 0);
    if (j.rigPitch === 0 && Math.abs(c.rigPitch) > Math.PI) (c.rigPitch = 0), (v.rigPitch = 0);
    const keys = Object.keys(j) as (keyof Joints)[];
    if (dt == null) for (const key of keys) (c[key] = j[key]), (v[key] = 0);
    else {
      // Semi-implicit Euler in small steps, so even the stiff lids stay stable.
      const n = Math.max(1, Math.ceil(dt / 0.008));
      const h = dt / n;
      for (const key of keys) {
        const [w, z] = SPRING[key];
        let x = c[key];
        let vx = v[key];
        for (let i = 0; i < n; i++) {
          vx += (w * w * (j[key] - x) - 2 * z * w * vx) * h;
          x += vx * h;
        }
        // A spring that has gone wrong (it shouldn't) settles on its target rather than flying off.
        const ok = Number.isFinite(x) && Number.isFinite(vx);
        c[key] = ok ? x : j[key];
        v[key] = ok ? vx : 0;
      }
    }
    const p = this.parts;
    const rigY = c.rigY + (this.grounded ? GROUND_DROP : 0);
    p.rig.position.y = rigY;
    p.rig.rotation.x = c.rigPitch;
    p.bank.rotation.set(c.bankX, 0, c.bankZ);
    p.spin.rotation.y = c.yaw;
    // Leaning onto one foot lifts the body by as much, so the planted foot stays on the ground,
    // and the other foot comes up off it.
    const tip = Math.abs(Math.sin(c.lean)) * 0.17;
    p.peng.position.y = 0.06 + tip;
    p.footL.position.y = c.lean < 0 ? -tip * 2 + Math.max(0, -c.lean) * 0.35 : 0;
    p.footR.position.y = c.lean > 0 ? -tip * 2 + Math.max(0, c.lean) * 0.35 : 0;
    p.peng.scale.set(1 + (1 - c.squash) * 0.5, c.squash, 1 + (1 - c.squash) * 0.5);
    p.peng.rotation.set(c.pitch, 0, c.lean);
    p.head.rotation.set(c.headPitch, c.headYaw, c.headRoll, "YXZ");
    // Raise first, then swing forward, then sweep in across the body.
    p.flipL.rotation.set(-c.lFwd, c.lIn, -c.lRaise, "YXZ");
    p.flipR.rotation.set(-c.rFwd, -c.rIn, c.rRaise, "YXZ");
    for (const b of this.brows) {
      b.mesh.rotation.z = b.side * c.brow * 0.45;
      b.mesh.position.y = 0.058 - c.brow * 0.012;
    }
    // Contact shadow: tight and dark when standing, wider and fainter the higher it is.
    const above = Math.max(0, this.grounded ? c.rigY + tip * 0.5 : c.rigY + 0.24);
    const fade = Math.exp(-above * (this.grounded ? 3 : 1.6));
    const [sw, sd] = this.grounded ? [1.35, 1] : [2.9, 1.35];
    this.groundShadow.scale.set(sw * (1 + above * 0.5), sd * (1 + above * 0.5), 1);
    (this.groundShadow.material as THREE.MeshBasicMaterial).opacity = (this.grounded ? 0.62 : 0.4) * fade;
    p.jaw.rotation.x = c.jaw;
    for (const lid of this.lids) lid.rotation.x = -1.25 + Math.max(-0.4, c.lid) * 2.85;
    const eyes = this.state.eyes ?? "open";
    for (const ir of this.eyeMarks.irises) {
      ir.position.set(c.irisX * 0.3, c.irisY * 0.3, 0);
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
    // No board, no thrusters: nothing glows from below.
    const lit = this.look.board === "none" ? 0 : 1;
    this.underLight.intensity = 7 * thrust * flick * lit;
    this.bounceLight.intensity = (0.5 + 1.4 * thrust) * lit;
    for (const s of this.sparks) {
      const ph = (t * 1.3 + s.phase) % 1;
      s.mesh.visible = thrust > 0.7;
      s.mesh.position.set(s.x + Math.sin(s.phase * 40) * 0.12 * ph, -0.3 - ph * 0.75, Math.cos(s.phase * 40) * 0.05);
      const sc = 1 - ph;
      s.mesh.scale.setScalar(sc);
    }
    this.onFrame?.(rigY);
  }

  private draw() {
    if (!this.disposed) this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.disposed = true;
    this.io?.disconnect();
    this.io = null;
    this.stop();
    this.scene.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
      }
    });
    this.skeleton.dispose();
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
