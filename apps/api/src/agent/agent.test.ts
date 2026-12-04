import type {
  Alert,
  CommandRecord,
  CommandRequest,
  DeviceView,
  TourPlan,
  TourState,
} from "@museum/api-contract";
import type { RobotState } from "@museum/protocol";
import { museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import { type TourControl, TourError } from "../tour/director.ts";
import {
  type ConversationState,
  GuideAgent,
  HISTORY_MESSAGES,
  MAX_REJECTED_EVENT_CALLS,
  MAX_ROUNDS,
  namesAnotherWork,
  ROBOT_EVENT,
  SILENT_REPLY,
  SYSTEM_PROMPT,
  speakable,
  whileWalking,
  withoutNotes,
  workCards,
} from "./agent.ts";
import {
  type ChatMessage,
  type ChatModel,
  type Completion,
  InvalidToolCallError,
  type ToolSpec,
} from "./llm.ts";
import {
  type AgentWorld,
  buildTools,
  describeProfile,
  emptyProfile,
  liveStatus,
  tourStep,
} from "./tools.ts";

const BEDROOM = 28560;

function robot(state: RobotState, connectivity: DeviceView["connectivity"] = "online"): DeviceView {
  return {
    kind: "robot",
    id: "guide-1",
    runtime: "wokwi",
    connectivity,
    firmware: "1.0.0",
    lastSeenMs: 0,
    received: 1,
    place: "water-lilies",
    telemetry: {
      seq: 1,
      ts: 0,
      state,
      batteryPct: 80,
      obstacleCm: null,
      roomId: "water-lilies",
      odometry: { leftSteps: 0, rightSteps: 0 },
    },
  };
}

function fakeWorld(device: DeviceView = robot("idle")) {
  const commands: CommandRequest[] = [];
  const staffCalls: string[] = [];
  const world: AgentWorld = {
    venue: museum,
    knowledge: () => ({
      search: async () => [
        {
          id: `${BEDROOM}:facts:0`,
          artworkId: BEDROOM,
          kind: "facts",
          content: "The Bedroom",
          score: 8,
        },
      ],
    }),
    devices: () => [device],
    openAlerts: () => [],
    issueCommand: async (_id, request) => {
      commands.push(request);
      return { status: "sent" } as CommandRecord;
    },
    callStaff: async (_robot, _room, reason) => {
      staffCalls.push(reason);
      return { id: 7 } as Alert;
    },
  };
  return { world, commands, staffCalls };
}

type Script = (Partial<Completion> & { calls?: [string, unknown][]; reject?: boolean })[];

class ScriptedModel implements ChatModel {
  readonly seen: { messages: ChatMessage[]; tools: readonly ToolSpec[] }[] = [];
  rejection = "Tool call validation failed";
  private readonly script: Script;

  constructor(script: Script) {
    this.script = [...script];
  }

  async complete(
    messages: readonly ChatMessage[],
    tools: readonly ToolSpec[],
  ): Promise<Completion> {
    this.seen.push({ messages: [...messages], tools });
    const next = this.script.shift() ?? { content: "done" };
    if (next.reject) throw new InvalidToolCallError(this.rejection);
    return {
      model: "scripted",
      content: next.content ?? null,
      reasoning: next.reasoning ?? null,
      toolCalls: (next.calls ?? []).map(([name, args], i) => ({
        id: `call-${this.seen.length}-${i}`,
        type: "function",
        function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) },
      })),
      promptTokens: 100,
      completionTokens: 10,
      ms: 5,
    };
  }
}

const newState = (): ConversationState => ({
  id: "c1",
  robotId: "guide-1",
  tour: null,
  profile: emptyProfile(),
  history: [],
});

const visitor = (text: string) => ({ from: "visitor" as const, text });

function agentWith(model: ChatModel, world: AgentWorld) {
  return new GuideAgent({ model, tools: buildTools(museum), world, now: () => 0 });
}

function tourState(plan: TourPlan, phase: TourState["phase"] = "walking"): TourState {
  return {
    conversationId: "c1",
    robotId: "guide-1",
    phase,
    plan,
    audience: "general",
    phaseEndsMs: null,
    problem: null,
    updatedMs: 0,
  };
}

