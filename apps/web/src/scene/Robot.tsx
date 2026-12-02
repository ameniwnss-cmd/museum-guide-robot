import { centerOf, museum, type Point } from "@museum/venue";
import { Html } from "@react-three/drei";
import { useFrame } from "@react-three/fiber";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { AMI_GLOW, drawFace, type Face, USHER_GLOW } from "./face.ts";
import { type Size, stageSpot, toWorld } from "./layout.ts";
import { easing, Track, turnToward } from "./motion.ts";
import type { RobotPose } from "./pose.ts";
import { glowTexture } from "./textures.ts";
import { hungWorks } from "./works.ts";

const AT_SPOT = 0.35;
const MOVING_SPEED = 0.12;
const STAGE_SPEED = 1.6;
const TURN_RATE = 6;
const LOOK_BACK_MS = 150;
const FACE_INTERVAL_S = 1 / 20;

const SHELL = { color: "#f3ede4", roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.15 };
const ACCENT = { color: "#c8643c", roughness: 0.45, metalness: 0.1 };
const JOINT = { color: "#2b2622", roughness: 0.6, metalness: 0.4 };
const LIVERY = { color: "#477a66", roughness: 0.38, clearcoat: 0.7, clearcoatRoughness: 0.25 };
const BRASS = { color: "#b8925a", roughness: 0.32, metalness: 0.75 };
const HAND = { color: "#1d1d22", roughness: 0.5, metalness: 0.3 };

export type RobotLook = "guide" | "usher";

export interface RobotSample {
  readonly position: Point;
  readonly atMs: number;
  readonly travelling?: boolean;
  readonly waiting?: boolean;
  readonly sensorCm?: number | null | undefined;
  readonly heading?: number | undefined;
}

interface RobotProps {
  sample: RobotSample | null;
  face: Face;
  sizes: ReadonlyMap<string, Size>;
  pose: RefObject<RobotPose>;
  look?: RobotLook;
  caption?: string | null;
  screen?: string | null;
}

const near = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) <= AT_SPOT;

function useRobotMotion({ sample, sizes, pose }: Pick<RobotProps, "sample" | "sizes" | "pose">) {
  const track = useMemo(() => new Track(), []);
  const stage = useRef(new THREE.Vector2());
  const root = useRef<THREE.Group>(null);

  const travelling = useRef(false);
  travelling.current = sample?.travelling ?? false;
  const bearing = useRef<number | undefined>(undefined);
  bearing.current = sample?.heading;
  const onBoard = useRef(false);
  onBoard.current = typeof sample?.sensorCm === "number";

  useEffect(() => {
    if (sample) track.push(sample.position, sample.atMs);
  }, [sample, track]);

  useFrame(({ camera }, delta) => {
    const dt = Math.min(delta, 0.05);
    const now = performance.now();
    const here = track.at(now);
    const state = pose.current;
    const group = root.current;
    if (!here || !group) return;
    const before = track.at(now - LOOK_BACK_MS) ?? here;
    const travel = { x: here.x - before.x, y: here.y - before.y };
    const advancing = Math.hypot(travel.x, travel.y) / (LOOK_BACK_MS / 1000) > MOVING_SPEED;
    const driving = advancing || travelling.current;

    const work =
      driving || onBoard.current
        ? undefined
        : hungWorks.find((w) => near(here, centerOf(w.exhibit.viewing)));
    const [x, , z] = toWorld(here);
    const goal = new THREE.Vector2(0, 0);
    if (work) {
      const [sx, , sz] = stageSpot(work.exhibit, sizes.get(work.exhibit.id)?.width ?? 2.6);
      goal.set(sx - x, sz - z);
    }
    const shift = goal.clone().sub(stage.current);
    const stepping = shift.length() > 0.05;
    if (stepping) stage.current.add(shift.clampLength(0, STAGE_SPEED * dt));

    const nextX = x + stage.current.x;
    const nextZ = z + stage.current.y;
    const walking = driving || stepping;
    const towardCamera = Math.atan2(camera.position.x - nextX, camera.position.z - nextZ);
    const reported =
      bearing.current === undefined
        ? undefined
        : Math.atan2(Math.cos(bearing.current), Math.sin(bearing.current));
    const wanted = driving
      ? reported !== undefined
        ? reported
        : advancing
          ? Math.atan2(travel.x, travel.y)
          : state.heading
      : stepping
        ? Math.atan2(shift.x, shift.y)
        : towardCamera;
    const turn = easing(TURN_RATE, dt);
    state.heading = state.ready ? turnToward(state.heading, wanted, turn) : wanted;
    state.x = nextX;
    state.z = nextZ;
    state.walking = walking;
    state.exhibit = work?.exhibit.id ?? null;
    state.docked = !driving && near(here, centerOf(museum.dock.at));
    state.ready = true;
    group.visible = true;
    group.position.set(nextX, 0, nextZ);
    group.rotation.y = state.heading;
  });

  return root;
}

