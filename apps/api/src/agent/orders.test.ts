import type { CommandRecord, CommandRequest, DeviceView, TraceStep } from "@museum/api-contract";
import type { RobotState } from "@museum/protocol";
import { museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import type { TourControl } from "../tour/director.ts";
import {
  type ConversationState,
  GuideAgent,
  NOT_AT_BAY_REPLY,
  NOT_MOVING_REPLY,
  ROOM_HAS_SPACE_REPLY,
} from "./agent.ts";
import { ConversationService, type ConversationStore, type TourGuide } from "./conversations.ts";
import { claimsRoomIsFull, claimsToBeMoving, orderIn } from "./intents.ts";
import type { ChatModel } from "./llm.ts";
import { type AgentWorld, buildTools, emptyProfile } from "./tools.ts";

function setup(state: RobotState, place = "the-bedroom", replies: string[] = [], walking = false) {
  const commands: CommandRequest[] = [];
  const cancelled: string[] = [];
  const robot: DeviceView = {
    kind: "robot",
    id: "guide-1",
    runtime: "wokwi",
    connectivity: "online",
    firmware: "1.0.0",
    lastSeenMs: 0,
    received: 1,
    place,
    telemetry: {
      seq: 1,
      ts: 0,
      state,
      batteryPct: 80,
      obstacleCm: null,
      roomId: place,
      odometry: { leftSteps: 0, rightSteps: 0 },
    },
  };
  const room: DeviceView = {
    kind: "room",
    id: "rn-1",
    runtime: "twin",
    connectivity: "online",
    firmware: "1.0.0",
    lastSeenMs: 0,
    received: 1,
    roomId: "gallery",
    telemetry: { seq: 1, ts: 0, visitors: 3, entries: 3, exits: 0, motion: true, doorOpen: false },
  };
  const tours = {
    state: () => null,
    cancel: (id: string) => cancelled.push(id),
    visitorSpoke: () => null,
    visitorAnswered: () => {},
    situation: () => null,
    heading: () => null,
    walking: () => walking,
  } as unknown as TourGuide & TourControl;
  const world: AgentWorld = {
    venue: museum,
    tours,
    knowledge: () => null,
    devices: () => [robot, room],
    openAlerts: () => [],
    issueCommand: async (_id, request) => {
      commands.push(request);
      return { status: "sent" } as CommandRecord;
    },
    callStaff: async () => {
      throw new Error("not used");
    },
  };
  let asked = 0;
  const model: ChatModel = {
    complete: async () => ({
      model: "scripted",
      content: replies[asked++] ?? replies.at(-1) ?? "Sure.",
      reasoning: null,
      toolCalls: [],
      promptTokens: 1,
      completionTokens: 1,
      ms: 1,
    }),
  };
  const agent = new GuideAgent({ model, tools: buildTools(museum), world, now: () => 0 });
  const saved: TraceStep[] = [];
  const store = {
    createConversation: async () => {},
    appendSteps: async (_id: string, _turn: number, steps: TraceStep[]) => {
      saved.push(...steps);
    },
  } as unknown as ConversationStore;
  const service = new ConversationService({ agent, store, world, tours, now: () => 0 });
  const say = async (text: string) => {
    const id = await service.start("guide-1");
    return (await service.send(id, text)).reply;
  };
  const turn = () => {
    const conversation: ConversationState = {
      id: "c1",
      robotId: "guide-1",
      tour: null,
      profile: emptyProfile(),
      history: [],
    };
    return agent.respond(conversation, { from: "visitor", text: "hello" });
  };
  const moves = () => commands.filter((c) => c.action !== "set-expression").map((c) => c.action);
  return { say, turn, moves, cancelled, modelCalls: () => asked };
}

describe("orders heard from a visitor", () => {
  it.each([
    "You can go back to the robot bay.",
    "Yeah, maybe you can go back to the robot bay if you want to.",
    "Pai, yes, go back to the Robert Bay.",
    "Pai didn't go back to the Robux Bay.",
    "Please return to your charging dock.",
  ])("reads %j as going back to the bay", (heard) => {
    expect(orderIn(heard)).toBe("dock");
  });

  it.each([
    "Pai, I don't need to go anymore.",
    "Stop.",
    "Ami, wait a second",
    "Stay right here please",
    "Don't go back to the robot bay yet",
    "Stop walking",
  ])("reads %j as stopping", (heard) => {
    expect(orderIn(heard)).toBe("halt");
  });

  it.each([
    "Where is the robot bay?",
    "Can we go and see it?",
    "I don't know where to start",
    "What is the next stop?",
    "Stop talking so much",
    "If you don't mind, take me to Water Lilies",
  ])("leaves %j to the guide", (heard) => {
    expect(orderIn(heard)).toBeNull();
  });
});

describe("what Ami says matches what she does", () => {
  it("sends the robot back without asking the model", async () => {
    const { say, moves, modelCalls } = setup("guiding");
    expect(await say("You can go back to the robot bay.")).toMatch(/heading back/);
    expect(moves()).toEqual(["dock"]);
    expect(modelCalls()).toBe(0);
  });

  it("says so when she is already there", async () => {
    const { say, moves } = setup("charging", museum.dock.id);
    expect(await say("Go back to the robot bay")).toMatch(/already at the robot bay/);
    expect(moves()).toEqual([]);
  });

  it("really stops while walking, and forgets the trip", async () => {
    const { say, moves, cancelled } = setup("moving");
    expect(await say("I don't need to go anymore.")).toMatch(/stopping/);
    expect(moves()).toEqual(["stop"]);
    expect(cancelled).toHaveLength(1);
  });

  it("stops a walk the robot has not reported yet", async () => {
    const { say, moves, cancelled, modelCalls } = setup("idle", "the-bedroom", [], true);
    expect(await say("Stop!")).toMatch(/stopping/);
    expect(moves()).toEqual(["stop"]);
    expect(cancelled).toHaveLength(1);
    expect(modelCalls()).toBe(0);
  });

  it("turns back even before the robot has reported leaving the bay", async () => {
    const { say, moves } = setup("charging", museum.dock.id, [], true);
    expect(await say("Go back to the robot bay")).toMatch(/heading back/);
    expect(moves()).toEqual(["dock"]);
  });

  it("never claims to be at the bay when she is not", async () => {
    const { turn } = setup("guiding", "the-bedroom", ["I'm already back at the robot bay."]);
    expect((await turn()).reply).toBe(NOT_AT_BAY_REPLY);
  });

  it("never claims to be on her way when nothing was sent", async () => {
    const { turn, moves } = setup("guiding", "the-bedroom", [
      "I'm returning to the robot bay now.",
    ]);
    expect((await turn()).reply).toBe(NOT_MOVING_REPLY);
    expect(moves()).toEqual([]);
  });

  it("checks the visitor count before saying the room is full", async () => {
    const full = "The room is over capacity, so let's wait.";
    const corrected = setup("guiding", "the-bedroom", [full, "Of course, which work?"]);
    expect((await corrected.turn()).reply).toBe("Of course, which work?");
    const stubborn = setup("guiding", "the-bedroom", [full]);
    expect((await stubborn.turn()).reply).toBe(ROOM_HAS_SPACE_REPLY);
  });

  it("does not mistake a painting description for a claim", () => {
    expect(claimsToBeMoving("Two figures are walking to the river, heading to the shade.")).toBe(
      false,
    );
  });

  it("does not mistake good news about crowding for a claim", () => {
    expect(claimsRoomIsFull("It is not too crowded right now.")).toBe(false);
    expect(claimsRoomIsFull("The gallery isn't over capacity.")).toBe(false);
  });
});
