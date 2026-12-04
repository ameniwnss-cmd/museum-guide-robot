import type {
  CommandRecord,
  CommandRequest,
  DeviceView,
  LiveMessage,
  SpeechLine,
  TourPlan,
  TourState,
  TraceStep,
} from "@museum/api-contract";
import { museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import type { OperationsEvent } from "../operations.ts";
import {
  type Clock,
  type GuideEvent,
  QUIET_MS,
  speechMs,
  TourDirector,
  TourError,
  unsaid,
} from "./director.ts";

const CONVERSATION = "00000000-0000-4000-8000-000000000001";
const ROBOT = "guide-2";
const PRESENTATION = "This is the work. Look at the light on the water. What do you notice?";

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
    const until = this.ms + ms;
    for (;;) {
      const next = this.timers
        .filter((t) => t.live && t.at <= until)
        .sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      next.live = false;
      this.ms = next.at;
      next.run();
    }
    this.ms = until;
  }
}

function plan(spots: string[], minutes = 1): TourPlan {
  return {
    stops: spots.map((exhibitId, i) => ({
      artworkId: 100 + i,
      title: `Work ${i + 1}`,
      artist: "Claude Monet",
      exhibitId,
      minutes,
    })),
    minutes: spots.length * (minutes + 0.25),
    current: 0,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup(
  options: {
    moveStatus?: CommandRecord["status"];
    devices?: DeviceView[];
    brief?: boolean;
    lines?: Map<number, string>;
  } = {},
) {
  const clock = new FakeClock();
  const commands: CommandRequest[] = [];
  const records: CommandRecord[] = [];
  const messages: LiveMessage[] = [];
  const steps: TraceStep[] = [];
  const prompts: GuideEvent[] = [];
  let robotPlace = "robot-bay";
  const robot = (): DeviceView => ({
    kind: "robot",
    id: ROBOT,
    runtime: "twin",
    connectivity: "online",
    firmware: "twin",
    lastSeenMs: 0,
    received: 1,
    place: robotPlace,
    telemetry: null,
  });
  let next = 0;
  const director = new TourDirector({
    venue: museum,
    clock,
    devices: () => [robot(), ...(options.devices ?? [])],
    issueCommand: async (_id, request) => {
      commands.push(request);
      const record: CommandRecord = {
        commandId: `00000000-0000-4000-8000-${String(++next).padStart(12, "0")}`,
        deviceId: ROBOT,
        action: request.action,
        payload: {},
        status: request.action === "move-to" ? (options.moveStatus ?? "sent") : "sent",
        detail: null,
        issuedMs: clock.now(),
        updatedMs: clock.now(),
      };
      records.push(record);
      return record;
    },
    prompt: (_id, event) => prompts.push(event),
    profileOf: () => ({ audience: "general", liked: [], notes: [], brief: options.brief ?? false }),
    emit: (message) => messages.push(message),
    record: (_id, recorded) => steps.push(...recorded),
    write: async () => options.lines ?? new Map(),
  });

  const arrive = (target: string) => {
    robotPlace = target;
    const event: OperationsEvent = {
      type: "robot-event",
      robotId: ROBOT,
      event: { type: "arrived", target, ts: clock.now() },
    };
    director.observe(event);
  };
  const lastMove = () => records.filter((r) => r.action === "move-to").at(-1);
  const updateMove = (status: CommandRecord["status"], detail: string | null = null) => {
    const record = lastMove();
    if (!record) throw new Error("no move");
    director.observe({ type: "command", command: { ...record, status, detail } });
  };
  const speech = () => messages.flatMap((m): SpeechLine[] => (m.type === "speech" ? [m.line] : []));
  const state = (): TourState | null => director.state(CONVERSATION);
  const moves = () => commands.flatMap((c) => (c.action === "move-to" ? [String(c.target)] : []));
  const respond = (text: string) => {
    const event = prompts.at(-1);
    if (!event?.isCurrent()) return false;
    const kind = event.kind === "arrived" ? "presentation" : "reply";
    director.say(CONVERSATION, ROBOT, kind, text, event.artworkId);
    return true;
  };
  const robotUpdate = (changes: Partial<Extract<DeviceView, { kind: "robot" }>>) =>
    director.observe({ type: "device", device: { ...robot(), ...changes } as DeviceView });
  const presentFirst = async () => {
    await flush();
    arrive(director.state(CONVERSATION)?.plan.stops[0]?.exhibitId ?? "");
    respond(PRESENTATION);
  };

  return {
    clock,
    director,
    commands,
    steps,
    prompts,
    arrive,
    updateMove,
    robotUpdate,
    respond,
    presentFirst,
    speech,
    state,
    moves,
  };
}

describe("TourDirector: the robot's body", () => {
  it("walks, asks the agent to present on arrival, then listens", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom"]));
    await flush();
    expect(t.state()?.phase).toBe("walking");
    expect(t.moves()).toEqual(["water-lilies"]);
    expect(t.prompts).toHaveLength(0);

    t.arrive("water-lilies");
    expect(t.state()?.phase).toBe("presenting");
    expect(t.prompts.at(-1)).toMatchObject({ kind: "arrived", artworkId: 100 });
    expect(t.prompts.at(-1)?.text).toContain("stop 1 of 2");
    expect(t.prompts.at(-1)?.text).toContain("about 105 words");

    t.respond(PRESENTATION);
    expect(t.speech().at(-1)).toMatchObject({ kind: "presentation", text: PRESENTATION });
    expect(t.state()?.phase).toBe("listening");
  });

  it("asks for half as many words once the visitor wants shorter answers", async () => {
    const t = setup({ brief: true });
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await flush();
    t.arrive("water-lilies");
    expect(t.prompts.at(-1)?.text).toContain("about 53 words");
  });

  it("never asks for a presentation before the robot reports its arrival", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await flush();
    t.arrive("paris-street");
    t.clock.advance(60_000);
    expect(t.prompts).toHaveLength(0);
    expect(t.state()?.phase).toBe("walking");
  });

  it("treats a completed move as an arrival", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await flush();
    t.updateMove("done");
    expect(t.prompts.at(-1)?.kind).toBe("arrived");
  });

  it("arrives at once when the robot is already at the next work", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "water-lilies"]));
    await t.presentFirst();
    t.director.act(CONVERSATION, "continue", true);
    expect(t.moves()).toEqual(["water-lilies"]);
    expect(t.prompts.filter((p) => p.kind === "arrived")).toHaveLength(2);
    expect(t.state()?.plan.current).toBe(1);
  });

  it("waits and explains when the robot cannot move, then retries on continue", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await flush();
    t.updateMove("rejected", "emergency stop engaged");
    expect(t.state()).toMatchObject({ phase: "waiting", problem: "emergency stop engaged" });
    expect(t.speech().at(-1)?.text).toContain("emergency stop engaged");
    t.director.act(CONVERSATION, "continue");
    await flush();
    expect(t.state()?.phase).toBe("walking");
    expect(t.moves()).toEqual(["water-lilies", "water-lilies"]);
  });

  it("holds the tour when the emergency stop is pressed or the robot drops offline", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await t.presentFirst();
    t.robotUpdate({
      telemetry: {
        seq: 1,
        ts: 0,
        state: "emergency-stop",
        batteryPct: 80,
        obstacleCm: null,
        roomId: "water-lilies",
        odometry: { leftSteps: 0, rightSteps: 0 },
      },
    });
    expect(t.state()).toMatchObject({
      phase: "waiting",
      problem: "my emergency stop has been pressed",
    });
    expect(t.speech().at(-1)?.kind).toBe("notice");

    const other = setup();
    other.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await flush();
    other.robotUpdate({ connectivity: "offline" });
    expect(other.state()?.problem).toBe("I've lost my connection");
  });

  it("pauses the wheels while walking and resumes them", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await flush();
    t.director.act(CONVERSATION, "pause");
    expect(t.state()?.phase).toBe("paused");
    expect(t.commands.at(-1)).toEqual({ action: "stop" });
    t.director.act(CONVERSATION, "resume");
    expect(t.state()?.phase).toBe("walking");
    expect(t.commands.at(-1)).toEqual({ action: "resume" });
  });

  it("does not hurry the visitor while paused at a work", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom"]));
    await t.presentFirst();
    t.director.act(CONVERSATION, "pause");
    t.clock.advance(QUIET_MS * 10);
    expect(t.prompts.filter((p) => p.kind === "quiet")).toHaveLength(0);
    t.director.act(CONVERSATION, "resume");
    expect(t.state()?.phase).toBe("listening");
  });

  it("replaces an earlier tour on the same robot and refuses an empty one", () => {
    const t = setup();
    const other = "00000000-0000-4000-8000-000000000002";
    t.director.start(other, ROBOT, plan(["water-lilies"]));
    t.director.start(CONVERSATION, ROBOT, plan(["the-bedroom"]));
    expect(t.director.state(other)).toBeNull();
    expect(t.director.active()).toHaveLength(1);
    expect(() => t.director.start(CONVERSATION, ROBOT, plan([]))).toThrow(TourError);
  });
});

