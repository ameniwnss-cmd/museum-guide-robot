import type { TraceStep } from "@museum/api-contract";

export interface SequencedStep {
  seq: number;
  step: TraceStep;
}

export interface Turn {
  number: number;
  kind: "question" | "tour";
  steps: SequencedStep[];
}

const isRobotInitiated = (step: TraceStep) => step.type === "robot" || step.type === "tour";
const isAnswered = (turn: Turn) =>
  turn.steps.some(({ step }) => step.type === "reply" || step.type === "error");

export function splitTurns(steps: readonly TraceStep[]): Turn[] {
  const turns: Turn[] = [];
  let questions = 0;
  steps.forEach((step, seq) => {
    const current = turns.at(-1);
    const startsQuestion = step.type === "visitor";
    const startsTour =
      isRobotInitiated(step) && (!current || (current.kind === "question" && isAnswered(current)));
    if (startsQuestion || startsTour || !current) {
      const kind = startsQuestion ? "question" : isRobotInitiated(step) ? "tour" : "question";
      if (kind === "question") questions++;
      turns.push({ number: kind === "question" ? questions : 0, kind, steps: [] });
    }
    turns.at(-1)?.steps.push({ seq, step });
  });
  return turns;
}

export function turnTotals(turn: Turn) {
  let modelMs = 0;
  let toolMs = 0;
  let tokens = 0;
  let calls = 0;
  for (const { step } of turn.steps) {
    if (step.type === "model") {
      modelMs += step.ms;
      tokens += step.promptTokens + step.completionTokens;
      calls++;
    }
    if (step.type === "tool") toolMs += step.ms;
  }
  return { modelMs, toolMs, tokens, calls };
}
