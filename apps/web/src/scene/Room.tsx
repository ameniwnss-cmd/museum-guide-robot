import { museum, type Side } from "@museum/venue";
import { useFrame } from "@react-three/fiber";
import { memo, useMemo, useRef } from "react";
import * as THREE from "three";
import { ROOM, toWorld, type Vec3, wallFrame } from "./layout.ts";
import { glowTexture, parquetTexture, plasterTexture, signTexture } from "./textures.ts";

export interface RoomEffects {
  readonly doorOpen: boolean;
  readonly queue: number;
  readonly climateUnit: boolean;
  readonly blinds: boolean;
  readonly sunlight: boolean;
}

const QUEUE_SHOWN = 8;
const CORRIDOR = { width: 3, depth: 7 };
const COATS = ["#8c9bb5", "#b58c8c", "#9cae8f", "#c2a878", "#8f8ba8", "#6f93a0"];
const UNIT_AT: Vec3 = [ROOM.width / 2 - 0.45, 0, -3];
const QUEUE_SPOTS = Array.from({ length: QUEUE_SHOWN }, (_, i) => ({
  x: i % 2 === 0 ? -0.35 : 0.35,
  z: CORRIDOR.depth / 2 - 0.9 - i * 0.7,
  coat: COATS[i % COATS.length] ?? "#8c9bb5",
}));
const SLATS = Array.from({ length: 16 }, (_, i) => -7.5 + i);

const MOLDING = { color: "#e8dcc6", roughness: 0.6 };
const DOOR = { width: 1.7, height: 2.9 };

const WALLS: readonly { side: Side; position: Vec3; rotation: number; length: number }[] = [
  { side: "w", position: [-ROOM.width / 2, 0, 0], rotation: Math.PI / 2, length: ROOM.depth },
  { side: "e", position: [ROOM.width / 2, 0, 0], rotation: -Math.PI / 2, length: ROOM.depth },
  { side: "n", position: [0, 0, -ROOM.depth / 2], rotation: 0, length: ROOM.width },
  { side: "s", position: [0, 0, ROOM.depth / 2], rotation: Math.PI, length: ROOM.width },
];

function Walls() {
  const plaster = useMemo(
    () => ({ long: plasterTexture("#4c6b5c", 9), short: plasterTexture("#4c6b5c", 6) }),
    [],
  );
  return WALLS.map((wall) => (
    <group key={wall.side} position={wall.position} rotation-y={wall.rotation}>
      <mesh position={[0, ROOM.height / 2, 0]}>
        <planeGeometry args={[wall.length, ROOM.height]} />
        <meshStandardMaterial
          map={wall.length === ROOM.depth ? plaster.long : plaster.short}
          roughness={0.92}
        />
      </mesh>
      <mesh position={[0, 0.5, 0.02]}>
        <boxGeometry args={[wall.length, 1, 0.04]} />
        <meshStandardMaterial color="#2f4a40" roughness={0.7} />
      </mesh>
      <mesh position={[0, 1.02, 0.05]}>
        <boxGeometry args={[wall.length, 0.06, 0.08]} />
        <meshStandardMaterial {...MOLDING} />
      </mesh>
      <mesh position={[0, 0.08, 0.06]}>
        <boxGeometry args={[wall.length, 0.16, 0.1]} />
        <meshStandardMaterial color="#1b2b25" />
      </mesh>
      <mesh position={[0, ROOM.height - 0.18, 0.08]}>
        <boxGeometry args={[wall.length, 0.36, 0.16]} />
        <meshStandardMaterial {...MOLDING} />
      </mesh>
    </group>
  ));
}

function Ceiling() {
  return (
    <group>
      <mesh rotation-x={Math.PI / 2} position={[0, ROOM.height, 0]}>
        <planeGeometry args={[ROOM.width, ROOM.depth]} />
        <meshStandardMaterial color="#efe7da" roughness={0.9} />
      </mesh>
      <mesh rotation-x={Math.PI / 2} position={[0, ROOM.height - 0.01, 0]}>
        <planeGeometry args={[5, 16]} />
        <meshBasicMaterial color="#fff4e2" toneMapped={false} />
      </mesh>
      {[-6, -2, 2, 6].map((z) => (
        <mesh key={z} position={[0, ROOM.height - 0.08, z]}>
          <boxGeometry args={[5.2, 0.16, 0.12]} />
          <meshStandardMaterial {...MOLDING} />
        </mesh>
      ))}
    </group>
  );
}