describe("TourDirector: the agent decides when to move on", () => {
  it("asks the agent once when the visitor stays quiet, then moves on by itself", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom"]));
    await t.presentFirst();
    t.clock.advance(speechMs(PRESENTATION) + QUIET_MS);
    expect(t.prompts.at(-1)).toMatchObject({ kind: "quiet" });
    expect(t.prompts.at(-1)?.text).toContain('"Work 2"');

    t.respond("Did anything catch your eye?");
    expect(t.state()?.phase).toBe("listening");
    t.clock.advance(speechMs("Did anything catch your eye?") + QUIET_MS);
    await flush();
    expect(t.state()?.plan.current).toBe(1);
    expect(t.moves()).toEqual(["water-lilies", "the-bedroom"]);
    expect(t.speech().at(-1)).toMatchObject({ kind: "transition" });
  });

  it("moves on by itself when the model cannot answer the silence", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom"]));
    await t.presentFirst();
    t.clock.advance(speechMs(PRESENTATION) + QUIET_MS);
    t.prompts.at(-1)?.failed?.();
    await flush();
    expect(t.state()?.plan.current).toBe(1);
    expect(t.moves()).toEqual(["water-lilies", "the-bedroom"]);
  });

  it("does not move on while the visitor is talking", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom"]));
    await t.presentFirst();
    t.clock.advance(speechMs(PRESENTATION));
    const situation = t.director.visitorSpoke(CONVERSATION);
    expect(situation).toContain("stop 1 of 2");
    expect(situation).toContain('standing with the visitor in front of "Work 1"');
    expect(situation).toContain("about 105 words");
    t.clock.advance(QUIET_MS * 5);
    expect(t.state()?.phase).toBe("answering");
    expect(t.prompts.filter((p) => p.kind === "quiet")).toHaveLength(0);

    t.director.visitorAnswered(CONVERSATION, "It is the pond at Giverny.");
    expect(t.state()?.phase).toBe("listening");
    t.clock.advance(speechMs("It is the pond at Giverny.") + QUIET_MS);
    expect(t.prompts.at(-1)?.kind).toBe("quiet");
  });

  it("drops a request that is out of date because the visitor spoke first", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await flush();
    t.arrive("water-lilies");
    t.director.visitorSpoke(CONVERSATION);
    expect(t.respond(PRESENTATION)).toBe(false);
  });

  it("moves on when the agent calls next_stop, without speaking for it", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom"]));
    await t.presentFirst();
    const before = t.speech().length;
    t.director.act(CONVERSATION, "continue", true);
    expect(t.state()?.phase).toBe("walking");
    expect(t.speech()).toHaveLength(before);
  });

  it("announces the next work when the visitor taps Continue", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom"]));
    await t.presentFirst();
    t.director.act(CONVERSATION, "continue");
    expect(t.speech().at(-1)?.text).toBe("Let's move on. Please follow me to Work 2.");
  });

  it("finishes after the last stop and docks, saying goodbye only when the agent did not", async () => {
    const byAgent = setup();
    byAgent.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await byAgent.presentFirst();
    byAgent.director.act(CONVERSATION, "continue", true);
    expect(byAgent.speech().map((s) => s.kind)).toEqual(["presentation"]);
    expect(byAgent.commands.at(-1)).toEqual({ action: "dock" });
    expect(byAgent.state()).toBeNull();

    const byButton = setup();
    byButton.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await byButton.presentFirst();
    byButton.director.act(CONVERSATION, "end");
    expect(byButton.speech().at(-1)?.kind).toBe("goodbye");
    expect(() => byButton.director.act(CONVERSATION, "continue")).toThrow(TourError);
  });

  it("says goodbye by itself when the visitor stays quiet after the last work", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await t.presentFirst();
    t.clock.advance(speechMs(PRESENTATION) + QUIET_MS);
    expect(t.prompts.at(-1)?.text).toContain("last stop");
    t.respond("Anything else you'd like to know?");
    t.clock.advance(speechMs("Anything else you'd like to know?") + QUIET_MS);
    expect(t.speech().at(-1)?.kind).toBe("goodbye");
    expect(t.steps.some((s) => s.type === "tour" && s.event === "finished")).toBe(true);
  });
});

