import { type PointerEvent, useState } from "react";
import { round } from "../data/format.ts";
import { extent, nearest, type Sample, segments } from "./series.ts";

const WIDTH = 480;
const HEIGHT = 140;
const LEFT = 36;
const RIGHT = 8;
const TOP = 8;
const BOTTOM = 18;
const PLOT_WIDTH = WIDTH - LEFT - RIGHT;
const PLOT_HEIGHT = HEIGHT - TOP - BOTTOM;

const clock = (ts: number) =>
  new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

interface TimeChartProps {
  title: string;
  unit: string;
  data: readonly Sample[];
  safe: { low: number; high: number };
  safeLabel: string;
  fromMs: number;
  toMs: number;
  maxGapMs: number;
}

export function TimeChart({
  title,
  unit,
  data,
  safe,
  safeLabel,
  fromMs,
  toMs,
  maxGapMs,
}: TimeChartProps) {
  const [pointed, setPointed] = useState<number | null>(null);
  const values = data.map((s) => s.value);
  const [min, max] = extent(values, [safe.low, safe.high]);
  const x = (ts: number) => LEFT + ((ts - fromMs) / (toMs - fromMs)) * PLOT_WIDTH;
  const y = (value: number) => TOP + ((max - value) / (max - min)) * PLOT_HEIGHT;
  const picked = pointed === null ? undefined : nearest(data, pointed);
  const shown = picked ?? data.at(-1);
  const format = (value: number) => `${round(value)}${unit}`;

  const point = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const position = ((event.clientX - box.left) / box.width) * WIDTH;
    setPointed(fromMs + ((position - LEFT) / PLOT_WIDTH) * (toMs - fromMs));
  };

  return (
    <figure className="chart">
      <figcaption>
        <strong>{title}</strong>
        <span className="muted small">
          {shown ? `${format(shown.value)} at ${clock(shown.ts)}` : "No readings in this period"}
        </span>
      </figcaption>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="img"
        aria-label={
          values.length > 0
            ? `${title}: from ${format(Math.min(...values))} to ${format(Math.max(...values))}`
            : `${title}: no readings`
        }
        onPointerMove={point}
        onPointerLeave={() => setPointed(null)}
      >
        <rect
          className="chart-safe"
          x={LEFT}
          y={y(safe.high)}
          width={PLOT_WIDTH}
          height={y(safe.low) - y(safe.high)}
        />
        {[safe.low, safe.high].map((limit) => (
          <g key={limit}>
            <line
              className="chart-limit"
              x1={LEFT}
              x2={WIDTH - RIGHT}
              y1={y(limit)}
              y2={y(limit)}
            />
            <text x={LEFT - 6} y={y(limit) + 3} textAnchor="end">
              {limit}
            </text>
          </g>
        ))}
        <text x={LEFT} y={HEIGHT - 4}>
          {clock(fromMs)}
        </text>
        <text x={WIDTH - RIGHT} y={HEIGHT - 4} textAnchor="end">
          {clock(toMs)}
        </text>
        {segments(data, maxGapMs).map((part) => (
          <polyline
            key={part[0]?.ts}
            className="chart-line"
            points={(part.length > 1 ? part : [...part, ...part])
              .map((s) => `${x(s.ts).toFixed(1)},${y(s.value).toFixed(1)}`)
              .join(" ")}
          />
        ))}
        {picked && (
          <g>
            <line
              className="chart-cursor"
              x1={x(picked.ts)}
              x2={x(picked.ts)}
              y1={TOP}
              y2={TOP + PLOT_HEIGHT}
            />
            <circle className="chart-dot" cx={x(picked.ts)} cy={y(picked.value)} r={4} />
          </g>
        )}
      </svg>
      <span className="muted small">
        {safeLabel}
        {values.length > 0 &&
          ` · lowest ${format(Math.min(...values))} · highest ${format(Math.max(...values))}`}
      </span>
    </figure>
  );
}
