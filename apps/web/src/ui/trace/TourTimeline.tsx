import type { TraceStep } from "@museum/api-contract";

const WIDTH = 1000;
const LABEL = 132;
const LANE = 34;
const TOP = 8;
const AXIS = 22;

const LANES = [
  { id: "visitor", label: "Visitor", hint: "what the visitor said" },
  { id: "ai", label: "AI agent", hint: "model calls and tools" },
  { id: "speech", label: "Robot speaks", hint: "lines the robot said on its own" },
  { id: "device", label: "Robot (MQTT)", hint: "moves, arrivals and tour steps" },
] as const;

type LaneId = (typeof LANES)[number]["id"];

interface Mark {
  seq: number;
  lane: LaneId;
  atMs: number;
  endMs: number | null;
  kind: string;
  title: string;
}

const short = (text: string, max = 90) => (text.length > max ? `${text.slice(0, max)}…` : text);

function marksOf(steps: readonly TraceStep[]): Mark[] {
  return steps.flatMap((step, seq): Mark[] => {
    switch (step.type) {
      case "visitor":
        return [
          {
            seq,
            lane: "visitor",
            atMs: step.atMs,
            endMs: null,
            kind: "visitor",
            title: `Visitor: ${step.text}`,
          },
        ];
      case "model":
        return [
          {
            seq,
            lane: "ai",
            atMs: step.atMs,
            endMs: step.atMs + step.ms,
            kind: "model",
            title: `${step.model}, ${(step.ms / 1000).toFixed(1)} s${step.toolCalls.length ? `, decides to call ${step.toolCalls.map((c) => c.name).join(", ")}` : ""}`,
          },
        ];
      case "tool":
        return [
          {
            seq,
            lane: "ai",
            atMs: step.atMs,
            endMs: null,
            kind: step.ok ? "tool" : "failed",
            title: `Tool ${step.name}${step.ok ? "" : " (failed)"}`,
          },
        ];
      case "reply":
        return [
          {
            seq,
            lane: "ai",
            atMs: step.atMs,
            endMs: null,
            kind: "reply",
            title: `Answer: ${short(step.text)}`,
          },
        ];
      case "robot":
        return [
          {
            seq,
            lane: "speech",
            atMs: step.atMs,
            endMs: null,
            kind: step.kind,
            title: `${step.kind}: ${short(step.text)}`,
          },
        ];
      case "tour":
        return [
          {
            seq,
            lane: "device",
            atMs: step.atMs,
            endMs: null,
            kind: step.event,
            title: `${step.event}${step.detail ? `: ${step.detail}` : ""}`,
          },
        ];
      default:
        return [];
    }
  });
}

const COLORS: Record<string, string> = {
  visitor: "#1f6feb",
  model: "var(--info)",
  tool: "var(--ok)",
  failed: "var(--critical)",
  reply: "var(--accent)",
  presentation: "var(--accent)",
  resume: "var(--accent)",
  welcome: "#d2a8ff",
  transition: "#d2a8ff",
  goodbye: "#d2a8ff",
  notice: "var(--warning)",
  arrived: "var(--ok)",
  moving: "var(--muted)",
  waiting: "var(--warning)",
  paused: "var(--warning)",
  held: "var(--warning)",
  interrupted: "var(--warning)",
};

export function hasTour(steps: readonly TraceStep[]): boolean {
  return steps.some((step) => step.type === "tour");
}

export function TourTimeline({ steps }: { steps: readonly TraceStep[] }) {
  const marks = marksOf(steps);
  if (marks.length === 0) return null;
  const start = Math.min(...marks.map((m) => m.atMs));
  const end = Math.max(...marks.map((m) => m.endMs ?? m.atMs));
  const span = Math.max(1000, end - start);
  const x = (ms: number) => LABEL + ((ms - start) / span) * (WIDTH - LABEL - 12);
  const y = (lane: LaneId) => TOP + LANES.findIndex((l) => l.id === lane) * LANE + LANE / 2;
  const height = TOP + LANES.length * LANE + AXIS;
  const tickEvery = [5, 10, 15, 30, 60, 120, 300].find((s) => span / 1000 / s <= 8) ?? 600;
  const ticks = Array.from(
    { length: Math.floor(span / 1000 / tickEvery) + 1 },
    (_, i) => i * tickEvery,
  );

  return (
    <figure className="tour-timeline">
      <svg viewBox={`0 0 ${WIDTH} ${height}`} role="img" aria-label="Timeline of the tour">
        {LANES.map((lane, i) => (
          <g key={lane.id}>
            <rect
              x={0}
              y={TOP + i * LANE}
              width={WIDTH}
              height={LANE}
              fill={i % 2 === 0 ? "rgba(255,255,255,0.025)" : "transparent"}
            />
            <text x={8} y={y(lane.id) + 4} className="lane-label">
              {lane.label}
              <title>{lane.hint}</title>
            </text>
          </g>
        ))}
        {ticks.map((seconds) => (
          <g key={seconds}>
            <line
              x1={x(start + seconds * 1000)}
              x2={x(start + seconds * 1000)}
              y1={TOP}
              y2={TOP + LANES.length * LANE}
              stroke="rgba(255,255,255,0.06)"
            />
            <text x={x(start + seconds * 1000)} y={height - 6} className="tick" textAnchor="middle">
              {seconds} s
            </text>
          </g>
        ))}
        {marks.map((mark) => {
          const color = COLORS[mark.kind] ?? "var(--muted)";
          const cy = y(mark.lane);
          if (mark.endMs !== null) {
            const left = x(mark.atMs);
            return (
              <rect
                key={mark.seq}
                x={left}
                y={cy - 6}
                width={Math.max(3, x(mark.endMs) - left)}
                height={12}
                rx={3}
                fill={color}
                opacity={0.85}
              >
                <title>{mark.title}</title>
              </rect>
            );
          }
          if (mark.lane === "device") {
            const cx = x(mark.atMs);
            return (
              <path
                key={mark.seq}
                d={`M ${cx} ${cy - 7} L ${cx + 7} ${cy} L ${cx} ${cy + 7} L ${cx - 7} ${cy} Z`}
                fill={color}
              >
                <title>{mark.title}</title>
              </path>
            );
          }
          return (
            <circle
              key={mark.seq}
              cx={x(mark.atMs)}
              cy={cy}
              r={mark.lane === "speech" ? 6 : 5}
              fill={color}
            >
              <title>{mark.title}</title>
            </circle>
          );
        })}
      </svg>
      <figcaption className="muted small">
        Hover any mark for details. Robot speech in blue is a presentation, purple is the robot
        guiding the way, amber is a hold or interruption; green diamonds are arrivals the robot
        reported over MQTT.
      </figcaption>
    </figure>
  );
}
