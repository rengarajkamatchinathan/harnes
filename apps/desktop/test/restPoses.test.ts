import { describe, expect, it } from "vitest";
import { JOINT_NAMES } from "../src/ui/code/penguin3d";
import { REST_POSE_IDS, REST_POSES, restPoseFor } from "../src/ui/code/restPoses";

describe("resting poses", () => {
  it("offers 17 poses, arms crossed among them, each setting only real joints", () => {
    expect(REST_POSE_IDS).toHaveLength(17);
    expect(REST_POSE_IDS).toContain("crossed");
    for (const id of REST_POSE_IDS)
      for (const [joint, v] of Object.entries(REST_POSES[id])) {
        expect(JOINT_NAMES, `${id}.${joint}`).toContain(joint);
        expect(Number.isFinite(v)).toBe(true);
      }
  });

  it("gives a conversation the same pose every time", () => {
    expect(restPoseFor("conv-42")).toBe(restPoseFor("conv-42"));
    expect(REST_POSE_IDS).toContain(restPoseFor(""));
  });

  it("varies the pose across conversations, reaching every one", () => {
    const seen = new Set(Array.from({ length: 600 }, (_, i) => restPoseFor(`session-${i}-${(i * 7919).toString(36)}`)));
    expect(seen.size).toBe(REST_POSE_IDS.length);
  });
});