function Benches() {
  return museum.furniture.map((piece) => {
    const { x, y, w, h } = piece.bounds;
    const [cx, , cz] = toWorld({ x: x + w / 2, y: y + h / 2 });
    return (
      <group key={piece.id} position={[cx, 0, cz]}>
        <mesh position={[0, 0.45, 0]}>
          <boxGeometry args={[w - 0.6, 0.12, h - 0.3]} />
          <meshStandardMaterial color="#7a2e2a" roughness={0.85} />
        </mesh>
        {[-1, 1].map((side) => (
          <mesh key={side} position={[side * (w / 2 - 0.6), 0.2, 0]}>
            <boxGeometry args={[0.1, 0.4, h - 0.4]} />
            <meshStandardMaterial color="#2b2018" metalness={0.4} roughness={0.4} />
          </mesh>
        ))}
      </group>
    );
  });
}

function RobotBay() {
  const [x, , z] = toWorld({ x: museum.dock.at.x + 0.5, y: museum.dock.at.y + 0.5 });
  const sign = useMemo(() => signTexture("Robot bay", "GUIDE ROBOT · CHARGE AND SYNC"), []);
  const wall = wallFrame("n", { x: museum.dock.at.x, y: 0 }, 2.5);
  return (
    <group>
      <group position={[x, 0.01, z]}>
        <mesh rotation-x={-Math.PI / 2}>
          <circleGeometry args={[0.85, 48]} />
          <meshStandardMaterial color="#1f1b18" roughness={0.4} metalness={0.5} />
        </mesh>
        <mesh rotation-x={-Math.PI / 2} position={[0, 0.005, 0]}>
          <ringGeometry args={[0.66, 0.74, 48]} />
          <meshBasicMaterial color="#e07a5f" toneMapped={false} />
        </mesh>
      </group>
      <mesh position={[wall.position[0], wall.position[1], wall.position[2] + 0.1]}>
        <planeGeometry args={[1.9, 0.83]} />
        <meshStandardMaterial map={sign} roughness={0.8} />
      </mesh>
    </group>
  );
}

function Entrance({ open, queue }: { open: boolean; queue: number }) {
  const sign = useMemo(
    () =>
      queue > 0
        ? signTexture("Room full", `${queue} WAITING · PLEASE COME BACK LATER`)
        : signTexture("Entrance", "TO THE REST OF THE MUSEUM"),
    [queue],
  );
  const showOutside = open || queue > 0;
  return museum.doors.map((door) => {
    const frame = wallFrame(door.side, door.at, 0);
    return (
      <group
        key={door.id}
        position={[frame.position[0], 0, frame.position[2]]}
        rotation-y={frame.rotationY}
      >
        {showOutside ? (
          <group position={[0, 0, -CORRIDOR.depth / 2]}>
            <mesh rotation-x={-Math.PI / 2}>
              <planeGeometry args={[CORRIDOR.width, CORRIDOR.depth]} />
              <meshStandardMaterial color="#6b5a48" roughness={0.8} />
            </mesh>
            <mesh position={[0, DOOR.height / 2, -CORRIDOR.depth / 2]}>
              <planeGeometry args={[CORRIDOR.width, DOOR.height + 1]} />
              <meshStandardMaterial color="#3b4a44" />
            </mesh>
            {QUEUE_SPOTS.slice(0, queue).map((spot) => (
              <group key={`${spot.x},${spot.z}`} position={[spot.x, 0, spot.z]}>
                <mesh position={[0, 0.6, 0]}>
                  <capsuleGeometry args={[0.2, 0.72, 4, 12]} />
                  <meshStandardMaterial color={spot.coat} roughness={0.85} />
                </mesh>
                <mesh position={[0, 1.32, 0]}>
                  <sphereGeometry args={[0.16, 16, 12]} />
                  <meshStandardMaterial color="#d8b49a" roughness={0.8} />
                </mesh>
              </group>
            ))}
          </group>
        ) : (
          [-1, 1].map((side) => (
            <mesh key={side} position={[(side * DOOR.width) / 4, DOOR.height / 2, 0.12]}>
              <boxGeometry args={[DOOR.width / 2 - 0.04, DOOR.height - 0.06, 0.05]} />
              <meshStandardMaterial color="#4a2f20" roughness={0.6} />
            </mesh>
          ))
        )}
        {[-1, 1].map((side) => (
          <mesh key={side} position={[side * (DOOR.width / 2 + 0.07), DOOR.height / 2, 0.1]}>
            <boxGeometry args={[0.14, DOOR.height, 0.14]} />
            <meshStandardMaterial {...MOLDING} />
          </mesh>
        ))}
        <mesh position={[0, DOOR.height + 0.07, 0.1]}>
          <boxGeometry args={[DOOR.width + 0.28, 0.14, 0.14]} />
          <meshStandardMaterial {...MOLDING} />
        </mesh>
        <mesh position={[0, DOOR.height + 0.55, 0.1]}>
          <planeGeometry args={[1.4, 0.61]} />
          <meshStandardMaterial
            map={sign}
            roughness={0.8}
            emissive={queue > 0 ? "#ff6b5e" : "#000000"}
            emissiveIntensity={queue > 0 ? 0.25 : 0}
          />
        </mesh>
      </group>
    );
  });
}

