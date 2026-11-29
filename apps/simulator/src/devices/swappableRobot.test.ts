import { readFileSync } from "node:fs";
import { Floor, museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import { seeded } from "../world/random.ts";
import { World } from "../world/world.ts";
import { SwappableRobot, type TwinSeat } from "./swappableRobot.ts";
import { RobotTwin } from "./twins.ts";

const floor = new Floor(museum);

function setup() {
  const world = new World({ floor, random: seeded(1), speed: 1, startClockMinutes: 600 });
  const log: string[] = [];
  const openTwin = async (): Promise<TwinSeat> => {
    log.push("open");
    const twin = new RobotTwin({ publish: () => {}, ack: () => {} }, world);
    return {
      twin,
      release: async () => void log.push("release"),
      close: async () => void log.push("close"),
    };
  };
  const robot = new SwappableRobot({ id: "guide-2", floor, speedup: 1, openTwin });
  return { robot, log };
}

describe("SwappableRobot", () => {
  it("runs the twin until the board joins, then hands over where it stood", async () => {
    const { robot, log } = setup();
    await robot.start();
    expect(robot.runtime).toBe("twin");
    await robot.observeStatus(true, "twin-1.0.0");
    expect(robot.runtime).toBe("twin");
    const here = robot.position();
    await robot.observeStatus(true, "robot-ami-1.0.0");
    expect(robot.runtime).toBe("wokwi");
    expect(robot.state()).toBe("idle");
    expect(robot.position()).toEqual(here);
    expect(log).toEqual(["open", "release"]);
  });

  it("brings the twin back when the board leaves", async () => {
    const { robot, log } = setup();
    await robot.start();
    await robot.observeStatus(true, "robot-ami-1.0.0");
    await robot.observeStatus(false);
    expect(robot.runtime).toBe("twin");
    expect(log).toEqual(["open", "release", "open"]);
  });

  it("does not start a twin when the board is already running", async () => {
    const { robot, log } = setup();
    await robot.observeStatus(true, "robot-ami-1.0.0");
    await robot.start();
    expect(robot.runtime).toBe("wokwi");
    expect(log).toEqual([]);
  });
});

describe("Ami's circuit", () => {
  it("is wired exactly like Milo's", () => {
    const read = (folder: string) =>
      readFileSync(
        new URL(`../../../../firmware/boards/${folder}/diagram.json`, import.meta.url),
        "utf8",
      );
    expect(read("ami-body")).toBe(read("robot-body"));
  });
});
