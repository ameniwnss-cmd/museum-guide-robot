import type { DeviceView, TourState } from "@museum/api-contract";
import type { Face } from "../scene/face.ts";
import { placeName } from "./turn.ts";
import type { Busy } from "./useGuide.ts";
import type { ListenerState } from "./voice.ts";

export type RobotDevice = Extract<DeviceView, { kind: "robot" }>;

export interface Mood {
  readonly robot: RobotDevice | undefined;
  readonly tour: TourState | undefined;
  readonly listening: ListenerState;
  readonly busy: Busy;
  readonly speaking: boolean;
  readonly failed: boolean;
}

export function faceOf({ robot, tour, listening, busy, speaking, failed }: Mood): Face {
  if (robot?.connectivity !== "online") return "offline";
  const state = robot.telemetry?.state;
  if (state === "emergency-stop" || state === "fault") return "alarm";
  if (listening === "hearing") return "listening";
  if (busy !== "idle") return "thinking";
  if (speaking) return "speaking";
  if (failed) return "sad";
  if (tour?.phase === "listening") return "listening";
  if (state === "charging") return "asleep";
  return state === "guiding" ? "happy" : "neutral";
}

export function tourCaption(tour: TourState, now: number): string {
  const stop = tour.plan.stops[tour.plan.current];
  const seconds =
    tour.phaseEndsMs === null ? null : Math.max(0, Math.ceil((tour.phaseEndsMs - now) / 1000));
  switch (tour.phase) {
    case "walking":
      return `Walking to ${stop?.title ?? "the next work"}`;
    case "presenting":
      return `Presenting ${stop?.title ?? "this work"}`;
    case "listening":
      return seconds === null
        ? "Your turn: ask a question or tap Continue"
        : `Your turn: ask a question, or I'll move on in ${seconds} s`;
    case "answering":
      return "Answering your question";
    case "paused":
      return "Tour paused";
    case "waiting":
      return `On hold: ${tour.problem ?? "I can't move"}`;
    case "finished":
      return tour.problem ? `Tour ended: ${tour.problem}` : "Tour finished";
  }
}

export function statusCaption(mood: Mood, now: number): string {
  if (mood.robot?.connectivity !== "online") return "Robot offline";
  const state = mood.robot.telemetry?.state;
  if (state === "emergency-stop") return "Emergency stop pressed";
  if (mood.listening === "hearing") return "Listening to you";
  if (mood.listening === "starting") return "Turning on the microphone";
  if (mood.busy === "transcribing") return "Working out what you said";
  if (mood.busy === "looking") return "Looking at your photo";
  if (mood.busy === "thinking") return "Thinking";
  if (mood.busy === "planning") return "Choosing the works for your tour";
  if (mood.tour && mood.tour.phase !== "finished") return tourCaption(mood.tour, now);
  const idle =
    state === "moving"
      ? "On the way"
      : state === "paused"
        ? "Stopped"
        : state === "charging"
          ? "Resting in the robot bay"
          : `Ready · ${placeName(mood.robot.place)}`;
  return mood.listening === "listening" ? `${idle} · just talk to me` : idle;
}
