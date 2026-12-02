import { Floor, museum, nearestAhead, type Point } from "@museum/venue";
import { describe, expect, it } from "vitest";
import { type ClimateState, OUTDOOR, SETPOINT, stepClimate } from "./climate.ts";
import { seeded } from "./random.ts";
import {
  DOCK,
  REPORT_BLOCKED_AFTER_S,
  SLOW_FACTOR,
  type Surroundings,
  TwinRobot,
} from "./robots.ts";
import {
  CLOSING_MINUTES,
  CROWD_SIZE,
  OPENING_MINUTES,
  PATIENCE_S,
  REFUSED_PATIENCE_S,
  World,
  type WorldRobot,
} from "./world.ts";

const floor = new Floor(museum);
const makeWorld = (startClockMinutes = 14 * 60, speed = 1) =>
  new World({ floor, random: seeded(1), speed, startClockMinutes, touchable: ["grande-jatte"] });

const run = (world: World, seconds: number, tick = 0.5) => {
  for (let t = 0; t < seconds; t += tick) world.step(tick);
};

const robotAt = (id: string, at: Point): WorldRobot => ({
  id,
  runtime: "twin",
  position: () => at,
  state: () => "idle",
  target: () => null,
});

describe("visitors", () => {
  it("arrive during opening hours and walk into the galleries", () => {
    const world = makeWorld();
    run(world, 20 * 60);
    expect(world.crowd.visitors.length).toBeGreaterThan(5);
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
    world.addFault({ kind: "crowd", roomId: "gallery" }, 0);
    run(world, 120);
    expect(world.occupancy("gallery")).toBe(CROWD_SIZE);
  });

  it("an air-conditioning failure drifts the climate until it is cleared", () => {
    const world = makeWorld(8 * 60, 60);
    const fault = world.addFault({ kind: "hvac-failure", roomId: "gallery" }, 0);
    run(world, 30, 1);
    expect(world.reading("gallery").humidityPct).toBeGreaterThan(60);
    expect(fault && world.removeFault(fault.id)).toBe(true);
    run(world, 30, 1);
    expect(world.reading("gallery").humidityPct).toBeCloseTo(SETPOINT.humidityPct, 0);
  });

  it("sunlight raises the light level only while it lasts", () => {
    const world = makeWorld(12 * 60);
    const base = world.reading("gallery").lux;
    world.addFault({ kind: "sunlight", roomId: "gallery" }, 0);
    expect(world.reading("gallery").lux).toBeGreaterThan(base + 400);
  });

  it("a visitor walks up and touches a watched painting, once", () => {
    const world = makeWorld();
    world.addFault({ kind: "touch", roomId: "gallery" }, 0);
    expect(world.takeTouches("grande-jatte")).toBe(0);
    run(world, 120);
    expect(world.snapshot(0).visitors.filter((v) => v.touching)).toHaveLength(1);
    expect(world.takeTouches("grande-jatte")).toBe(1);
    expect(world.takeTouches("grande-jatte")).toBe(0);
  });

  it("the visitor steps back once a robot has stood with them for a moment", () => {
    const world = makeWorld();
    world.addFault({ kind: "touch", roomId: "gallery" }, 0);
    run(world, 120);
    const toucher = world.crowd.visitors.find((v) => v.touching);
    if (!toucher) throw new Error("nobody is touching");
    const near = { ...toucher.position };
    world.addRobot(robotAt("guide-1", near));
    run(world, 1);
    expect(toucher.touching).not.toBeNull();
    run(world, 3);
    expect(toucher.touching).toBeNull();
  });

  it("the climate unit brings the climate back despite a failed air conditioning", () => {
    const world = makeWorld(8 * 60, 60);
    world.addFault({ kind: "hvac-failure", roomId: "gallery" }, 0);
    run(world, 30, 1);
    expect(world.reading("gallery").humidityPct).toBeGreaterThan(60);
    world.setAssist("gallery", "climate", true);
    run(world, 30, 1);
    expect(world.reading("gallery").humidityPct).toBeCloseTo(SETPOINT.humidityPct, 0);
  });

  it("closed blinds keep the sun off the paintings, and reopen when the sun is gone", () => {
    const world = makeWorld(12 * 60);
    const fault = world.addFault({ kind: "sunlight", roomId: "gallery" }, 0);
    world.setAssist("gallery", "blinds", true);
    expect(world.reading("gallery").lux).toBeLessThan(200);
    if (fault) world.removeFault(fault.id);
    expect(world.snapshot(0).rooms[0]?.assist.blinds).toBe(false);
  });
});

