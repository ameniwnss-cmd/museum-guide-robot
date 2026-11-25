import type { AlertSeverity, Connectivity } from "@museum/api-contract";
import type { ReactNode } from "react";

export function Panel({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="panel">
      <header className="panel-header">
        <h2>{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

const CONNECTIVITY_LABEL: Record<Connectivity, string> = {
  online: "Online",
  offline: "Offline",
  "never-seen": "Not started",
};

export function ConnectivityBadge({ connectivity }: { connectivity: Connectivity }) {
  return (
    <span className={`badge connectivity-${connectivity}`}>{CONNECTIVITY_LABEL[connectivity]}</span>
  );
}

export function SeverityBadge({ severity }: { severity: AlertSeverity }) {
  return <span className={`badge severity-${severity}`}>{severity}</span>;
}

export function Meter({
  value,
  max,
  tone,
  label,
}: {
  value: number;
  max: number;
  tone: "ok" | "warning" | "critical";
  label: string;
}) {
  const percent = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div className="meter" aria-hidden="true" title={label}>
      <div className={`meter-fill tone-${tone}`} style={{ width: `${percent}%` }} />
    </div>
  );
}

const WIDTH = 120;
const HEIGHT = 32;

export function Sparkline({ values, label }: { values: readonly number[]; label: string }) {
  if (values.length < 2) return <svg className="sparkline" role="img" aria-label={label} />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const points = values
    .map((value, i) => {
      const x = (i / (values.length - 1)) * WIDTH;
      const y = HEIGHT - 2 - ((value - min) / span) * (HEIGHT - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg
      className="sparkline"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  );
}
