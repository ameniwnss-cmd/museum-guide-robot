import type {
  Alert,
  CommandRecord,
  CommandRequest,
  DeviceView,
  LiveMessage,
} from "@museum/api-contract";
import { museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import type { Clock } from "../tour/director.ts";
import { everyLine, LINES, workName } from "./lines.ts";
import {
  RELEASE_MS,
  RETRY_MS,
  RUSH_SPEED_MPS,
  STEP_BACK_PAUSE_MS,
  TRIP_LIMIT_MS,
  Usher,
  WORK_PAUSE_MS,
} from "./usher.ts";

class FakeClock implements Clock {
  ms = 0;
  private timers: { at: number; run: () => void; live: boolean }[] = [];

  now() {
    return this.ms;
  }

  after(ms: number, run: () => void) {
    const timer = { at: this.ms + ms, run, live: true };
    this.timers.push(timer);
    return () => {
      timer.live = false;
    };
  }

  advance(ms: number) {
    this.ms += ms;
    for (const timer of this.timers.filter((t) => t.live && t.at <= this.ms)) {
      timer.live = false;
      timer.run();
    }
  }
}

const robotView = (place: string | null, connectivity: DeviceView["connectivity"] = "online") =>
  ({
    kind: "robot",
    id: "guide-1",
    runtime: "twin",
    connectivity,
    firmware: null,
    lastSeenMs: 0,
    received: 1,
    place,
    telemetry: null,
  }) as DeviceView;

interface RoomState {
  visitors?: number;
  group?: number;
  waiting?: number;
  climate?: boolean;
  blinds?: boolean;
  id?: string;
  runtime?: "twin" | "wokwi";
  approaching?: boolean;
}

const roomNode = (state: RoomState = {}): DeviceView => ({
  kind: "room",
  id: state.id ?? "rn-1",
  runtime: state.runtime ?? "twin",
  connectivity: "online",
  firmware: null,
  lastSeenMs: 0,
  received: 1,
  roomId: "gallery",
  telemetry: {
    seq: 1,
    ts: 0,
    visitors: state.visitors ?? 3,
    entries: 0,
    exits: 0,
    motion: true,
    doorOpen: null,
    waiting: state.waiting ?? state.group ?? 0,
    ...(state.approaching === undefined ? {} : { approaching: state.approaching }),
    group: state.group ?? 0,
    assist: { climate: state.climate ?? false, blinds: state.blinds ?? false },
  },
});

let alertId = 0;
const alert = (kind: Alert["kind"], deviceId: string): Alert => ({
  id: ++alertId,
  kind,
  severity: "warning",
  deviceId,
  roomId: "gallery",
  message: "m",
  raisedMs: 0,
  resolvedMs: null,
  acknowledgedMs: null,
});

const capacity = museum.rooms[0]?.capacity ?? 0;
const JATTE = workName(museum, "grande-jatte");

function setup(open: Alert[] = []) {
  const clock = new FakeClock();
  const sent: { deviceId: string; request: CommandRequest }[] = [];
  const voices: string[] = [];
  let robot = robotView("robot-bay");
  let node = roomNode();
  const usher = new Usher({
    venue: museum,
    clock,
    robotId: "guide-1",
    postId: "door-post",
    devices: () => [robot, node],
    openAlerts: () => open,
    issueCommand: async (deviceId, request) => {
      sent.push({ deviceId, request });
      return {} as CommandRecord;
    },
    emit: (message: LiveMessage) => {
      if (message.type === "voice") voices.push(message.text);
    },
  });
  const report = () => usher.observe({ type: "device", device: robot });
  const arrive = (target: string) => {
    robot = robotView(target);
    usher.observe({
      type: "robot-event",
      robotId: "guide-1",
      event: { type: "arrived", target, ts: 0 },
    });
  };
  const room = (state: RoomState) => {
    node = roomNode(state);
    usher.observe({ type: "device", device: node });
  };
  const raise = (kind: Alert["kind"], deviceId: string) => {
    const raised = alert(kind, deviceId);
    usher.observe({ type: "alert", alert: raised });
    return raised;
  };
  const resolve = (raised: Alert) =>
    usher.observe({ type: "alert", alert: { ...raised, resolvedMs: 1 } });
  const moves = () =>
    sent.flatMap((s) => (s.request.action === "move-to" ? [String(s.request.target)] : []));
  const screen = () =>
    sent.flatMap((s) => (s.request.action === "show-message" ? [s.request.text] : [])).at(-1);
  const start = () => {
    report();
    arrive("door-post");
  };
  return { clock, usher, sent, voices, report, arrive, room, raise, resolve, moves, screen, start };
}

describe("Usher", () => {
  it("takes its post at the door as soon as it comes online", () => {
    const t = setup();
    t.report();
    expect(t.moves()).toEqual(["door-post"]);
    t.arrive("door-post");
    expect(t.usher.status().phase).toBe("at-post");
  });

  it("welcomes a tour group that fits", () => {
    const t = setup();
    t.start();
    t.room({ group: 20, visitors: 5 });
    expect(t.voices).toEqual([LINES.groupWelcome]);
    expect(t.screen()).toBe(`GROUP OF 20 - SPACE FOR ${capacity - 5}`);
  });

  it("tells the part of a group that does not fit to come back, once", () => {
    const t = setup();
    t.start();
    t.room({ group: 30, visitors: 18 });
    t.room({ group: 18, visitors: capacity });
    expect(t.voices).toEqual([LINES.groupSplit]);
    t.room({ group: 0, visitors: capacity });
    expect(t.screen()).toBe("ROOM FULL - WAIT");
  });

  it("turns a whole group away from a full room", () => {
    const t = setup();
    t.start();
    t.room({ group: 30, visitors: capacity });
    expect(t.voices).toEqual([LINES.full]);
  });

  it("checks a group in when it gets back to the door, and not before", () => {
    const t = setup();
    t.start();
    t.raise("hvac-failure", "rn-1");
    t.arrive("climate-unit");
    t.room({ group: 30, visitors: 3 });
    expect(t.voices).not.toContain(LINES.groupSplit);
    t.clock.advance(WORK_PAUSE_MS);
    t.arrive("door-post");
    expect(t.voices.at(-1)).toBe(LINES.groupSplit);
  });

  it("tells people who queue at a full room to come back, without repeating itself", () => {
    const t = setup();
    t.start();
    t.room({ visitors: capacity });
    expect(t.voices).toEqual([]);
    t.room({ visitors: capacity, waiting: 1 });
    t.room({ visitors: capacity, waiting: 2 });
    expect(t.voices).toEqual([LINES.full]);
    t.room({ visitors: capacity - 1 });
    expect(t.voices.at(-1)).toBe(LINES.welcome);
  });

  it("trusts the real board over the twin counter, with room for three", () => {
    const board = roomNode({ id: "rn-2", runtime: "wokwi", visitors: 3, approaching: false });
    const twin = roomNode({ visitors: 0 });
    const clock = new FakeClock();
    const voices: string[] = [];
    let door = board;
    const usher = new Usher({
      venue: museum,
      clock,
      robotId: "guide-1",
      postId: "door-post",
      devices: () => [robotView("door-post"), twin, door],
      openAlerts: () => [],
      issueCommand: async () => ({}) as CommandRecord,
      emit: (message: LiveMessage) => {
        if (message.type === "voice") voices.push(message.text);
      },
    });
    usher.observe({ type: "device", device: robotView("robot-bay") });
    usher.observe({
      type: "robot-event",
      robotId: "guide-1",
      event: { type: "arrived", target: "door-post", ts: 0 },
    });
    usher.observe({ type: "device", device: board });
    usher.observe({ type: "device", device: twin });
    expect(voices).toEqual([]);
    door = roomNode({ id: "rn-2", runtime: "wokwi", visitors: 3, approaching: true });
    usher.observe({ type: "device", device: door });
    usher.observe({ type: "device", device: door });
    expect(voices).toEqual([LINES.full]);
    door = roomNode({ id: "rn-2", runtime: "wokwi", visitors: 2, approaching: false });
    usher.observe({ type: "device", device: door });
    door = roomNode({ id: "rn-2", runtime: "wokwi", visitors: 2, approaching: true });
    usher.observe({ type: "device", device: door });
    expect(voices).toEqual([LINES.full, LINES.welcome]);
    for (const visitors of [3, 4, 4, 3]) {
      door = roomNode({ id: "rn-2", runtime: "wokwi", visitors, approaching: false });
      usher.observe({ type: "device", device: door });
    }
    expect(voices).toEqual([LINES.full, LINES.welcome, LINES.full]);
  });

  it("switches equipment off again once a real sensor reads normal", () => {
    const clock = new FakeClock();
    const sent: { deviceId: string; request: CommandRequest }[] = [];
    const painting = { kind: "artwork", id: "art-1", runtime: "wokwi" } as DeviceView;
    const usher = new Usher({
      venue: museum,
      clock,
      robotId: "guide-1",
      postId: "door-post",
      devices: () => [robotView("door-post"), roomNode(), painting],
      openAlerts: () => [],
      issueCommand: async (deviceId, request) => {
        sent.push({ deviceId, request });
        return {} as CommandRecord;
      },
      emit: () => {},
    });
    const assists = () =>
      sent.flatMap((s) => (s.request.action === "set-assist" ? [s.request.on] : []));
    const raised = alert("light", "art-1");
    usher.observe({ type: "alert", alert: raised });
    usher.observe({
      type: "robot-event",
      robotId: "guide-1",
      event: { type: "arrived", target: "blinds-switch", ts: 0 },
    });
    clock.advance(RELEASE_MS);
    expect(assists()).toEqual([true]);
    usher.observe({ type: "alert", alert: { ...raised, resolvedMs: 1 } });
    clock.advance(RELEASE_MS);
    expect(assists()).toEqual([true, false]);
  });

  it("starts the climate unit for a failed air conditioning, even in a full room", () => {
    const t = setup();
    t.start();
    t.room({ visitors: capacity });
    t.raise("hvac-failure", "rn-1");
    expect(t.voices.at(-1)).toBe(LINES.climateGo);
    expect(t.sent).toContainEqual({
      deviceId: "guide-1",
      request: { action: "set-speed", metresPerSecond: RUSH_SPEED_MPS },
    });
    expect(t.moves().at(-1)).toBe("climate-unit");
    t.arrive("climate-unit");
    expect(t.sent.at(-1)).toEqual({
      deviceId: "rn-1",
      request: { action: "set-assist", mode: "climate", on: true },
    });
    t.room({ visitors: capacity, climate: true });
    t.clock.advance(WORK_PAUSE_MS);
    expect(t.moves().at(-1)).toBe("door-post");
    t.clock.advance(RETRY_MS);
    t.raise("humidity", "art-2");
    expect(t.moves().at(-1)).toBe("door-post");
  });

  it("says the climate unit already covers a second climate problem, once, without moving", () => {
    const t = setup();
    t.start();
    t.raise("humidity", "art-2");
    t.arrive("climate-unit");
    t.room({ climate: true });
    t.clock.advance(WORK_PAUSE_MS);
    t.arrive("door-post");
    const trips = t.moves().length;
    t.raise("temperature", "art-2");
    t.raise("temperature", "art-3");
    t.raise("humidity", "art-3");
    expect(t.voices.filter((v) => v === LINES.climateAlready)).toHaveLength(1);
    expect(t.moves()).toHaveLength(trips);
  });

  it("goes again when the same scenario is started a second time", () => {
    const t = setup();
    t.start();
    t.raise("light", "art-2");
    t.arrive("blinds-switch");
    t.room({ blinds: true });
    t.clock.advance(WORK_PAUSE_MS);
    t.arrive("door-post");
    t.room({ blinds: false });
    t.clock.advance(RETRY_MS);
    t.report();
    expect(t.moves().at(-1)).toBe("blinds-switch");
  });

  it("leaves a waiting group at once for a red warning", () => {
    const t = setup();
    t.start();
    t.room({ group: 30, visitors: capacity });
    t.raise("light", "art-2");
    expect(t.moves().at(-1)).toBe("blinds-switch");
  });

  it("makes one trip even when every wall sensor reports the sun", () => {
    const t = setup();
    t.start();
    for (const node of ["art-1", "art-2", "art-3"]) t.raise("light", node);
    expect(t.usher.status()).toMatchObject({ phase: "to-job", waiting: 0 });
  });

  it("finishes the trip when an alert is replaced by a more severe one on the way", () => {
    const t = setup();
    t.start();
    t.resolve(t.raise("light", "art-2"));
    t.raise("light", "art-2");
    t.arrive("blinds-switch");
    expect(t.voices).toEqual([LINES.lightGo, LINES.light]);
  });

  it("names the touched painting at once, rushes there and asks to step back", () => {
    const t = setup();
    t.start();
    t.raise("vibration", "art-2");
    expect(t.voices).toEqual([LINES.touchGo(JATTE)]);
    expect(t.moves().at(-1)).toBe("grande-jatte");
    t.arrive("grande-jatte");
    expect(t.voices.at(-1)).toBe(LINES.touch(JATTE));
    t.clock.advance(STEP_BACK_PAUSE_MS);
    expect(t.sent).toContainEqual({ deviceId: "art-2", request: { action: "silence-alarm" } });
    expect(t.voices.at(-1)).toBe(LINES.thanks);
    expect(t.moves().at(-1)).toBe("door-post");
  });

  it("drops a climate trip for a touched painting, then picks it up again", () => {
    const t = setup();
    t.start();
    t.raise("hvac-failure", "rn-1");
    const touch = t.raise("vibration", "art-2");
    expect(t.moves().at(-1)).toBe("grande-jatte");
    t.arrive("grande-jatte");
    t.resolve(touch);
    t.clock.advance(STEP_BACK_PAUSE_MS);
    expect(t.moves().at(-1)).toBe("climate-unit");
  });

  it("acts anyway when an arrival never comes, so one lost trip cannot block the rest", () => {
    const t = setup();
    t.start();
    t.raise("vibration", "art-2");
    t.raise("light", "art-3");
    t.clock.advance(TRIP_LIMIT_MS);
    expect(t.voices.at(-1)).toBe(LINES.touch(JATTE));
    t.clock.advance(STEP_BACK_PAUSE_MS);
    expect(t.moves().at(-1)).toBe("blinds-switch");
  });

  it("picks up alerts that were already open when the backend started", () => {
    const t = setup([alert("light", "art-2")]);
    t.report();
    expect(t.moves()).toEqual(["blinds-switch"]);
  });

  it("does not leave the door for a forecast or an alert it cannot help with", () => {
    const t = setup();
    t.start();
    t.raise("conservation-risk", "art-2");
    t.raise("device-offline", "art-3");
    expect(t.moves()).toEqual(["door-post"]);
  });

  it("does nothing while it is offline", () => {
    const t = setup();
    t.usher.observe({ type: "device", device: robotView(null, "offline") });
    expect(t.moves()).toEqual([]);
  });

  it("keeps every fixed line short enough to speak in one go", () => {
    for (const line of everyLine(museum)) expect(line.length).toBeLessThan(200);
  });
});
