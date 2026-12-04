import { capacityFor, type DeviceView, PAINTING_LIMITS } from "@museum/api-contract";
import { museum } from "@museum/venue";
import { useState } from "react";
import { useHistory } from "../data/hooks.ts";
import { deviceName } from "../names.ts";
import { samples } from "./series.ts";
import { TimeChart } from "./TimeChart.tsx";

type SensorNode = Extract<DeviceView, { kind: "artwork" | "room" }>;

const RANGES = [
  { minutes: 15, label: "Last 15 minutes" },
  { minutes: 60, label: "Last hour" },
  { minutes: 360, label: "Last 6 hours" },
  { minutes: 1440, label: "Last 24 hours" },
];
const REFRESH_MS = 10_000;
const MIN_GAP_MS = 30_000;
const POINTS = 300;

const PAINTING_CHARTS = [
  { key: "temperatureC", title: "Temperature", unit: " °C", safe: PAINTING_LIMITS.temperature },
  { key: "humidityPct", title: "Humidity", unit: " %", safe: PAINTING_LIMITS.humidity },
  { key: "lux", title: "Light", unit: " lx", safe: PAINTING_LIMITS.light },
];

function chartsFor(node: SensorNode) {
  if (node.kind === "artwork") {
    return PAINTING_CHARTS.map((chart) => ({
      ...chart,
      safeLabel: `Safe: ${chart.safe.low} to ${chart.safe.high}${chart.unit}`,
    }));
  }
  const room = museum.rooms.find((r) => r.id === node.roomId);
  const capacity = capacityFor(node, room?.capacity ?? 0);
  return [
    {
      key: "visitors",
      title: "Visitors",
      unit: "",
      safe: { low: 0, high: capacity },
      safeLabel: `Room holds ${capacity}`,
    },
  ];
}

function Charts({ node, minutes, now }: { node: SensorNode; minutes: number; now: number }) {
  const history = useHistory(node.id, minutes, REFRESH_MS);
  const fromMs = now - minutes * 60_000;
  const maxGapMs = Math.max(MIN_GAP_MS, ((minutes * 60_000) / POINTS) * 3);

  return chartsFor(node).map(({ key, ...chart }) => (
    <TimeChart
      key={key}
      {...chart}
      data={samples(history, key, fromMs)}
      fromMs={fromMs}
      toMs={now}
      maxGapMs={maxGapMs}
    />
  ));
}

export function HistoryGraphs({ devices, now }: { devices: readonly DeviceView[]; now: number }) {
  const nodes = devices.flatMap((d) => (d.kind === "robot" ? [] : [d]));
  const [chosen, setChosen] = useState<string | null>(null);
  const [minutes, setMinutes] = useState(15);
  const node =
    nodes.find((n) => n.id === chosen) ??
    nodes.find((n) => n.kind === "artwork" && n.connectivity === "online") ??
    nodes[0];

  if (!node) return <p className="muted small">No sensor boards yet.</p>;

  return (
    <>
      <div className="chart-filters">
        <select
          aria-label="Sensor board"
          value={node.id}
          onChange={(e) => setChosen(e.target.value)}
        >
          {nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {deviceName(n.id)} ({n.id})
            </option>
          ))}
        </select>
        <select
          aria-label="Time range"
          value={minutes}
          onChange={(e) => setMinutes(Number(e.target.value))}
        >
          {RANGES.map((range) => (
            <option key={range.minutes} value={range.minutes}>
              {range.label}
            </option>
          ))}
        </select>
      </div>
      <Charts key={`${node.id}-${minutes}`} node={node} minutes={minutes} now={now} />
    </>
  );
}
