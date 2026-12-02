import type { RobotDevice } from "./guide/presence.ts";
import { USHER_NAME } from "./names.ts";
import { hungWorks, surname } from "./scene/works.ts";

export type PanelId = "devices" | "decisions";
export type CameraView = "ami" | "milo" | "free";

interface TopBarProps {
  robots: readonly RobotDevice[];
  robotId: string;
  onRobot: (id: string) => void;
  focus: string | null;
  onSelect: (exhibitId: string) => void;
  voice: boolean;
  voiceSupported: boolean;
  onVoice: () => void;
  usherVoice: boolean;
  onUsherVoice: () => void;
  view: CameraView;
  onView: (view: CameraView) => void;
  panel: PanelId | null;
  onPanel: (panel: PanelId) => void;
  alerts: number;
  staff: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
}

export function TopBar({
  robots,
  robotId,
  onRobot,
  focus,
  onSelect,
  voice,
  voiceSupported,
  onVoice,
  usherVoice,
  onUsherVoice,
  view,
  onView,
  panel,
  onPanel,
  alerts,
  staff,
  onSignIn,
  onSignOut,
}: TopBarProps) {
  return (
    <header className="top-bar">
      <div className="brand pill">
        <span className="brand-mark" aria-hidden="true">
          <i />
          <i />
        </span>
        <div>
          <strong>Ami</strong>
          <span>Impressionist Highlights</span>
        </div>
        <select
          value={robotId}
          aria-label="Which robot to follow"
          onChange={(event) => onRobot(event.target.value)}
        >
          {robots.map((robot) => (
            <option key={robot.id} value={robot.id}>
              {robot.id}
              {robot.connectivity === "online" ? "" : " (offline)"}
            </option>
          ))}
        </select>
      </div>
      <nav className="stops pill" aria-label="Works in this room">
        {hungWorks.map(({ exhibit, artwork, number }) => (
          <button
            key={exhibit.id}
            type="button"
            title={artwork.title}
            aria-current={exhibit.id === focus}
            onClick={() => onSelect(exhibit.id)}
          >
            <i>{number}</i>
            <span>{surname(artwork.artist)}</span>
          </button>
        ))}
      </nav>
      <div className="actions">
        <button
          type="button"
          className="pill"
          aria-pressed={voice}
          title={voice ? "Mute Ami" : "Unmute Ami"}
          disabled={!voiceSupported}
          onClick={onVoice}
        >
          {voice ? "🔊 Ami" : "🔇 Ami"}
        </button>
        <button
          type="button"
          className="pill"
          aria-pressed={usherVoice}
          title={usherVoice ? `Mute ${USHER_NAME}` : `Unmute ${USHER_NAME}`}
          onClick={onUsherVoice}
        >
          {usherVoice ? "🔊" : "🔇"} {USHER_NAME}
        </button>
        <select
          className="pill camera"
          value={view}
          aria-label="Camera view"
          onChange={(event) => onView(event.target.value as CameraView)}
        >
          <option value="ami">🎥 Follow Ami</option>
          <option value="milo">🎥 Follow {USHER_NAME}</option>
          <option value="free">🎥 Look around</option>
        </select>
        {staff ? (
          <>
            <button
              type="button"
              className="pill"
              aria-pressed={panel === "devices"}
              onClick={() => onPanel("devices")}
            >
              Sensors &amp; devices
              {alerts > 0 && <span className="badge-count">{alerts}</span>}
            </button>
            <button
              type="button"
              className="pill"
              aria-pressed={panel === "decisions"}
              onClick={() => onPanel("decisions")}
            >
              How Ami decided
            </button>
            <button type="button" className="pill" onClick={onSignOut}>
              Sign out
            </button>
          </>
        ) : (
          <button type="button" className="pill" onClick={onSignIn}>
            Staff sign in
          </button>
        )}
      </div>
    </header>
  );
}