describe("the usher at the door", () => {
  const post = { x: 5.5, y: 22.5 };
  const guarded = () =>
    new World({
      floor,
      random: seeded(1),
      speed: 1,
      startClockMinutes: 8 * 60,
      usher: { robotId: "guide-1", post },
      touchable: ["grande-jatte"],
    });

  it("keeps a tour group to the room's capacity while it guards the door", () => {
    const world = guarded();
    world.addRobot(robotAt("guide-1", post));
    for (let i = 0; i < 2; i++) world.addFault({ kind: "crowd", roomId: "gallery" }, 0);
    run(world, 2);
    expect(world.occupancy("gallery")).toBe(0);
    run(world, 24.5);
    const capacity = museum.rooms[0]?.capacity ?? 0;
    expect(world.occupancy("gallery")).toBe(capacity);
    expect(world.queueLength("gallery")).toBe(2 * CROWD_SIZE - capacity);
  });

  it("makes a tour group wait while the usher is busy elsewhere", () => {
    const world = guarded();
    world.addRobot(robotAt("guide-1", { x: 8, y: 5 }));
    world.addFault({ kind: "crowd", roomId: "gallery" }, 0);
    world.addFault({ kind: "crowd", roomId: "gallery" }, 0);
    run(world, 10);
    expect(world.queueLength("gallery")).toBe(2 * CROWD_SIZE);
    expect(world.occupancy("gallery")).toBe(0);
  });

  it("lets everyone in when the usher is offline", () => {
    const world = guarded();
    world.addRobot({ ...robotAt("guide-1", post), state: () => "offline" });
    world.addFault({ kind: "crowd", roomId: "gallery" }, 0);
    expect(world.occupancy("gallery")).toBe(CROWD_SIZE);
  });

  it("sends refused group members away after a short while", () => {
    const world = guarded();
    world.addRobot(robotAt("guide-1", post));
    for (let i = 0; i < 2; i++) world.addFault({ kind: "crowd", roomId: "gallery" }, 0);
    run(world, 28 + REFUSED_PATIENCE_S);
    expect(world.queueLength("gallery")).toBe(0);
  });

  it("can be tried again after the robot has fixed it", () => {
    const world = guarded();
    world.addFault({ kind: "sunlight", roomId: "gallery" }, 0);
    world.setAssist("gallery", "blinds", true);
    world.addFault({ kind: "sunlight", roomId: "gallery" }, 0);
    expect(world.building("gallery").assist.blinds).toBe(false);
  });

  it("gets through a standing crowd, because people step out of its way", () => {
    const world = guarded();
    const robot = new TwinRobot(floor);
    robot.body.position = post;
    world.addRobot({
      id: "guide-1",
      runtime: "twin",
      position: () => robot.body.position,
      next: () => robot.body.path[0] ?? null,
      state: () => robot.state,
      target: () => robot.body.target,
    });
    for (let y = 20; y >= 3; y -= 1) {
      const visitor = world.crowd.spawnTourist();
      visitor.position = { x: 5.5 + (y % 3), y: y + 0.5 };
      visitor.path = [];
      visitor.dwellLeftS = 3600;
    }
    robot.command("x", { action: "set-speed", commandId: "x", metresPerSecond: 2 });
    robot.command("x", { action: "move-to", commandId: "x", target: "grande-jatte" });
    let seconds = 0;
    for (; seconds < 60 && robot.state === "moving"; seconds += 0.1) {
      world.step(0.1);
      const next = robot.body.path[0];
      const people = world.crowd.visitors.map((v) => v.position);
      const ahead = next ? nearestAhead(robot.body.position, next, people, 2) : null;
      robot.step(0.1, { ahead, occupied: () => false });
    }
    expect(robot.place).toBe("grande-jatte");
    expect(seconds).toBeLessThan(35);
  });

  it("lets the next person in when someone leaves, and the queue gives up eventually", () => {
    const world = guarded();
    world.addRobot(robotAt("guide-1", post));
    for (let i = 0; i < 2; i++) world.addFault({ kind: "crowd", roomId: "gallery" }, 0);
    run(world, 10);
    const waiting = world.queueLength("gallery");
    run(world, PATIENCE_S + 60, 2);
    expect(world.queueLength("gallery")).toBeLessThan(waiting);
  });
});