export function Robot({
  sample,
  face,
  sizes,
  pose,
  look = "guide",
  caption = null,
  screen: message = null,
}: RobotProps) {
  const root = useRobotMotion({ sample, sizes, pose });
  const body = useRef<THREE.Group>(null);
  const head = useRef<THREE.Group>(null);
  const leftArm = useRef<THREE.Group>(null);
  const rightArm = useRef<THREE.Group>(null);
  const ring = useRef<THREE.MeshStandardMaterial>(null);

  const screen = useMemo(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 384;
    canvas.height = 200;
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return { ctx: canvas.getContext("2d"), texture };
  }, []);
  useEffect(() => () => screen.texture.dispose(), [screen]);
  const shadow = useMemo(() => glowTexture("rgba(0,0,0,0.55)", "rgba(0,0,0,0)"), []);
  const drawn = useRef({ at: -1, face });

  useFrame(({ clock }, delta) => {
    const t = clock.elapsedTime;
    const dt = Math.min(delta, 0.05);
    const walking = pose.current.walking;
    const speaking = face === "speaking";
    const still = face === "offline" || face === "asleep";
    if (body.current) {
      const bob = still ? 0 : Math.sin(t * (walking ? 7 : 2)) * (walking ? 0.035 : 0.025);
      body.current.position.y = 0.12 + bob;
      body.current.rotation.x = THREE.MathUtils.lerp(
        body.current.rotation.x,
        walking ? 0.12 : 0,
        easing(5, dt),
      );
    }
    if (head.current) {
      head.current.rotation.z = speaking ? Math.sin(t * 2.2) * 0.06 : Math.sin(t * 0.8) * 0.03;
      head.current.rotation.x = speaking ? Math.sin(t * 3.1) * 0.04 - 0.05 : -0.05;
    }
    if (leftArm.current) {
      leftArm.current.rotation.x = walking ? Math.sin(t * 7) * 0.5 : Math.sin(t * 1.5) * 0.08;
    }
    if (rightArm.current) {
      rightArm.current.rotation.x = walking
        ? -Math.sin(t * 7) * 0.5
        : speaking
          ? -0.6 + Math.sin(t * 2.5) * 0.2
          : 0;
      rightArm.current.rotation.z = 0.08;
    }
    if (ring.current) ring.current.emissiveIntensity = still ? 0.2 : 1.5 + Math.sin(t * 3) * 0.6;
    const due = t - drawn.current.at >= FACE_INTERVAL_S || drawn.current.face !== face;
    if (screen.ctx && due) {
      drawFace(screen.ctx, face, t, walking, look === "usher" ? USHER_GLOW : AMI_GLOW);
      screen.texture.needsUpdate = true;
      drawn.current = { at: t, face };
    }
  });

  const light = face === "alarm" ? "#ff6b5e" : look === "usher" ? USHER_GLOW : AMI_GLOW;
  const display = (
    <>
      <mesh scale={[1, 0.8, 0.88]} position={[0, -0.01, 0.012]}>
        <sphereGeometry args={[0.425, 48, 24, Math.PI / 2 - 0.95, 1.9, Math.PI / 2 - 0.62, 1.24]} />
        <meshPhysicalMaterial
          color="#0b1013"
          roughness={0.08}
          clearcoat={1}
          clearcoatRoughness={0.05}
        />
      </mesh>
      <mesh scale={[1, 0.8, 0.88]} position={[0, -0.01, 0.016]}>
        <sphereGeometry args={[0.427, 48, 24, Math.PI / 2 - 0.8, 1.6, Math.PI / 2 - 0.5, 1]} />
        <meshBasicMaterial map={screen.texture} toneMapped={false} transparent />
      </mesh>
    </>
  );

  const usher = (
    <group ref={body}>
      <mesh position={[0, 0.05, 0]} rotation-x={-Math.PI / 2}>
        <torusGeometry args={[0.24, 0.03, 12, 48]} />
        <meshStandardMaterial ref={ring} color={light} emissive={light} />
      </mesh>
      <mesh position={[0, 0.62, 0]} scale={[1, 1.15, 1]}>
        <sphereGeometry args={[0.36, 40, 32]} />
        <meshPhysicalMaterial {...SHELL} />
      </mesh>
      <mesh position={[0, 0.62, 0]} scale={[1.012, 1.162, 1.012]}>
        <sphereGeometry args={[0.36, 40, 16, 0, Math.PI * 2, Math.PI * 0.62, Math.PI * 0.38]} />
        <meshPhysicalMaterial {...LIVERY} />
      </mesh>
      <mesh position={[0, 0.5, 0]} rotation-x={Math.PI / 2}>
        <torusGeometry args={[0.355, 0.018, 12, 64]} />
        <meshStandardMaterial {...BRASS} />
      </mesh>
      <mesh position={[0, 1.04, 0]} rotation-x={Math.PI / 2}>
        <torusGeometry args={[0.1, 0.018, 12, 48]} />
        <meshStandardMaterial {...BRASS} />
      </mesh>
      {[-0.6, -0.3, 0, 0.3, 0.6].map((angle) => (
        <mesh
          key={angle}
          position={[Math.sin(angle) * 0.26, 0.3, Math.cos(angle) * 0.26]}
          rotation-y={angle}
        >
          <boxGeometry args={[0.035, 0.12, 0.02]} />
          <meshStandardMaterial color={light} emissive={light} emissiveIntensity={1.8} />
        </mesh>
      ))}
      <mesh position={[0, 0.8, 0.355]} rotation-x={-0.12}>
        <boxGeometry args={[0.15, 0.13, 0.01]} />
        <meshStandardMaterial color={light} emissive={light} emissiveIntensity={1.2} />
      </mesh>
      {(
        [
          [-1, leftArm],
          [1, rightArm],
        ] as const
      ).map(([side, ref]) => (
        <group key={side} ref={ref} position={[side * 0.37, 0.88, 0]}>
          <mesh position={[side * 0.05, -0.18, 0]} rotation-z={side * 0.2}>
            <capsuleGeometry args={[0.07, 0.22, 6, 16]} />
            <meshPhysicalMaterial {...LIVERY} />
          </mesh>
          <mesh position={[side * 0.09, -0.36, 0]}>
            <sphereGeometry args={[0.065, 16, 12]} />
            <meshStandardMaterial {...HAND} />
          </mesh>
        </group>
      ))}
      <mesh position={[0, 1.08, 0]}>
        <cylinderGeometry args={[0.07, 0.09, 0.1, 20]} />
        <meshStandardMaterial {...HAND} />
      </mesh>
      <group ref={head} position={[0, 1.42, 0]}>
        <mesh scale={[1, 0.85, 0.9]}>
          <sphereGeometry args={[0.44, 48, 32]} />
          <meshPhysicalMaterial {...SHELL} />
        </mesh>
        <mesh scale={[1.01, 0.86, 0.91]}>
          <sphereGeometry args={[0.44, 48, 16, 0, Math.PI * 2, Math.PI * 0.7, Math.PI * 0.3]} />
          <meshPhysicalMaterial {...LIVERY} />
        </mesh>
        <group scale={1.1}>{display}</group>
        {[-1, 1].map((side) => (
          <mesh key={side} position={[side * 0.43, 0.04, -0.02]} scale={[0.6, 1, 1]}>
            <sphereGeometry args={[0.15, 24, 16]} />
            <meshStandardMaterial {...BRASS} />
          </mesh>
        ))}
      </group>
    </group>
  );

  return (
    <group ref={root} visible={false}>
      <Html position={[0, 2.15, 0]} center zIndexRange={[5, 0]}>
        <div className={`robot-bubble robot-${look}`} hidden={!caption && !message}>
          {caption && <p>{caption}</p>}
          {message && <span>{message}</span>}
        </div>
      </Html>
      {look === "usher" ? (
        usher
      ) : (
        <group ref={body}>
          <mesh position={[0, 0.12, 0]}>
            <cylinderGeometry args={[0.32, 0.4, 0.18, 40]} />
            <meshStandardMaterial {...JOINT} />
          </mesh>
          <mesh position={[0, 0.03, 0]} rotation-x={-Math.PI / 2}>
            <torusGeometry args={[0.34, 0.025, 12, 48]} />
            <meshStandardMaterial ref={ring} color={light} emissive={light} />
          </mesh>
          <mesh position={[0, 0.62, 0]}>
            <capsuleGeometry args={[0.34, 0.42, 8, 32]} />
            <meshPhysicalMaterial {...SHELL} />
          </mesh>
          <mesh position={[0, 0.5, 0]} scale={[1, 0.35, 1]}>
            <sphereGeometry args={[0.355, 32, 16]} />
            <meshStandardMaterial {...ACCENT} />
          </mesh>
          <mesh position={[0, 0.78, 0.33]} rotation-x={-0.15}>
            <circleGeometry args={[0.07, 32]} />
            <meshStandardMaterial color={light} emissive={light} emissiveIntensity={1.6} />
          </mesh>
          {(
            [
              [-1, leftArm],
              [1, rightArm],
            ] as const
          ).map(([side, ref]) => (
            <group key={side} ref={ref} position={[side * 0.4, 0.85, 0]}>
              <mesh position={[side * 0.04, -0.2, 0]} rotation-z={side * 0.12}>
                <capsuleGeometry args={[0.065, 0.28, 6, 16]} />
                <meshPhysicalMaterial {...SHELL} />
              </mesh>
              <mesh position={[side * 0.07, -0.42, 0]}>
                <sphereGeometry args={[0.08, 20, 16]} />
                <meshStandardMaterial {...ACCENT} />
              </mesh>
            </group>
          ))}
          <mesh position={[0, 1.06, 0]}>
            <cylinderGeometry args={[0.08, 0.12, 0.14, 20]} />
            <meshStandardMaterial {...JOINT} />
          </mesh>
          <group ref={head} position={[0, 1.4, 0]}>
            <mesh scale={[1, 0.8, 0.88]}>
              <sphereGeometry args={[0.42, 48, 32]} />
              <meshPhysicalMaterial {...SHELL} />
            </mesh>
            <mesh position={[0, -0.22, 0]} rotation-x={Math.PI / 2} scale={[1, 0.88, 1]}>
              <torusGeometry args={[0.31, 0.024, 12, 64]} />
              <meshStandardMaterial {...ACCENT} />
            </mesh>
            {display}
            {[-1, 1].map((side) => (
              <group key={side} position={[side * 0.42, 0, 0]} rotation-z={(side * -Math.PI) / 2}>
                <mesh>
                  <cylinderGeometry args={[0.1, 0.12, 0.08, 32]} />
                  <meshStandardMaterial {...ACCENT} />
                </mesh>
                <mesh position={[0, 0.045, 0]}>
                  <torusGeometry args={[0.075, 0.012, 8, 32]} />
                  <meshStandardMaterial color={light} emissive={light} emissiveIntensity={1.4} />
                </mesh>
              </group>
            ))}
            <mesh position={[0, 0.38, 0]}>
              <cylinderGeometry args={[0.012, 0.012, 0.16, 8]} />
              <meshStandardMaterial {...JOINT} />
            </mesh>
            <mesh position={[0, 0.48, 0]}>
              <sphereGeometry args={[0.045, 16, 12]} />
              <meshStandardMaterial color="#c8643c" emissive="#e07a5f" emissiveIntensity={1.2} />
            </mesh>
          </group>
        </group>
      )}
      <mesh position={[0, 0.012, 0]} rotation-x={-Math.PI / 2}>
        <planeGeometry args={[1.3, 1.3]} />
        <meshBasicMaterial map={shadow} transparent depthWrite={false} />
      </mesh>
    </group>
  );
}
