import type { ConversationDetail, ConversationSummary, TraceStep } from "@museum/api-contract";
import { useEffect, useState } from "react";
import { api } from "../../data/api.ts";
import { deviceName } from "../../names.ts";
import { type StoryLine, storyOf, type Teller } from "./story.ts";
import { hasTour, TourTimeline } from "./TourTimeline.tsx";
import { splitTurns, type Turn, turnTotals } from "./turns.ts";

const LIST_LIMIT = 50;
const REFRESH_MS = 2500;

const hasContent = (item: ConversationSummary) => item.turns > 0 || item.robotLines > 0;

const time = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const duration = (ms: number) =>
  ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;

function Json({ value }: { value: unknown }) {
  return <pre className="json">{JSON.stringify(value, null, 2)}</pre>;
}

function Step({ step }: { step: TraceStep }) {
  switch (step.type) {
    case "visitor":
      return (
        <div className="trace-step visitor">
          <span className="trace-label">Visitor</span>
          <p>{step.text}</p>
        </div>
      );
    case "model":
      return (
        <div className="trace-step model">
          <span className="trace-label">
            Model · {step.model} · {duration(step.ms)} · {step.promptTokens} in /{" "}
            {step.completionTokens} out
          </span>
          {step.reasoning && <p className="reasoning">{step.reasoning}</p>}
          {step.toolCalls.length > 0 && (
            <p className="muted">
              Decides to call {step.toolCalls.map((call) => call.name).join(", ")}
            </p>
          )}
        </div>
      );
    case "tool":
      return (
        <div className={`trace-step tool ${step.ok ? "ok" : "failed"}`}>
          <span className="trace-label">
            Tool · {step.name} · {duration(step.ms)} · {step.ok ? "ok" : "failed"}
          </span>
          <Json value={step.arguments} />
          <details>
            <summary>Result</summary>
            <Json value={step.result} />
          </details>
        </div>
      );
    case "reply":
      return (
        <div className="trace-step reply">
          <span className="trace-label">Robot</span>
          <p>{step.text}</p>
        </div>
      );
    case "error":
      return (
        <div className="trace-step error">
          <span className="trace-label">Error</span>
          <p>{step.message}</p>
        </div>
      );
    case "robot":
      return (
        <div className={`trace-step robot-line ${step.kind}`}>
          <span className="trace-label">Robot says · {step.kind}</span>
          <p>{step.text}</p>
        </div>
      );
    case "tour":
      return (
        <div className="trace-step tour-event">
          <span className="trace-label">
            {time(step.atMs)} · Tour {step.event}
            {step.detail ? `: ${step.detail}` : ""}
          </span>
        </div>
      );
  }
}

const TELLERS: Readonly<Record<Teller, string>> = {
  visitor: "Visitor",
  ami: "Ami said",
  action: "Ami did",
  problem: "Problem",
};

function Story({ lines }: { lines: readonly StoryLine[] }) {
  return (
    <ol className="story">
      {lines.map((line, i) => (
        <li key={line.seq} className={`story-${line.teller}`}>
          {lines[i - 1]?.teller !== line.teller && (
            <span className="story-teller">{TELLERS[line.teller]}</span>
          )}
          <p>{line.text}</p>
        </li>
      ))}
    </ol>
  );
}

function TurnCard({ turn }: { turn: Turn }) {
  const totals = turnTotals(turn);
  const first = turn.steps[0]?.step.atMs;
  return (
    <article className="turn">
      <header className="turn-header">
        <h3>{turn.kind === "tour" ? "Guided tour" : `Question ${turn.number}`}</h3>
        {first !== undefined && <span className="muted small">{time(first)}</span>}
      </header>
      <Story lines={storyOf(turn.steps)} />
      <details className="turn-details">
        <summary>Details</summary>
        <p className="muted small">
          {totals.calls} model calls · {totals.tokens} tokens · model {duration(totals.modelMs)} ·
          tools {duration(totals.toolMs)}
        </p>
        {turn.steps.map(({ seq, step }) => (
          <Step key={seq} step={step} />
        ))}
      </details>
    </article>
  );
}

export function DecisionLog({ current }: { current: string | null }) {
  const [list, setList] = useState<ConversationSummary[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [detail, setDetail] = useState<ConversationDetail | null>(null);
  const selected = picked ?? current;

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api
        .conversations(LIST_LIMIT)
        .then((items) => {
          if (!cancelled) setList(items.filter(hasContent));
        })
        .catch(() => {});
      if (!selected) return;
      api
        .conversation(selected)
        .then((result) => {
          if (!cancelled) setDetail(result);
        })
        .catch(() => {});
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [selected]);

  const shown = detail && detail.id === selected ? detail : null;

  return (
    <div className="decision-log">
      <label className="field">
        <span className="muted small">Conversation</span>
        <select value={picked ?? ""} onChange={(event) => setPicked(event.target.value || null)}>
          <option value="">The one happening now</option>
          {list.map((item) => (
            <option key={item.id} value={item.id}>
              {time(item.startedMs)} · {deviceName(item.robotId)} ·{" "}
              {item.firstQuestion ?? "Guided tour"}
            </option>
          ))}
        </select>
      </label>
      {!shown || shown.steps.length === 0 ? (
        <p className="muted">
          Nothing to show yet. Ask Ami a question or start a tour, and every model call, tool call
          and robot message appears here.
        </p>
      ) : (
        <>
          {splitTurns(shown.steps)
            .reverse()
            .map((turn) => (
              <TurnCard key={`${shown.id}-${turn.steps[0]?.seq ?? 0}`} turn={turn} />
            ))}
          {hasTour(shown.steps) && (
            <details className="timeline-fold">
              <summary>Tour timeline</summary>
              <TourTimeline steps={shown.steps} />
            </details>
          )}
        </>
      )}
    </div>
  );
}
