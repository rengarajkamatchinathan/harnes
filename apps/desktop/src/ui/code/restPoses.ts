// The pet's resting poses: how it stands when it isn't doing anything (Code conversations). Each
// conversation gets one, picked from its id, so it keeps the same attitude for the whole
// conversation and when you come back to it. Pure data: penguin3d.ts lays each over its plain
// rest pose (only the joints named change), and fidgets and reactions start from the plain one.

/** Joint offsets by name (see penguin3d.ts Joints): flipper raise/forward/in, head, lids, brows, irises. */
export type PoseJoints = Readonly<Record<string, number>>;

/** Flippers held behind the back, chest out: the penguin's version of hands in pockets. */
const BEHIND = { lRaise: 0.3, lFwd: -0.95, lIn: -0.45, rRaise: 0.28, rFwd: -0.9, rIn: -0.45, pitch: -0.07 };

// Flippers rest at a raise of about 0.42 (penguin3d.ts): much less and they sink into the body.
// brow: + lowered at the inner end, which is most of the "cool" in a cool look.
export const REST_POSES = {
  crossed: { ...BEHIND, yaw: -0.2, headPitch: -0.12, headRoll: 0.08, headYaw: 0.24, lid: 0.45, brow: 0.35, irisX: -0.035 },
  unimpressed: { ...BEHIND, yaw: 0.15, headRoll: -0.12, headPitch: -0.08, lid: 0.58, brow: 0.5, irisX: 0.03, lean: -0.04 },
  hips: { lRaise: 0.8, lFwd: -0.5, rRaise: 0.8, rFwd: -0.5, pitch: -0.06, headPitch: -0.1, lid: 0.3, brow: 0.25 },
  sassy: { lRaise: 0.85, lFwd: -0.55, headRoll: -0.2, headYaw: 0.22, yaw: 0.2, lean: -0.06, lid: 0.42, brow: 0.3, irisX: 0.03 },
  curious: { headRoll: 0.32, headYaw: -0.14, lid: 0.05, brow: -0.25, irisY: 0.02 },
  proud: { pitch: -0.1, headPitch: -0.25, lFwd: -0.6, rFwd: -0.6, lRaise: 0.5, rRaise: 0.48, lid: 0.38, brow: 0.2 },
  shy: { headPitch: 0.3, headRoll: -0.12, lRaise: 0.75, lIn: 1.3, lFwd: 0.25, rRaise: 0.75, rIn: 1.3, rFwd: 0.25, lid: 0.35, brow: -0.15, irisY: 0.025, yaw: 0.15 },
  wave: { rRaise: 2.35, rFwd: 0.25, headRoll: -0.1, lid: 0.18, brow: 0 },
  heart: { rRaise: 1.6, rIn: 2.2, rFwd: -0.1, headRoll: 0.12, headPitch: -0.12, irisY: 0.02, lid: 0.28, brow: 0, yaw: -0.15 },
  sleepy: { lid: 0.68, brow: 0.05, headPitch: 0.16, headRoll: 0.08, lRaise: 0.34, rRaise: 0.33, squash: 0.97 },
  excited: { lRaise: 2.1, rRaise: 2.1, lIn: 0.6, rIn: 0.6, lid: -0.2, brow: -0.35, squash: 1.04, jaw: 0.25 },
  sideEye: { headYaw: -0.4, irisX: 0.045, lid: 0.52, brow: 0.5, yaw: 0.22, lRaise: 0.38, rRaise: 0.36, lFwd: -0.25 },
  chill: { lean: -0.07, pitch: -0.1, headRoll: 0.16, headPitch: 0.04, lid: 0.5, brow: 0.35, lRaise: 0.36, rRaise: 0.6, rFwd: -0.35, yaw: -0.14, irisX: 0.02 },
  shrug: { lRaise: 1.05, rRaise: 1.05, lFwd: -0.25, rFwd: -0.25, headRoll: 0.18, headPitch: -0.05, lid: 0.35, brow: -0.1, irisY: -0.02 },
  ready: { lRaise: 1.2, lIn: 1.3, lFwd: 0.5, rRaise: 1.2, rIn: 1.3, rFwd: 0.5, headPitch: 0.12, lid: 0.25, brow: 0.45, irisY: -0.01 },
  /** Weight forward on one foot, head up and a little cocked, flippers loose. */
  slouch: { pitch: 0.08, lean: 0.05, headPitch: -0.14, headRoll: 0.1, headYaw: 0.1, lRaise: 0.4, rRaise: 0.44, lFwd: 0.1, rFwd: 0.05, lid: 0.5, brow: 0.4, yaw: 0.18 },
  /** Rocked back onto its tail, flippers back, looking down its beak at you. */
  leanBack: { pitch: -0.15, headPitch: 0.06, lFwd: -0.75, rFwd: -0.7, lRaise: 0.55, rRaise: 0.5, lid: 0.45, brow: 0.38, yaw: 0.22, headYaw: -0.1 },
} as const satisfies Record<string, PoseJoints>;

export type RestPose = keyof typeof REST_POSES;
export const REST_POSE_IDS = Object.keys(REST_POSES) as RestPose[];

/** The resting pose for a conversation: random across conversations, the same every time for one. */
export function restPoseFor(conversationId: string): RestPose {
  // FNV-1a: a cheap, well-spread hash of the id.
  let h = 0x811c9dc5;
  for (let i = 0; i < conversationId.length; i++) h = Math.imul(h ^ conversationId.charCodeAt(i), 0x01000193);
  return REST_POSE_IDS[(h >>> 0) % REST_POSE_IDS.length];
}