describe("TourDirector: changing the tour", () => {
  it("fits the rest of the tour into the minutes left", async () => {
    const t = setup();
    t.director.start(
      CONVERSATION,
      ROBOT,
      plan(["water-lilies", "the-bedroom", "two-sisters", "paris-street"], 3),
    );
    await t.presentFirst();
    const { state, removed } = t.director.timeLeft(CONVERSATION, 1.3);
    expect(state.plan.stops.map((s) => s.title)).toEqual(["Work 1", "Work 2"]);
    expect(removed).toEqual(["Work 3", "Work 4"]);
    expect(state.plan.stops[0]?.minutes).toBeCloseTo(0.4);
  });

  it("walks to a work the visitor asks for and makes it the next stop", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom", "two-sisters"]));
    await t.presentFirst();
    const asked = { ...plan(["two-sisters"]).stops[0], artworkId: 102, title: "Work 3" };
    t.director.goTo(CONVERSATION, ROBOT, asked as TourPlan["stops"][number]);
    expect(t.state()?.plan.stops.map((s) => s.title)).toEqual(["Work 1", "Work 3", "Work 2"]);
    expect(t.state()?.plan.current).toBe(1);
    await flush();
    expect(t.moves().at(-1)).toBe("two-sisters");
  });

  it("ignores a request to go where the robot is already heading", async () => {
    const t = setup();
    const tour = plan(["water-lilies", "the-bedroom"]);
    t.director.start(CONVERSATION, ROBOT, tour);
    t.director.goTo(CONVERSATION, ROBOT, tour.stops[0] as TourPlan["stops"][number]);
    expect(t.state()?.plan.stops.map((s) => s.title)).toEqual(["Work 1", "Work 2"]);
    expect(t.state()?.plan.current).toBe(0);
  });

  it("adds a work that was not on the tour right after the current one", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom"]));
    await t.presentFirst();
    t.director.goTo(CONVERSATION, ROBOT, {
      artworkId: 999,
      title: "Arlésiennes",
      artist: "Paul Gauguin",
      exhibitId: "arlesiennes",
      minutes: 2,
    });
    expect(t.state()?.plan.stops.map((s) => s.title)).toEqual(["Work 1", "Arlésiennes", "Work 2"]);
    expect(t.state()?.plan.stops[1]?.minutes).toBe(1);
  });

  it("goes back to the previous stop and presents it again", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom"]));
    await t.presentFirst();
    t.director.act(CONVERSATION, "continue", true);
    t.director.act(CONVERSATION, "back");
    expect(t.state()?.plan.current).toBe(0);
    await flush();
    t.arrive("water-lilies");
    expect(t.prompts.at(-1)).toMatchObject({ kind: "arrived", artworkId: 100 });
    expect(() => t.director.act(CONVERSATION, "back")).toThrow(TourError);
  });

  it("takes a single visitor to a work outside a tour and talks about it on arrival", async () => {
    const t = setup();
    t.director.goTo(CONVERSATION, ROBOT, plan(["the-bedroom"]).stops[0] as TourPlan["stops"][0]);
    await flush();
    expect(t.moves()).toEqual(["the-bedroom"]);
    expect(t.state()).toBeNull();
    t.arrive("the-bedroom");
    expect(t.prompts.at(-1)?.text).toContain("where the visitor asked to go");
    t.respond("Here it is.");
    t.clock.advance(QUIET_MS * 4);
    expect(t.prompts.filter((p) => p.kind === "quiet")).toHaveLength(0);
    expect(t.commands.some((c) => c.action === "dock")).toBe(false);
  });
});

