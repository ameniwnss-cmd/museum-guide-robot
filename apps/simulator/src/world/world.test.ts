import { collection } from "@museum/collection";
import { Floor, museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import { OUTDOOR, SETPOINT, stepClimate } from "./climate.ts";
import { seeded } from "./random.ts";
import { DOCK_ROOM, TwinRobot } from "./robots.ts";
import { CLOSING_MINUTES, CROWD_SIZE, OPENING_MINUTES, World } from "./world.ts";

const floor = new Floor(museum);
const paintings = new Map<string, number>();
for (const artwork of collection.artworks) {
  paintings.set(artwork.roomId, (paintings.get(artwork.roomId) ?? 0) + 1);
}

const makeWorld = (startClockMinutes = 14 * 60, speed = 1) =>
  new World({ floor, paintings, random: seeded(1), speed, startClockMinutes });

const run = (world: World, seconds: number, tick = 0.5) => {
  for (let t = 0; t < seconds; t += tick) world.step(tick);
};

describe("visitors", () => {
  it("arrive during opening hours and walk into the galleries", () => {
    const world = makeWorld();
    run(world, 20 * 60);
    expect(world.crowd.visitors.length).toBeGreaterThan(10);
    const inGalleries = museum.rooms
      .filter((r) => r.public)
      .reduce((sum, room) => sum + world.occupancy(room.id), 0);
    expect(inGalleries).toBe(world.crowd.visitors.length);
  });

  it("are counted consistently: entries minus exits equals who is inside", () => {
    const world = makeWorld();
    run(world, 30 * 60);
    for (const room of museum.rooms) {
      const { entries, exits } = world.doorCounts(room.id);
      expect(entries - exits).toBe(world.occupancy(room.id));
    }
  });

  it("all leave after closing time", () => {
    const world = makeWorld(CLOSING_MINUTES - 5, 1);
    run(world, 6 * 60);
    expect(world.open).toBe(false);
    run(world, 10 * 60);
    expect(world.crowd.visitors).toHaveLength(0);
  });

  it("never walk through walls", () => {
    const world = makeWorld();
    for (let t = 0; t < 15 * 60; t++) {
      world.step(1);
      for (const visitor of world.crowd.visitors) {
        expect(floor.roomAt(visitor.position)).toBeDefined();
      }
    }
  });
});

describe("opening hours", () => {
  it("skips the night once the last visitor has left", () => {
    const world = new World({
      floor,
      paintings,
      random: seeded(1),
      speed: 1,
      startClockMinutes: CLOSING_MINUTES - 5,
      skipClosedHours: true,
    });
    run(world, 30 * 60);
    expect(world.open).toBe(true);
    expect(world.clockMinutes).toBeLessThan(OPENING_MINUTES + 30);
  });

  it("stays closed overnight when skipping is off", () => {
    const world = makeWorld(CLOSING_MINUTES + 10);
    run(world, 60);
    expect(world.open).toBe(false);
  });
});

describe("faults", () => {
  it("a tour group fills a gallery past its capacity", () => {
    const world = makeWorld(8 * 60);
    world.addFault({ kind: "crowd", roomId: "gallery-241" }, 0);
    run(world, 120);
    expect(world.occupancy("gallery-241")).toBe(CROWD_SIZE);
  });

  it("an air-conditioning failure drifts the climate until it is cleared", () => {
    const world = makeWorld(8 * 60, 60);
    const fault = world.addFault({ kind: "hvac-failure", roomId: "gallery-240" }, 0);
    run(world, 30, 1);
    expect(world.reading("gallery-240").humidityPct).toBeGreaterThan(60);
    expect(world.reading("gallery-241").humidityPct).toBeCloseTo(SETPOINT.humidityPct);
    expect(fault && world.removeFault(fault.id)).toBe(true);
    run(world, 30, 1);
    expect(world.reading("gallery-240").humidityPct).toBeCloseTo(SETPOINT.humidityPct, 0);
  });

  it("sunlight raises the light level only while it lasts", () => {
    const world = makeWorld(12 * 60);
    const base = world.reading("gallery-242").lux;
    world.addFault({ kind: "sunlight", roomId: "gallery-242" }, 0);
    expect(world.reading("gallery-242").lux).toBeGreaterThan(base + 400);
  });

  it("a touch is delivered once to the room's sensors", () => {
    const world = makeWorld();
    world.addFault({ kind: "touch", roomId: "gallery-243" }, 0);
    expect(world.takeTouches("gallery-243")).toBe(1);
    expect(world.takeTouches("gallery-243")).toBe(0);
  });
});

describe("climate", () => {
  it("heads toward outdoor conditions without air conditioning", () => {
    let state = { ...SETPOINT };
    for (let m = 0; m < 600; m++)
      state = stepClimate(state, { minutes: 1, visitors: 0, hvacFailed: true });
    expect(state.temperatureC).toBeCloseTo(OUTDOOR.temperatureC, 1);
    expect(state.humidityPct).toBeCloseTo(OUTDOOR.humidityPct, 1);
  });

  it("gets warmer and more humid with more people", () => {
    const empty = stepClimate({ ...SETPOINT }, { minutes: 1, visitors: 0, hvacFailed: false });
    const busy = stepClimate({ ...SETPOINT }, { minutes: 1, visitors: 40, hvacFailed: false });
    expect(busy.temperatureC).toBeGreaterThan(empty.temperatureC);
    expect(busy.humidityPct).toBeGreaterThan(empty.humidityPct);
  });
});

describe("twin robot", () => {
  const commandId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

  it("drives to a gallery, reports arrival and completes the command", () => {
    const robot = new TwinRobot(floor);
    const accepted = robot.command(commandId(1), {
      action: "move-to",
      commandId: commandId(1),
      target: "gallery-243",
    });
    expect(accepted).toEqual([{ kind: "ack", commandId: commandId(1), status: "accepted" }]);
    const outputs = [];
    for (let t = 0; t < 120 && robot.state === "moving"; t += 0.5) outputs.push(...robot.step(0.5));
    expect(robot.state).toBe("guiding");
    expect(robot.roomId).toBe("gallery-243");
    expect(outputs).toContainEqual({
      kind: "event",
      event: { type: "arrived", target: "gallery-243" },
    });
    expect(outputs).toContainEqual({ kind: "ack", commandId: commandId(1), status: "done" });
    expect(robot.telemetry(1, 1, null).odometry.leftSteps).toBeGreaterThan(1000);
  });

  it("pauses and resumes, and fails a move that a newer one replaces", () => {
    const robot = new TwinRobot(floor);
    robot.command(commandId(1), {
      action: "move-to",
      commandId: commandId(1),
      target: "gallery-201",
    });
    expect(robot.command(commandId(2), { action: "stop", commandId: commandId(2) })).toEqual([
      { kind: "ack", commandId: commandId(2), status: "done" },
    ]);
    expect(robot.state).toBe("paused");
    robot.command(commandId(3), { action: "resume", commandId: commandId(3) });
    const replaced = robot.command(commandId(4), {
      action: "move-to",
      commandId: commandId(4),
      target: "gallery-241",
    });
    expect(replaced[0]).toEqual({
      kind: "ack",
      commandId: commandId(1),
      status: "failed",
      detail: "replaced by a newer command",
    });
  });

  it("charges after docking and warns once when the battery runs low", () => {
    const robot = new TwinRobot(floor);
    robot.batteryPct = 21;
    const events = robot.step(5 * 60).filter((o) => o.kind === "event");
    expect(events).toHaveLength(0);
    robot.command(commandId(1), {
      action: "move-to",
      commandId: commandId(1),
      target: "gallery-240",
    });
    const moving = [];
    for (let t = 0; t < 600 && robot.state === "moving"; t += 1) moving.push(...robot.step(1));
    robot.batteryPct = 19.9;
    expect(robot.step(1).filter((o) => o.kind === "event")).toHaveLength(1);
    expect(robot.step(1).filter((o) => o.kind === "event")).toHaveLength(0);
    robot.command(commandId(2), { action: "dock", commandId: commandId(2) });
    for (let t = 0; t < 600 && robot.state === "moving"; t += 1) robot.step(1);
    expect(robot.state).toBe("charging");
    expect(robot.body.target).toBe(DOCK_ROOM);
  });

  it("rejects an unknown destination", () => {
    const robot = new TwinRobot(floor);
    expect(
      robot.command(commandId(1), {
        action: "move-to",
        commandId: commandId(1),
        target: "cafeteria",
      }),
    ).toEqual([
      { kind: "ack", commandId: commandId(1), status: "rejected", detail: "unknown destination" },
    ]);
  });
});