function fakeTours(overrides: Partial<TourControl> = {}): TourControl {
  const none = () => {
    throw new TourError("there is no tour in progress");
  };
  return {
    start: (_id, _robot, plan) => tourState(plan),
    act: none,
    goTo: none,
    timeLeft: none,
    cancel: () => {},
    state: () => null,
    heading: () => null,
    walking: () => false,
    ...overrides,
  };
}

describe("GuideAgent", () => {
  it("answers directly when no tool is needed", async () => {
    const model = new ScriptedModel([{ content: "Hello! Ask me about any painting." }]);
    const turn = await agentWith(model, fakeWorld().world).respond(newState(), visitor("hi"));
    expect(turn.reply).toBe("Hello! Ask me about any painting.");
    expect(turn.steps.map((s) => s.type)).toEqual(["visitor", "model", "reply"]);
  });

  it("knows every work in the room without searching", () => {
    for (const exhibit of museum.exhibits) {
      expect(workCards(museum)).toContain(
        `exhibit_id ${exhibit.id}, artwork_id ${exhibit.artworkId}`,
      );
    }
    expect(SYSTEM_PROMPT).toContain(workCards(museum));
  });

  it("hands the model the whole catalogue text, down to who is on the edge", async () => {
    const model = new ScriptedModel([
      { calls: [["get_artwork", { artwork_id: 61128 }]] },
      { content: "May Milton." },
    ]);
    const turn = await agentWith(model, fakeWorld().world).respond(newState(), visitor("who?"));
    expect(JSON.stringify(turn.steps)).toContain("Singer May Milton");
  });

  it("runs a tool and feeds the result back to the model", async () => {
    const model = new ScriptedModel([
      { calls: [["search_collection", { query: "bedroom" }]] },
      { content: "The Bedroom is on the west wall." },
    ]);
    const turn = await agentWith(model, fakeWorld().world).respond(
      newState(),
      visitor("Van Gogh bedroom?"),
    );
    expect(turn.steps.find((s) => s.type === "tool")).toMatchObject({
      name: "search_collection",
      ok: true,
    });
    const toolMessage = model.seen[1]?.messages.at(-1);
    expect(toolMessage).toMatchObject({ role: "tool" });
    expect(JSON.stringify(toolMessage)).toContain("on_view_here");
  });

  it("reports invalid arguments to the model instead of crashing", async () => {
    const model = new ScriptedModel([
      { calls: [["go_to", { exhibit_id: "the-roof" }]] },
      { content: "I can't go there." },
    ]);
    const turn = await agentWith(model, fakeWorld().world).respond(
      newState(),
      visitor("go to the roof"),
    );
    expect(turn.steps.find((s) => s.type === "tool")).toMatchObject({ ok: false });
    expect(turn.reply).toBe("I can't go there.");
  });

  it("asks again when the provider rejects a tool call, instead of failing the turn", async () => {
    const model = new ScriptedModel([{ reject: true }, { content: "Sure, a short tour!" }]);
    const turn = await agentWith(model, fakeWorld().world).respond(
      newState(),
      visitor("a two minute tour?"),
    );
    expect(turn.reply).toBe("Sure, a short tour!");
    expect(turn.steps.map((s) => s.type)).toEqual(["visitor", "error", "model", "reply"]);
    expect(JSON.stringify(model.seen[1]?.messages.at(-1))).toContain("rejected");
  });

  it("handles malformed JSON arguments", async () => {
    const model = new ScriptedModel([{ calls: [["get_artwork", "{oops"]] }, { content: "ok" }]);
    const turn = await agentWith(model, fakeWorld().world).respond(newState(), visitor("x"));
    expect(turn.steps.find((s) => s.type === "tool")).toMatchObject({ ok: false });
  });

  it("refuses to move while the emergency stop is pressed", async () => {
    const { world, commands } = fakeWorld(robot("emergency-stop"));
    const model = new ScriptedModel([
      { calls: [["go_to", { exhibit_id: "the-bedroom" }]] },
      { content: "I'm stopped." },
    ]);
    const turn = await agentWith(model, { ...world, tours: fakeTours() }).respond(
      newState(),
      visitor("take me to the bedroom"),
    );
    expect(commands).toEqual([]);
    expect(JSON.stringify(turn.steps)).toContain("emergency stop");
  });

  it("starts a two-minute tour with the visitor's choice first", async () => {
    const { world } = fakeWorld();
    const started: TourPlan[] = [];
    const tours = fakeTours({
      start: (_id, _robot, plan) => {
        started.push(plan);
        return tourState(plan);
      },
    });
    const state = newState();
    const model = new ScriptedModel([
      { calls: [["start_tour", { minutes: 2, artwork_ids: [BEDROOM] }]] },
      { content: "Follow me!" },
    ]);
    const turn = await agentWith(model, { ...world, tours }).respond(state, visitor("2 minutes"));
    const plan = started[0];
    expect(plan?.stops.length).toBeGreaterThan(1);
    expect(plan?.stops.map((s) => s.artworkId)).toContain(BEDROOM);
    expect(plan?.minutes).toBeLessThanOrEqual(2.05);
    const result = turn.steps.find((s) => s.type === "tool");
    expect(result).toMatchObject({ ok: true });
    expect(JSON.stringify(result)).toContain("words_per_work");
  });

  it("will not put a work from elsewhere on the tour", async () => {
    const model = new ScriptedModel([
      { calls: [["start_tour", { minutes: 10, artwork_ids: [80607] }]] },
      { content: "Sorry." },
    ]);
    const turn = await agentWith(model, { ...fakeWorld().world, tours: fakeTours() }).respond(
      newState(),
      visitor("tour"),
    );
    expect(turn.steps.find((s) => s.type === "tool")).toMatchObject({
      ok: false,
      result: "artwork 80607 is not in this room",
    });
  });

  it("takes a detour to a work the visitor asks for during a tour", async () => {
    const detours: string[] = [];
    const tours = fakeTours({
      goTo: (_id, _robot, stop) => {
        detours.push(stop.exhibitId);
        return tourState({ stops: [stop], minutes: 1, current: 0 });
      },
    });
    const model = new ScriptedModel([
      { calls: [["go_to", { exhibit_id: "the-bedroom" }]] },
      { content: "Let's go!" },
    ]);
    const turn = await agentWith(model, { ...fakeWorld().world, tours }).respond(
      newState(),
      visitor("can we see the Van Gogh?"),
    );
    expect(detours).toEqual(["the-bedroom"]);
    expect(JSON.stringify(turn.steps)).toContain("you present it when");
  });

  it("puts the situation right before what the visitor says", async () => {
    const model = new ScriptedModel([{ content: "It's by Monet." }]);
    await agentWith(model, fakeWorld().world).respond(
      newState(),
      visitor("who painted this?"),
      "On a tour.",
    );
    const messages = model.seen[0]?.messages ?? [];
    expect(messages.slice(-2)).toEqual([
      { role: "system", content: "On a tour." },
      { role: "user", content: "who painted this?" },
    ]);
  });

  it("calls staff for an emergency", async () => {
    const { world, staffCalls } = fakeWorld();
    const model = new ScriptedModel([
      { calls: [["call_staff", { reason: "visitor fainted", urgent: true }]] },
      { content: "Help is on the way." },
    ]);
    await agentWith(model, world).respond(newState(), visitor("someone fainted!"));
    expect(staffCalls).toEqual(["visitor fainted"]);
  });

  it("stops offering tools on the last round and falls back politely", async () => {
    const loop = Array.from({ length: MAX_ROUNDS }, () => ({
      calls: [["get_room_status", {}]] as [string, unknown][],
    }));
    const model = new ScriptedModel(loop);
    const turn = await agentWith(model, fakeWorld().world).respond(newState(), visitor("x"));
    expect(model.seen.at(-1)?.tools).toEqual([]);
    expect(turn.reply).toMatch(/sorry/i);
  });

  it("remembers what it said, including what it said on its own", async () => {
    const state = newState();
    const model = new ScriptedModel([
      { content: "Here is Water Lilies, painted in 1906." },
      { content: "In 1906." },
    ]);
    const agent = agentWith(model, fakeWorld().world);
    const presented = await agent.respond(state, {
      from: "robot",
      text: "You have arrived at Water Lilies.",
    });
    expect(presented.steps.map((s) => s.type)).toEqual(["model"]);
    await agent.respond(state, visitor("when was it painted?"));
    const messages = model.seen[1]?.messages ?? [];
    expect(messages.map((m) => m.role)).toEqual(["system", "system", "assistant", "user"]);
    expect(messages[1]).toEqual({
      role: "system",
      content: `${ROBOT_EVENT} You have arrived at Water Lilies.`,
    });
    expect(messages[2]).toEqual({
      role: "assistant",
      content: "Here is Water Lilies, painted in 1906.",
    });
  });

  it("never speaks a sensor note aloud", async () => {
    const model = new ScriptedModel([
      { content: '[robot] You have arrived at "Water Lilies." Here we are!' },
    ]);
    const turn = await agentWith(model, fakeWorld().world).respond(newState(), visitor("tour"));
    expect(turn.reply).toBe("Here we are!");
    expect(withoutNotes("Your sensors report: arrived. Hello.")).toBe("Hello.");
    expect(withoutNotes("Hello there.")).toBe("Hello there.");
  });

  const stopsOf = (count: number) =>
    museum.exhibits.slice(0, count).map((e) => ({
      artworkId: e.artworkId,
      title: e.id,
      artist: null,
      exhibitId: e.id,
      minutes: 0.2,
    }));
  const toolResult = (turn: { steps: unknown[] }) =>
    JSON.stringify(turn.steps.filter((s) => (s as { type: string }).type === "tool"));

  it("takes a two-minute visitor who wants everything to all eight works, and says so", async () => {
    const started: TourPlan[] = [];
    const model = new ScriptedModel([
      { calls: [["start_tour", { minutes: 2, all_works: true }]] },
      { content: "All eight in two minutes, so we'll be brisk. Follow me!" },
    ]);
    const tours = fakeTours({
      start: (_id, _robot, plan) => {
        started.push(plan);
        return tourState(plan);
      },
    });
    const turn = await agentWith(model, { ...fakeWorld().world, tours }).respond(
      newState(),
      visitor("I have two minutes, take me through all the paintings"),
    );
    expect(started[0]).toMatchObject({ express: true });
    expect(started[0]?.stops).toHaveLength(museum.exhibits.length);
    expect(turn.reply).toBe("All eight in two minutes, so we'll be brisk. Follow me!");
  });

  it("describes the rest from where it stands when a minute is too short to walk to them all", async () => {
    let cancelled = 0;
    const running = tourState(
      { stops: stopsOf(8), minutes: 2, current: 0, express: true },
      "listening",
    );
    const long = Array.from({ length: 60 }, () => "word").join(" ");
    const model = new ScriptedModel([
      { calls: [["set_time_left", { minutes: 0.8 }]] },
      { content: `One minute is too short to walk. ${long}.` },
    ]);
    const turn = await agentWith(model, {
      ...fakeWorld().world,
      tours: fakeTours({ state: () => running, cancel: () => cancelled++ }),
    }).respond(newState(), visitor("Can you make it just one minute?"));
    expect(toolResult(turn)).toContain("overview");
    expect(cancelled).toBe(1);
    expect(turn.reply.split(" ").length).toBeGreaterThan(60);
  });

  it("replaces a running tour instead of refusing, and skips what they have seen", async () => {
    const started: TourPlan[] = [];
    const running = tourState({ stops: stopsOf(3), minutes: 2, current: 1 }, "listening");
    const model = new ScriptedModel([
      { calls: [["start_tour", { minutes: 5, all_works: true }]] },
      { content: "Let's see the rest!" },
    ]);
    await agentWith(model, {
      ...fakeWorld().world,
      tours: fakeTours({
        state: () => running,
        start: (_id, _robot, plan) => {
          started.push(plan);
          return tourState(plan);
        },
      }),
    }).respond(newState(), visitor("actually show me everything, I have five minutes"));
    expect(started[0]?.stops).toHaveLength(museum.exhibits.length - 1);
  });

  it("is sent back to act when it promises something without doing it", async () => {
    const model = new ScriptedModel([
      { content: "Sure, let's begin!" },
      { calls: [["start_tour", { minutes: 5, all_works: true }]] },
      { content: "Off we go!" },
    ]);
    const turn = await agentWith(model, { ...fakeWorld().world, tours: fakeTours() }).respond(
      newState(),
      visitor("show me everything, five minutes"),
    );
    expect(toolResult(turn)).toContain("start_tour");
    expect(turn.reply).toBe("Off we go!");
  });

  it("sets off in a single model call when it says its line along with the move", async () => {
    const model = new ScriptedModel([
      {
        calls: [["start_tour", { minutes: 2, all_works: true, say: "All eight, briskly!" }]],
      },
    ]);
    const turn = await agentWith(model, { ...fakeWorld().world, tours: fakeTours() }).respond(
      newState(),
      visitor("everything, two minutes"),
    );
    expect(turn.reply).toBe("All eight, briskly!");
    expect(model.seen).toHaveLength(1);
  });

  it("does not accept a refusal of an ordinary request", async () => {
    const model = new ScriptedModel([
      { content: "I'm sorry, but I can't help with that." },
      { content: "Of course!" },
    ]);
    const turn = await agentWith(model, fakeWorld().world).respond(newState(), visitor("hi"));
    expect(turn.reply).toBe("Of course!");
  });

  it("remembers what it did, not only what it said", async () => {
    const state = newState();
    const model = new ScriptedModel([
      { calls: [["start_tour", { minutes: 2, all_works: true }]] },
      { content: "Follow me!" },
    ]);
    await agentWith(model, { ...fakeWorld().world, tours: fakeTours() }).respond(
      state,
      visitor("everything, two minutes"),
    );
    expect(state.history[1]?.content).toContain("What you did: start_tour");
  });

  it("says only a few words once it starts walking, and never claims to have arrived", async () => {
    const tours = fakeTours({
      goTo: (_id, _robot, stop) => tourState({ stops: [stop], minutes: 1, current: 0 }),
    });
    const model = new ScriptedModel([
      { calls: [["go_to", { exhibit_id: "the-bedroom" }]] },
      { content: "We've arrived at The Bedroom. It shows his room in Arles." },
    ]);
    const turn = await agentWith(model, { ...fakeWorld().world, tours }).respond(
      newState(),
      visitor("the Van Gogh please"),
    );
    expect(turn.reply).toBe("Follow me!");
    expect(whileWalking("Sure, let's go. Here we are!")).toBe("Sure, let's go.");
    expect(
      whileWalking(
        "This intimate scene shows Van Gogh's modest room in Arles, with simple furniture, two chairs, a bed, some pictures on the wall, and a window that he painted three times because he loved it so very much.",
      ),
    ).toBe("Follow me!");
  });

  it("tells the model to speak when it reaches for a tool it was not offered", async () => {
    const model = new ScriptedModel([{ reject: true }, { content: "Here it is." }]);
    model.rejection = "attempted to call tool 'start_tour' which was not in request.tools";
    await agentWith(model, fakeWorld().world).respond(newState(), {
      from: "robot",
      text: "You have arrived.",
      tools: ["get_artwork"],
    });
    expect(JSON.stringify(model.seen[1]?.messages.at(-1))).toContain("not available right now");
  });

  it("walks faster when asked, but not in a busy room", async () => {
    const roomNode = (visitors: number): DeviceView => ({
      kind: "room",
      id: "rn-1",
      runtime: "twin",
      connectivity: "online",
      firmware: null,
      lastSeenMs: 0,
      received: 1,
      roomId: "gallery",
      telemetry: { seq: 1, ts: 0, visitors, entries: 0, exits: 0, motion: true, doorOpen: null },
    });
    const ask = async (visitors: number) => {
      const { world, commands } = fakeWorld();
      const crowded = { ...world, devices: () => [...world.devices(), roomNode(visitors)] };
      const model = new ScriptedModel([
        { calls: [["set_speed", { pace: "fast" }]] },
        { content: "Speeding up!" },
      ]);
      await agentWith(model, crowded).respond(newState(), visitor("walk faster"));
      return commands;
    };
    expect(await ask(3)).toEqual([{ action: "set-speed", metresPerSecond: 1.4 }]);
    expect(await ask(25)).toEqual([{ action: "set-speed", metresPerSecond: 1 }]);
  });

  it("offers only the tools that fit a sensor event", async () => {
    const model = new ScriptedModel([{ content: "Here is The Bedroom." }]);
    await agentWith(model, fakeWorld().world).respond(newState(), {
      from: "robot",
      text: "You have arrived.",
      tools: ["get_artwork"],
    });
    expect(model.seen[0]?.tools.map((t) => t.function.name)).toEqual(["get_artwork"]);
  });

  it("sums up where it is and how busy the room is without a tool call", () => {
    const status = liveStatus(fakeWorld().world, "guide-1");
    expect(status).toMatch(/^Live status: You are in front of "Water Lilies"\./);
    expect(status).toContain("Impressionist Highlights: visitor count unknown.");
  });

  it("keeps only the most recent messages", async () => {
    const state = newState();
    const agent = agentWith(new ScriptedModel([]), fakeWorld().world);
    for (let i = 0; i < HISTORY_MESSAGES; i++) await agent.respond(state, visitor(`q${i}`));
    expect(state.history).toHaveLength(HISTORY_MESSAGES);
    expect(state.history.at(-2)).toEqual({ role: "user", content: `q${HISTORY_MESSAGES - 1}` });
  });
});