describe("TourDirector: interruptions", () => {
  it("stops the wheels when the visitor talks on the way and drives on afterwards", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await flush();
    const situation = t.director.visitorSpoke(CONVERSATION);
    expect(t.commands.at(-1)).toEqual({ action: "stop" });
    expect(t.state()?.phase).toBe("answering");
    expect(situation).toContain("stopped to listen");
    t.director.visitorAnswered(CONVERSATION, "Sure!");
    expect(t.commands.at(-1)).toEqual({ action: "resume" });
    expect(t.state()?.phase).toBe("walking");
  });

  it("asks for the presentation after the answer when the robot arrived meanwhile", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await flush();
    t.director.visitorSpoke(CONVERSATION);
    t.arrive("water-lilies");
    expect(t.prompts).toHaveLength(0);
    t.director.visitorAnswered(CONVERSATION, "Yes.");
    expect(t.prompts.at(-1)?.kind).toBe("arrived");
    expect(t.commands.filter((c) => c.action === "resume")).toHaveLength(0);
  });

  it("tells the agent what it had not said yet when it was cut off", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom"]));
    await t.presentFirst();
    t.clock.advance(speechMs(PRESENTATION) * 0.5);
    const situation = t.director.visitorSpoke(CONVERSATION);
    expect(situation).toContain('you had not yet said: "Look at the light on the water.');
    t.director.visitorAnswered(CONVERSATION, "Monet.");
    expect(t.speech().at(-1)?.kind).toBe("presentation");
    expect(t.state()?.phase).toBe("listening");
  });

  it("finds what was left unsaid", () => {
    const text = "One two three. Four five six. Seven eight nine?";
    expect(unsaid(text, 0)).toBe(text);
    expect(unsaid(text, 0.5)).toBe("Four five six. Seven eight nine?");
    expect(unsaid(text, 1)).toBe("");
  });

  it("does not skip the stop when asked to continue while held on the way", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom"]));
    await flush();
    t.director.visitorSpoke(CONVERSATION);
    t.director.act(CONVERSATION, "continue");
    expect(t.state()?.plan.current).toBe(0);
  });

  it("resumes the walk after a pause that began while held on the way", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await flush();
    t.director.visitorSpoke(CONVERSATION);
    t.director.act(CONVERSATION, "pause");
    t.director.act(CONVERSATION, "resume");
    expect(t.state()?.phase).toBe("walking");
    expect(t.commands.at(-1)).toEqual({ action: "resume" });
  });
});

