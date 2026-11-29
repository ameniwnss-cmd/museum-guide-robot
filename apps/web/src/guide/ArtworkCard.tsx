import { type Band, bandSeverity, PAINTING_LIMITS, type WorldSnapshot } from "@museum/api-contract";
import { museum, type Point } from "@museum/venue";
import { round } from "../data/format.ts";
import { artworkImage, dominantColor, type HungWork, hungWorks } from "../scene/works.ts";
import type { RoomClimate } from "./climate.ts";

const PLAN_SCALE = 6;
const STRIPE = [-22, -8, 6, 20, 34];

function FloorPlan({
  focus,
  robot,
  visitors,
}: {
  focus: string | null;
  robot: Point | null;
  visitors: WorldSnapshot["visitors"];
}) {
  const width = museum.grid.width * PLAN_SCALE;
  const height = museum.grid.height * PLAN_SCALE;
  const at = (value: number) => value * PLAN_SCALE;
  return (
    <svg className="floor-plan" viewBox={`-4 -4 ${width + 8} ${height + 8}`}>
      <title>Floor plan with the robot's live position</title>
      <rect className="plan-room" width={width} height={height} rx="4" />
      {museum.furniture.map((piece) => (
        <rect
          key={piece.id}
          className="plan-bench"
          x={at(piece.bounds.x)}
          y={at(piece.bounds.y)}
          width={at(piece.bounds.w)}
          height={at(piece.bounds.h)}
          rx="2"
        />
      ))}
      {museum.doors.map((door) => (
        <rect
          key={door.id}
          className="plan-door"
          x={at(door.at.x) - 3}
          y={height - 2}
          width={PLAN_SCALE + 6}
          height="4"
        />
      ))}
      <rect
        className="plan-bay"
        x={at(museum.dock.at.x)}
        y={at(museum.dock.at.y)}
        width={PLAN_SCALE}
        height={PLAN_SCALE}
        rx="1"
      />
      {visitors.map((visitor) => (
        <circle
          key={visitor.id}
          className="plan-visitor"
          cx={at(visitor.x)}
          cy={at(visitor.y)}
          r="1.6"
        />
      ))}
      {hungWorks.map(({ exhibit, artwork, number }) => (
        <g key={exhibit.id} className={`plan-work${exhibit.id === focus ? " active" : ""}`}>
          <title>{artwork.title}</title>
          <circle cx={at(exhibit.at.x + 0.5)} cy={at(exhibit.at.y + 0.5)} r="5.5" />
          <text x={at(exhibit.at.x + 0.5)} y={at(exhibit.at.y + 0.5) + 2.6}>
            {number}
          </text>
        </g>
      ))}
      {robot && <circle className="plan-robot" cx={at(robot.x)} cy={at(robot.y)} r="4.5" />}
    </svg>
  );
}

function Reading({
  label,
  value,
  unit,
  band,
}: {
  label: string;
  value: number | null;
  unit: string;
  band: Band;
}) {
  const severity = value === null ? "ok" : (bandSeverity(value, band) ?? "ok");
  return (
    <div className={`gauge level-${severity}`}>
      <dt>{label}</dt>
      <dd>{value === null ? "–" : `${round(value)}${unit}`}</dd>
    </div>
  );
}

interface ArtworkCardProps {
  focus: HungWork | undefined;
  climate: RoomClimate | null;
  visitorsCounted: number | null;
  robot: Point | null;
  visitors: WorldSnapshot["visitors"];
  canGuide: boolean;
  robotIsThere: boolean;
  onTakeMeThere: (work: HungWork) => void;
}

export function ArtworkCard({
  focus,
  climate,
  visitorsCounted,
  robot,
  visitors,
  canGuide,
  robotIsThere,
  onTakeMeThere,
}: ArtworkCardProps) {
  const artwork = focus?.artwork;
  const room = museum.rooms[0];
  return (
    <aside className="artwork-card">
      <div className="stripe" aria-hidden="true">
        {STRIPE.map((lightness) => (
          <span
            key={lightness}
            style={{
              background: artwork
                ? dominantColor(artwork, lightness)
                : `hsl(150 20% ${40 + lightness / 2}%)`,
            }}
          />
        ))}
      </div>
      <div className="card-body">
        {focus && artwork ? (
          <>
            <p className="eyebrow">
              Work {focus.number} of {hungWorks.length}
            </p>
            <h1 key={artwork.id}>{artwork.title}</h1>
            <p className="byline">
              <strong>{artwork.artist ?? "Unknown artist"}</strong>
              {artwork.date ? ` · ${artwork.date}` : ""}
            </p>
            <img className="card-image" src={artworkImage(artwork.id)} alt={artwork.title} />
            {artwork.shortDescription && <p className="note">{artwork.shortDescription}</p>}
            <p className="medium">{artwork.medium}</p>
            <div className="card-actions">
              <a href={artwork.url} target="_blank" rel="noreferrer">
                Museum record
              </a>
              <button
                type="button"
                disabled={!canGuide || robotIsThere}
                onClick={() => onTakeMeThere(focus)}
              >
                {robotIsThere ? "Ami is here" : "Take me there"}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="eyebrow">Simulated gallery</p>
            <h1>{room?.name}</h1>
            <p className="note">{room?.theme}</p>
          </>
        )}
        <dl className="gauges">
          <Reading
            label="Temp"
            value={climate?.temperatureC ?? null}
            unit="°C"
            band={PAINTING_LIMITS.temperature}
          />
          <Reading
            label="Humidity"
            value={climate?.humidityPct ?? null}
            unit="%"
            band={PAINTING_LIMITS.humidity}
          />
          <Reading
            label="Light"
            value={climate?.lux ?? null}
            unit=" lx"
            band={PAINTING_LIMITS.light}
          />
        </dl>
        <p className="sensor-caption">
          <span className={`pulse${climate ? "" : " off"}`} />
          {climate
            ? `Room climate, live from ${climate.sensors} wall sensor${climate.sensors === 1 ? "" : "s"}`
            : "No wall sensor is reporting"}
          {visitorsCounted !== null && ` · ${visitorsCounted} visitors`}
        </p>
        <div className="plan-row">
          <FloorPlan focus={focus?.exhibit.id ?? null} robot={robot} visitors={visitors} />
          <p>
            <span className="eyebrow">Floor plan</span>
            The orange dot is Ami and the grey dots are visitors, live. Tap a painting or a number
            at the top to read about it.
          </p>
        </div>
      </div>
    </aside>
  );
}