describe("speakable", () => {
  it("strips markdown a voice would read aloud", () => {
    expect(speakable("See *Two Sisters* and **The Bedroom** on the `west wall`.")).toBe(
      "See Two Sisters and The Bedroom on the west wall.",
    );
    expect(speakable("Tour:\n- Monet\n- Renoir\n## End")).toBe("Tour: Monet Renoir End");
  });

  it("drops stage directions but keeps titles and years in brackets", () => {
    expect(speakable("(quietly waiting for the sensors…)")).toBe("");
    expect(speakable("Sure. *smiles* Let's go.")).toBe("Sure. Let's go.");
    expect(speakable("Arlésiennes (Mistral), painted in 1888 (late autumn).")).toBe(
      "Arlésiennes (Mistral), painted in 1888 .",
    );
    expect(speakable("Water Lilies (1906)")).toBe("Water Lilies (1906)");
  });

  it("keeps ordinary punctuation and plain hyphens", () => {
    expect(speakable("It's 21 °C, 50 % humidity — lovely.")).toBe(
      "It's 21 °C, 50 % humidity — lovely.",
    );
    expect(speakable("Toulouse‑Lautrec")).toBe("Toulouse-Lautrec");
  });
});

describe("visitor memory and tours", () => {
  it("says something even when the model only wrote a stage direction", async () => {
    const model = new ScriptedModel([
      { content: "(quietly waiting for the sensors…)" },
      { content: "(quietly waiting for the sensors…)" },
    ]);
    const turn = await agentWith(model, fakeWorld().world).respond(
      newState(),
      visitor("You are talking too much."),
    );
    expect(turn.reply).toBe("Okay!");
  });

  it("remembers that the visitor wants shorter answers", async () => {
    const state = newState();
    const model = new ScriptedModel([
      { calls: [["remember_visitor", { wants_short_answers: true }]] },
      { content: "Got it, I'll keep it short." },
    ]);
    await agentWith(model, fakeWorld().world).respond(state, visitor("You talk too much."));
    expect(state.profile.brief).toBe(true);
  });

  it("remembers the audience, a liked work and a note", async () => {
    const state = newState();
    const model = new ScriptedModel([
      { calls: [["remember_visitor", { audience: "children", liked_artwork_id: BEDROOM }]] },
      { calls: [["remember_visitor", { liked_artwork_id: BEDROOM, note: "loves boats" }]] },
      { content: "Got it!" },
    ]);
    await agentWith(model, fakeWorld().world).respond(
      state,
      visitor("I'm here with my son, he loved the bedroom"),
    );
    expect(state.profile.audience).toBe("children");
    expect(state.profile.liked.map((w) => w.artworkId)).toEqual([BEDROOM]);
    expect(state.profile.notes).toEqual(["loves boats"]);
  });

  it("describes the visitor only when there is something to say", () => {
    expect(describeProfile(emptyProfile())).toBeNull();
    const text = describeProfile({
      audience: "children",
      liked: [{ artworkId: 1, title: "The Bedroom", artist: "Vincent van Gogh" }],
      notes: ["loves boats"],
      brief: true,
    });
    expect(text).toContain("talk less");
    expect(text).toContain("child");
    expect(text).toContain('"The Bedroom" by Vincent van Gogh');
    expect(text).toContain("loves boats");
  });

  it("pauses a running tour when it calls staff", async () => {
    const { world, staffCalls } = fakeWorld();
    const actions: string[] = [];
    const running = tourState({ stops: [], minutes: 0, current: 0 }, "listening");
    const tours = fakeTours({
      act: (_id, action) => {
        actions.push(action);
        return { ...running, phase: "paused" };
      },
      state: () => running,
    });
    const model = new ScriptedModel([
      { calls: [["call_staff", { reason: "visitor feels faint", urgent: true }]] },
      { content: "Help is coming." },
    ]);
    const turn = await agentWith(model, { ...world, tours }).respond(
      newState(),
      visitor("I feel faint"),
    );
    expect(staffCalls).toEqual(["visitor feels faint"]);
    expect(actions).toEqual(["pause"]);
    expect(JSON.stringify(turn.steps)).toContain('"tour_paused":true');
  });
});