describe("TourDirector: crowding", () => {
  const roomNode = (visitors: number): DeviceView => ({
    kind: "room",
    id: "rn-1",
    runtime: "twin",
    connectivity: "online",
    firmware: "twin",
    lastSeenMs: 0,
    received: 1,
    roomId: "gallery",
    telemetry: { seq: 1, ts: 0, visitors, entries: 0, exits: 0, motion: true, doorOpen: null },
  });

  it("will not start a tour while the room is over capacity", () => {
    const capacity = museum.rooms[0]?.capacity ?? 0;
    const busy = setup({ devices: [roomNode(capacity + 5)] });
    expect(() => busy.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]))).toThrow(
      /coming back in about 15 minutes/,
    );
    const calm = setup({ devices: [roomNode(capacity - 5)] });
    expect(calm.director.start(CONVERSATION, ROBOT, plan(["water-lilies"])).phase).toBe("walking");
  });

  it("asks the agent once to shorten the tour when the room fills up", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom"]));
    await t.presentFirst();
    const capacity = museum.rooms[0]?.capacity ?? 0;
    t.director.observe({ type: "device", device: roomNode(capacity + 1) });
    t.director.observe({ type: "device", device: roomNode(capacity + 2) });
    const crowded = t.prompts.filter((p) => p.kind === "crowded");
    expect(crowded).toHaveLength(1);
    expect(crowded[0]?.text).toContain("set_time_left");
  });
});

