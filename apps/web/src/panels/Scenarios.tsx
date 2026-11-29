import type { Fault, FaultKind } from "@museum/api-contract";
import { museum } from "@museum/venue";
import { useState } from "react";
import { world } from "../data/api.ts";
import { Panel } from "../ui/parts.tsx";

const SCENARIOS: readonly { kind: FaultKind; label: string; effect: string }[] = [
  {
    kind: "hvac-failure",
    label: "Air conditioning failure",
    effect: "An immediate alarm: Milo drives to the climate unit and starts it.",
  },
  {
    kind: "sunlight",
    label: "Direct sunlight",
    effect: "The wall sensors see it at once and Milo goes to close the blinds.",
  },
  {
    kind: "touch",
    label: "Visitor touches a painting",
    effect: "Milo names the painting, rushes there and asks them not to touch it.",
  },
  {
    kind: "crowd",
    label: "Tour group of 30",
    effect: "Milo greets them, lets in as many as fit and asks the rest to come back later.",
  },
];

const FAULT_NAMES: Readonly<Record<FaultKind, string>> = {
  "hvac-failure": "Air conditioning failure",
  sunlight: "Direct sunlight",
  touch: "Touch",
  crowd: "Tour group",
};

interface ScenariosProps {
  faults: readonly Fault[];
  connected: boolean;
  visitors: number;
}

export function Scenarios({ faults, connected, visitors }: ScenariosProps) {
  const [error, setError] = useState<string | null>(null);
  const roomId = museum.rooms[0]?.id ?? "";

  const run = (action: Promise<void>) => {
    setError(null);
    action.catch(() => setError("The simulator did not accept that."));
  };

  return (
    <Panel title="Try a scenario">
      {!connected && <p className="muted">Start the world simulator to use these (npm run sim).</p>}
      <div className="scenario-buttons">
        {SCENARIOS.map((scenario) => (
          <button
            key={scenario.kind}
            type="button"
            disabled={!connected}
            onClick={() => run(world.addFault({ kind: scenario.kind, roomId }))}
          >
            <strong>{scenario.label}</strong>
            <span className="muted small">{scenario.effect}</span>
          </button>
        ))}
      </div>
      <div className="scenario-reset">
        <button
          type="button"
          disabled={!connected || visitors === 0}
          onClick={() => run(world.resetVisitors())}
        >
          Reset visitors to 0
        </button>
        <span className="muted small">
          {visitors} in the gallery or waiting. New visitors keep arriving after a reset.
        </span>
      </div>
      {faults.length > 0 && (
        <ul className="faults">
          {faults.map((fault) => (
            <li key={fault.id}>
              <span>{FAULT_NAMES[fault.kind]} is on</span>
              <button type="button" onClick={() => run(world.clearFault(fault.id))}>
                Clear
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="error">{error}</p>}
      <p className="muted small">
        Scenarios change the software twins' readings. For the Wokwi boards, use the sliders in the
        simulator.
      </p>
    </Panel>
  );
}