describe("tourStep", () => {
  const plan = {
    stops: [
      {
        artworkId: 1,
        title: "Water Lilies",
        artist: "Claude Monet",
        exhibitId: "water-lilies",
        minutes: 1,
      },
      {
        artworkId: 2,
        title: "The Bedroom",
        artist: "Vincent van Gogh",
        exhibitId: "the-bedroom",
        minutes: 1,
      },
    ],
    minutes: 2.5,
    current: 0,
  };

  it("says in words where the tour is and what to do next", () => {
    expect(tourStep({ phase: "walking", plan }).now).toMatch(
      /^You are now walking to "Water Lilies" \(stop 1 of 2\)\. Still to come: The Bedroom\. Say only a few words/,
    );
    expect(tourStep({ phase: "listening", plan: { ...plan, current: 1 } }).now).toContain(
      "It is the last stop.",
    );
    expect(tourStep({ phase: "finished", plan }).now).toMatch(/^The tour has ended/);
  });
});

describe("moving on during a tour", () => {
  const stops = ["water-lilies", "the-bedroom"].map((exhibitId, i) => ({
    artworkId: i === 0 ? 16568 : BEDROOM,
    title: i === 0 ? "Water Lilies" : "The Bedroom",
    artist: null,
    exhibitId,
    minutes: 1,
  }));
  const at = (current: number) => tourState({ stops, minutes: 2.5, current }, "answering");
  const nextStop = (say: string): Script => [{ calls: [["next_stop", { say }]] }];

  it("does not skip ahead or name another work while still walking there", async () => {
    let moved = 0;
    const model = new ScriptedModel([
      ...nextStop("Let's head to Water Lilies."),
      { content: "The Bedroom is next, we're on our way." },
    ]);
    const { world } = fakeWorld();
    const tours = fakeTours({
      state: () => at(1),
      heading: () => "The Bedroom",
      act: () => {
        moved++;
        return at(1);
      },
    });
    const turn = await agentWith(model, { ...world, tours }).respond(
      newState(),
      visitor("Next painting please"),
    );
    expect(moved).toBe(0);
    expect(turn.reply).toBe("The Bedroom is next, we're on our way.");
  });

  it("does not end the tour through next_stop when no work is left", async () => {
    let acted = 0;
    const model = new ScriptedModel([
      ...nextStop("On we go."),
      { content: "That was the last one. Would you like to see another?" },
    ]);
    const { world } = fakeWorld();
    const tours = fakeTours({
      state: () => at(1),
      act: () => {
        acted++;
        return at(1);
      },
    });
    const turn = await agentWith(model, { ...world, tours }).respond(newState(), visitor("Next"));
    expect(acted).toBe(0);
    expect(turn.reply).toContain("last one");
  });

  it("rewrites a sentence that names the wrong destination", async () => {
    const model = new ScriptedModel([
      ...nextStop("Next up, Water Lilies."),
      { content: "Follow me to The Bedroom." },
    ]);
    const { world } = fakeWorld();
    const tours = fakeTours({ state: () => at(0), act: () => ({ ...at(1), phase: "walking" }) });
    const turn = await agentWith(model, { ...world, tours }).respond(newState(), visitor("Next"));
    expect(turn.reply).toBe("Follow me to The Bedroom.");
    expect(model.seen).toHaveLength(2);
  });

  it("tells a title that names the destination from one that does not", () => {
    const grandeJatte = "A Sunday on La Grande Jatte — 1884";
    expect(namesAnotherWork(museum, "On to A Sunday on La Grande Jatte.", grandeJatte)).toBe(false);
    expect(namesAnotherWork(museum, "On to At the Moulin Rouge.", grandeJatte)).toBe(true);
    expect(namesAnotherWork(museum, "Follow me!", grandeJatte)).toBe(false);
  });
});

describe("a sensor turn that keeps reaching for a tool", () => {
  it("gives up quickly and leaves the fallback line to the caller", async () => {
    const model = new ScriptedModel(Array.from({ length: MAX_ROUNDS }, () => ({ reject: true })));
    model.rejection = "Tool choice is none, but model called a tool";
    const turn = await agentWith(model, fakeWorld().world).respond(newState(), {
      from: "robot",
      text: "You have arrived.",
      tools: [],
    });
    expect(model.seen).toHaveLength(MAX_REJECTED_EVENT_CALLS);
    expect(turn.reply).toBe(SILENT_REPLY);
  });
});