describe("TourDirector: a brisk tour of everything", () => {
  const express = (): TourPlan => ({
    ...plan(["water-lilies", "the-bedroom"], 0.15),
    minutes: 2,
    express: true,
    words: 20,
    speedMps: 1.4,
  });
  const lines = new Map([
    [100, "Monet's pond shimmers."],
    [101, "Van Gogh's bedroom glows."],
  ]);

  it("says its line and walks on without waiting for an answer, then says goodbye", async () => {
    const t = setup({ lines });
    t.director.start(CONVERSATION, ROBOT, express());
    expect(t.commands[0]).toEqual({ action: "set-speed", metresPerSecond: 1.4 });
    await flush();
    t.arrive("water-lilies");
    expect(t.speech().at(-1)).toMatchObject({ text: "Monet's pond shimmers.", artworkId: 100 });
    expect(t.prompts).toHaveLength(0);
    t.clock.advance(speechMs("Monet's pond shimmers.") + 600);
    await flush();
    expect(t.moves()).toEqual(["water-lilies", "the-bedroom"]);
    t.arrive("the-bedroom");
    t.clock.advance(speechMs("Van Gogh's bedroom glows.") + 600);
    expect(t.speech().at(-1)?.kind).toBe("goodbye");
  });

  it("does not walk off while the visitor's speaker is still talking", async () => {
    const t = setup({ lines });
    t.director.start(CONVERSATION, ROBOT, express());
    await flush();
    t.arrive("water-lilies");
    t.director.voice(CONVERSATION, "queued");
    t.clock.advance(speechMs("Monet's pond shimmers.") + 5000);
    expect(t.state()?.phase).toBe("listening");
    t.director.voice(CONVERSATION, "started");
    t.director.voice(CONVERSATION, "finished");
    t.clock.advance(600);
    expect(t.state()?.phase).toBe("walking");
  });

  it("still names the work when the lines could not be written", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, express());
    await flush();
    t.arrive("water-lilies");
    expect(t.speech().at(-1)?.text).toBe("This is Work 1 by Claude Monet.");
  });
});

describe("TourDirector: moving on", () => {
  it("says which work it skips when time runs short, and keeps it in mind", async () => {
    const t = setup();
    const works = plan(["water-lilies", "the-bedroom", "two-sisters"], 0.4);
    t.director.start(CONVERSATION, ROBOT, { ...works, minutes: 1.5 });
    await t.presentFirst();
    t.clock.advance(speechMs(PRESENTATION) + QUIET_MS);
    t.respond("Did anything catch your eye?");
    t.clock.advance(speechMs("Did anything catch your eye?") + QUIET_MS);
    await flush();
    expect(t.speech().at(-1)?.text).toBe(
      "We're short on time, so we'll skip Work 3. Please follow me to Work 2.",
    );
    expect(t.director.situation(CONVERSATION)).toContain('Left out for lack of time: "Work 3"');
  });

  it("knows which work it is still walking to, even while it stops to listen", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies", "the-bedroom"]));
    await flush();
    expect(t.director.heading(CONVERSATION)).toBe("Work 1");
    t.director.visitorSpoke(CONVERSATION);
    expect(t.director.heading(CONVERSATION)).toBe("Work 1");
    t.director.visitorAnswered(CONVERSATION, "Nearly there.");
    t.arrive("water-lilies");
    expect(t.director.heading(CONVERSATION)).toBeNull();
  });

  it("tells the agent on the last stop that wanting the next one is not wanting to stop", async () => {
    const t = setup();
    t.director.start(CONVERSATION, ROBOT, plan(["water-lilies"]));
    await t.presentFirst();
    expect(t.director.visitorSpoke(CONVERSATION)).toContain("is not asking to stop");
  });
});

describe("a single walk to a work", () => {
  it("counts as walking until she arrives, though it is not a tour", () => {
    const { director } = setup();
    expect(director.walking(CONVERSATION)).toBe(false);
    director.goTo(CONVERSATION, ROBOT, plan(["the-bedroom"]).stops[0] as TourPlan["stops"][0]);
    expect(director.walking(CONVERSATION)).toBe(true);
    expect(director.state(CONVERSATION)).toBeNull();
    director.cancel(CONVERSATION);
    expect(director.walking(CONVERSATION)).toBe(false);
  });
});