describe("climate", () => {
  it("heads toward outdoor conditions without air conditioning", () => {
    let state: ClimateState = { ...SETPOINT };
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

  it("drives to a painting, reports arrival and completes the command", () => {
    const robot = new TwinRobot(floor);
    const accepted = robot.command(commandId(1), {
      action: "move-to",
      commandId: commandId(1),
      target: "paris-street",
    });
    expect(accepted).toEqual([{ kind: "ack", commandId: commandId(1), status: "accepted" }]);
    const outputs = [];
    for (let t = 0; t < 120 && robot.state === "moving"; t += 0.5) outputs.push(...robot.step(0.5));
    expect(robot.state).toBe("guiding");
    expect(robot.place).toBe("paris-street");
    expect(outputs).toContainEqual({
      kind: "event",
      event: { type: "arrived", target: "paris-street" },
    });
    expect(outputs).toContainEqual({ kind: "ack", commandId: commandId(1), status: "done" });
    expect(robot.telemetry(1, 1, null).odometry.leftSteps).toBeGreaterThan(1000);
  });

  const drive = (robot: TwinRobot, target: string) =>
    robot.command(commandId(1), { action: "move-to", commandId: commandId(1), target });
  const clear: Surroundings = { ahead: null, occupied: () => false };

  it("walks faster or slower when told to", () => {
    const slow = new TwinRobot(floor);
    const fast = new TwinRobot(floor);
    expect(
      slow.command(commandId(2), {
        action: "set-speed",
        commandId: commandId(2),
        metresPerSecond: 0.5,
      }),
    ).toEqual([{ kind: "ack", commandId: commandId(2), status: "done" }]);
    fast.command(commandId(2), {
      action: "set-speed",
      commandId: commandId(2),
      metresPerSecond: 1.5,
    });
    drive(slow, "paris-street");
    drive(fast, "paris-street");
    slow.step(4, clear);
    fast.step(4, clear);
    expect(fast.body.travelled).toBeCloseTo(slow.body.travelled * 3);
    expect(fast.telemetry(1, 1, null).speedMps).toBe(1.5);
  });

  it("slows down for someone ahead and stops when they are close", () => {
    const robot = new TwinRobot(floor);
    drive(robot, "paris-street");
    robot.step(1, { ahead: 1.2, occupied: () => false });
    expect(robot.body.travelled).toBeCloseTo(SLOW_FACTOR);
    robot.step(1, { ahead: 0.4, occupied: () => false });
    expect(robot.body.travelled).toBeCloseTo(SLOW_FACTOR);
    expect(robot.state).toBe("moving");
  });

  it("steers around a visitor who stays in its way, and reports a long block once", () => {
    const robot = new TwinRobot(floor);
    drive(robot, "paris-street");
    const firstStep = robot.body.path[0];
    if (!firstStep) throw new Error("no path");
    const blocked = (tile: { x: number; y: number }) =>
      tile.x === Math.floor(firstStep.x) && tile.y === Math.floor(firstStep.y);
    const outputs = [];
    for (let t = 0; t < REPORT_BLOCKED_AFTER_S + 1; t += 0.5) {
      outputs.push(...robot.step(0.5, { ahead: 0.3, occupied: blocked }));
    }
    expect(robot.body.path.some((p) => blocked({ x: Math.floor(p.x), y: Math.floor(p.y) }))).toBe(
      false,
    );
    expect(
      outputs.filter((o) => o.kind === "event" && o.event.type === "obstacle-stop"),
    ).toHaveLength(1);
  });

  it("pauses and resumes, and fails a move that a newer one replaces", () => {
    const robot = new TwinRobot(floor);
    robot.command(commandId(1), {
      action: "move-to",
      commandId: commandId(1),
      target: "water-lilies",
    });
    expect(robot.command(commandId(2), { action: "stop", commandId: commandId(2) })).toEqual([
      { kind: "ack", commandId: commandId(2), status: "done" },
    ]);
    expect(robot.state).toBe("paused");
    robot.command(commandId(3), { action: "resume", commandId: commandId(3) });
    const replaced = robot.command(commandId(4), {
      action: "move-to",
      commandId: commandId(4),
      target: "the-bedroom",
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
      target: "grande-jatte",
    });
    const moving = [];
    for (let t = 0; t < 600 && robot.state === "moving"; t += 1) moving.push(...robot.step(1));
    robot.batteryPct = 19.9;
    expect(robot.step(1).filter((o) => o.kind === "event")).toHaveLength(1);
    expect(robot.step(1).filter((o) => o.kind === "event")).toHaveLength(0);
    robot.command(commandId(2), { action: "dock", commandId: commandId(2) });
    for (let t = 0; t < 600 && robot.state === "moving"; t += 1) robot.step(1);
    expect(robot.state).toBe("charging");
    expect(robot.body.target).toBe(DOCK);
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

describe("partial climate faults", () => {
  const settle = (inputs: Omit<Parameters<typeof stepClimate>[1], "minutes" | "visitors">) => {
    let state: ClimateState = { ...SETPOINT };
    for (let m = 0; m < 2000; m++)
      state = stepClimate(state, { minutes: 1, visitors: 0, ...inputs });
    return state;
  };

  it("matches the original model at full and zero efficiency", () => {
    expect(settle({ hvacFailed: false, cooling: 1, drying: 1 }).temperatureC).toBeCloseTo(21, 5);
    const failed = settle({ hvacFailed: false, cooling: 0, drying: 0 });
    expect(failed.temperatureC).toBeCloseTo(OUTDOOR.temperatureC, 3);
    expect(failed.humidityPct).toBeCloseTo(OUTDOOR.humidityPct, 3);
  });

  it("settles between setpoint and outdoor when the plant is degraded", () => {
    const degraded = settle({ hvacFailed: false, cooling: 0.5 });
    expect(degraded.temperatureC).toBeCloseTo(
      (SETPOINT.temperatureC + OUTDOOR.temperatureC) / 2,
      3,
    );
    expect(degraded.humidityPct).toBeCloseTo(SETPOINT.humidityPct, 3);
  });

  it("drifts toward the day's weather, including a cold dry winter", () => {
    const winter = settle({ hvacFailed: true, outdoor: { temperatureC: 4, humidityPct: 25 } });
    expect(winter.temperatureC).toBeCloseTo(4, 3);
    expect(winter.humidityPct).toBeCloseTo(25, 3);
  });
});

describe("resetting the visitors", () => {
  it("empties the gallery and its counters", () => {
    const world = makeWorld(8 * 60);
    world.addFault({ kind: "crowd", roomId: "gallery" }, 0);
    run(world, 5);
    world.resetVisitors();
    expect(world.occupancy("gallery")).toBe(0);
    expect(world.doorCounts("gallery")).toEqual({ entries: 0, exits: 0 });
  });
});

describe("robots take up room", () => {
  it("never lets a visitor stand inside a robot, even a parked one", () => {
    const world = makeWorld();
    const at = floor.place("water-lilies");
    world.addRobot(robotAt("guide-2", at));
    for (let t = 0; t < 20 * 60; t += 0.5) {
      world.step(0.5);
      for (const visitor of world.crowd.visitors) {
        expect(Math.hypot(visitor.position.x - at.x, visitor.position.y - at.y)).toBeGreaterThan(
          0.55,
        );
      }
    }
  });
});