function ClimateUnit({ on }: { on: boolean }) {
  const fan = useRef<THREE.Group>(null);
  useFrame((_, delta) => {
    if (on && fan.current) fan.current.rotation.z += Math.min(delta, 0.05) * 14;
  });
  const sign = useMemo(() => signTexture("Climate unit", on ? "RUNNING" : "STANDBY"), [on]);
  return (
    <group position={UNIT_AT} rotation-y={-Math.PI / 2}>
      <mesh position={[0, 0.6, 0]}>
        <boxGeometry args={[0.7, 1.2, 0.45]} />
        <meshStandardMaterial color="#e6e8ea" roughness={0.4} metalness={0.2} />
      </mesh>
      <mesh position={[0, 0.72, 0.23]}>
        <circleGeometry args={[0.24, 32]} />
        <meshStandardMaterial color="#2a3036" />
      </mesh>
      <group ref={fan} position={[0, 0.72, 0.235]}>
        {[0, 1, 2, 3].map((blade) => (
          <mesh key={blade} rotation-z={(blade * Math.PI) / 2}>
            <boxGeometry args={[0.06, 0.4, 0.01]} />
            <meshStandardMaterial color="#9aa4ad" />
          </mesh>
        ))}
      </group>
      <mesh position={[0, 1.08, 0.23]}>
        <planeGeometry args={[0.5, 0.22]} />
        <meshStandardMaterial map={sign} />
      </mesh>
      <mesh position={[0.26, 0.38, 0.23]}>
        <circleGeometry args={[0.035, 16]} />
        <meshBasicMaterial color={on ? "#4fc3ff" : "#3a3f44"} toneMapped={false} />
      </mesh>
      {on && (
        <mesh position={[0, 0.72, 0.9]} rotation-x={-Math.PI / 2}>
          <planeGeometry args={[0.6, 1.2]} />
          <meshBasicMaterial
            color="#9fdcff"
            transparent
            opacity={0.18}
            depthWrite={false}
            blending={THREE.AdditiveBlending}
          />
        </mesh>
      )}
    </group>
  );
}

function Skylight({ sunlight, blinds }: { sunlight: boolean; blinds: boolean }) {
  const patch = useMemo(() => glowTexture("rgba(255,214,140,0.75)", "rgba(255,214,140,0)"), []);
  const beam = sunlight && !blinds;
  return (
    <group>
      {blinds &&
        SLATS.map((z) => (
          <mesh key={z} position={[0, ROOM.height - 0.12, z]}>
            <boxGeometry args={[5.1, 0.04, 0.9]} />
            <meshStandardMaterial color="#5a5148" roughness={0.9} />
          </mesh>
        ))}
      {beam && (
        <>
          <mesh position={[1.6, ROOM.height / 2, 0]} rotation-z={-0.35}>
            <boxGeometry args={[2.6, ROOM.height + 1.2, 9]} />
            <meshBasicMaterial
              color="#ffd98a"
              transparent
              opacity={0.12}
              depthWrite={false}
              blending={THREE.AdditiveBlending}
            />
          </mesh>
          <mesh position={[3.2, 0.02, 0]} rotation-x={-Math.PI / 2}>
            <planeGeometry args={[5, 11]} />
            <meshBasicMaterial
              map={patch}
              transparent
              depthWrite={false}
              blending={THREE.AdditiveBlending}
              toneMapped={false}
            />
          </mesh>
        </>
      )}
    </group>
  );
}

function BlindsSwitch({ closed }: { closed: boolean }) {
  const sign = useMemo(() => signTexture("Blinds", closed ? "CLOSED" : "OPEN"), [closed]);
  return (
    <group position={[ROOM.width / 2 - 0.1, 1.35, 4.5]} rotation-y={-Math.PI / 2}>
      <mesh>
        <boxGeometry args={[0.6, 0.34, 0.06]} />
        <meshStandardMaterial color="#b8925a" roughness={0.35} metalness={0.6} />
      </mesh>
      <mesh position={[0, 0, 0.035]}>
        <planeGeometry args={[0.52, 0.23]} />
        <meshStandardMaterial map={sign} />
      </mesh>
    </group>
  );
}

export const Room = memo(function Room({ effects }: { effects: RoomEffects }) {
  const floor = useMemo(() => parquetTexture(), []);
  return (
    <group>
      <mesh rotation-x={-Math.PI / 2}>
        <planeGeometry args={[ROOM.width, ROOM.depth]} />
        <meshStandardMaterial map={floor} roughness={0.42} metalness={0.05} />
      </mesh>
      <Ceiling />
      <Walls />
      <Benches />
      <RobotBay />
      <Entrance open={effects.doorOpen} queue={effects.queue} />
      <ClimateUnit on={effects.climateUnit} />
      <BlindsSwitch closed={effects.blinds} />
      <Skylight sunlight={effects.sunlight} blinds={effects.blinds} />
    </group>
  );
});
