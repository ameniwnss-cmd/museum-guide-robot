import { museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import {
  followPose,
  keepClear,
  offset,
  paintingSize,
  ROOM,
  realLongestMetres,
  restingPose,
  showcasePose,
  stageSpot,
  toWorld,
  type Vec3,
  wallFrame,
} from "./layout.ts";

const inside = ([x, , z]: Vec3) => Math.abs(x) < ROOM.width / 2 && Math.abs(z) < ROOM.depth / 2;

describe("room layout", () => {
  it("centres the venue grid on the origin", () => {
    expect(toWorld({ x: 0, y: 0 })).toEqual([-8, 0, -12]);
    expect(toWorld({ x: 8, y: 12 })).toEqual([0, 0, 0]);
  });

  it("hangs every work on its wall, facing into the room", () => {
    for (const exhibit of museum.exhibits) {
      const frame = wallFrame(exhibit.wall, exhibit.at);
      expect(inside(frame.position)).toBe(true);
      expect(inside(offset(frame, 0, 1, 0))).toBe(true);
      expect(inside(offset(frame, 0, -1, 0))).toBe(false);
    }
  });

  it("puts the viewer's right-hand side to the east when facing the north wall", () => {
    expect(wallFrame("n", { x: 7, y: 0 }).right[0]).toBe(1);
  });

  it("keeps the camera and the robot's presenting spot inside the room", () => {
    for (const exhibit of museum.exhibits) {
      expect(inside(stageSpot(exhibit, 3.4))).toBe(true);
      expect(inside(showcasePose(exhibit, 1.8, { width: 3.4, height: 2.3 }).eye)).toBe(true);
      expect(inside(showcasePose(exhibit, 0.6, { width: 2, height: 2.5 }).eye)).toBe(true);
    }
    for (const heading of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
      expect(inside(followPose([7.5, 0, -11.5], heading).eye)).toBe(true);
    }
    expect(inside(restingPose([5.5, 0, -9.5]).eye)).toBe(true);
    expect(inside(restingPose([0, 0, 0]).eye)).toBe(true);
  });
});

describe("showcase camera", () => {
  it("steps back further for a bigger painting so the robot stays in frame", () => {
    const [exhibit] = museum.exhibits;
    if (!exhibit) throw new Error("no exhibits");
    const wall = wallFrame(exhibit.wall, exhibit.at).position;
    const gap = (pose: { eye: Vec3 }) => Math.abs(pose.eye[2] - wall[2]);
    const small = showcasePose(exhibit, 1.8, { width: 2, height: 1.6 });
    const large = showcasePose(exhibit, 1.8, { width: 3.4, height: 2.3 });
    expect(gap(large)).toBeGreaterThan(gap(small));
  });
});

describe("painting size", () => {
  it("reads the real size of a work and ignores the frame", () => {
    expect(realLongestMetres("60.3 × 80.4 cm (23 × 31 in.); Framed: 85.8 × 105.5 cm")).toBe(0.804);
    expect(realLongestMetres(null)).toBeNull();
  });

  it("keeps the image's proportions and hangs bigger works larger", () => {
    const small = paintingSize(1.25, 0.9);
    const large = paintingSize(1.5, 3.08);
    expect(small.width / small.height).toBeCloseTo(1.25);
    expect(large.width).toBeGreaterThan(small.width);
    expect(paintingSize(0.8, 1).height).toBeGreaterThan(paintingSize(0.8, 1).width);
  });
});

describe("keepClear", () => {
  it("leaves a distant camera alone and moves a close one out to the clearance", () => {
    expect(keepClear(5, 0, 0, 0, 2)).toEqual([5, 0]);
    const [x, z] = keepClear(0.1, 0, 0, 0, 2);
    expect(Math.hypot(x, z)).toBeCloseTo(2);
  });
});
