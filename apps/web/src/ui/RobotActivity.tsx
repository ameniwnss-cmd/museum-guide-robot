import type { CommandRecord } from "@museum/api-contract";
import { placeName } from "../guide/turn.ts";

const SHOWN = 8;

export function describeCommand(command: CommandRecord): string {
  const payload = command.payload as Record<string, unknown>;
  switch (command.action) {
    case "move-to":
      return `Drive to ${placeName(String(payload.target))}`;
    case "dock":
      return "Drive back to the dock";
    case "stop":
      return "Stop the wheels";
    case "resume":
      return "Start driving again";
    case "set-expression":
      return `Show a ${String(payload.expression)} face`;
    case "set-light":
      return `Status ring: ${String(payload.mode)}`;
    case "chime":
      return `Play the ${String(payload.pattern)} chime`;
    case "set-speed":
      return `Walk at ${String(payload.metresPerSecond)} m/s`;
    default:
      return command.action;
  }
}

export function describeStatus(command: CommandRecord): string {
  const moving = command.action === "move-to" || command.action === "dock";
  switch (command.status) {
    case "sent":
      return "sent, waiting for the robot";
    case "accepted":
      return moving ? "accepted, on its way" : "accepted";
    case "done":
      return moving ? "arrived" : "done";
    case "rejected":
      return `refused${command.detail ? `: ${command.detail}` : ""}`;
    case "failed":
      return `failed${command.detail ? `: ${command.detail}` : ""}`;
    case "timeout":
      return "no answer from the robot";
  }
}

const time = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function RobotActivity({ commands }: { commands: readonly CommandRecord[] }) {
  const shown = commands.slice(0, SHOWN);
  return (
    <section className="panel activity">
      <header className="panel-header">
        <h2>Robot activity</h2>
      </header>
      <p className="muted small">
        Commands the backend sends to the robot over MQTT, and what the robot reports back.
      </p>
      {shown.length === 0 ? (
        <p className="muted">Nothing sent yet.</p>
      ) : (
        <ul className="activity-list">
          {shown.map((command) => (
            <li key={command.commandId}>
              <span className="muted small">{time(command.issuedMs)}</span>
              <span>{describeCommand(command)}</span>
              <span className={`status-${command.status} small`}>{describeStatus(command)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
