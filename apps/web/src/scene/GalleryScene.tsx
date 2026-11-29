import type { WorldSnapshot } from "@museum/api-contract";
import { ContactShadows, Environment, Lightformer, PerformanceMonitor } from "@react-three/drei";
import { Canvas } from "@react-three/fiber";
import { useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { CameraRig } from "./CameraRig.tsx";
import type { Face } from "./face.ts";
import { paintingSize, ROOM, realLongestMetres, type Size } from "./layout.ts";
import { Paintings, useArtworkTextures } from "./Paintings.tsx";
import { initialPose, type RobotPose } from "./pose.ts";
import { Robot, type RobotLook, type RobotSample } from "./Robot.tsx";
import { Room, type RoomEffects } from "./Room.tsx";
import { Visitors } from "./Visitors.tsx";
import { hungWorks } from "./works.ts";

const BACKGROUND = "#1a2420";
const DPR = { start: 1.25, min: 0.75, max: 1.5, step: 0.25 };
const FPS_BOUNDS = (refreshRate: number): [number, number] =>
  refreshRate > 100 ? [80, 110] : [48, 58];

export interface SceneRobot {
  readonly id: string;
  readonly look: RobotLook;
  readonly sample: RobotSample | null;
  readonly face: Face;
  readonly caption: string | null;
  readonly screen: string | null;
  readonly followed: boolean;
}

export interface GallerySceneProps {
  robots: readonly SceneRobot[];
  visitors: WorldSnapshot["visitors"];
  activeExhibit: string | null;
  effects: RoomEffects;
  explore: boolean;
  onSelect: (exhibitId: string) => void;
}

function SceneRobotView({
  robot,
  sizes,
  pose,
}: {
  robot: SceneRobot;
  sizes: ReadonlyMap<string, Size>;
  pose: React.RefObject<RobotPose>;
}) {
  return (
    <Robot
      sample={robot.sample}
      face={robot.face}
      sizes={sizes}
      pose={pose}
      look={robot.look}
      caption={robot.caption}
      screen={robot.screen}
    />
  );
}

function Lights() {
  return (
    <>
      <hemisphereLight args={["#fff1dc", "#3a2a1e", 0.9]} />
      <directionalLight position={[3, 8, 4]} intensity={0.9} color="#ffe9cc" />
      <Environment resolution={128}>
        <Lightformer
          intensity={1.4}
          position={[0, 5, 0]}
          rotation-x={Math.PI / 2}
          scale={[5, 16, 1]}
          color="#fff2dd"
        />
        <Lightformer
          intensity={0.6}
          color="#5f8a78"
          position={[-6, 2, 0]}
          rotation-y={Math.PI / 2}
          scale={[20, 3, 1]}
        />
        <Lightformer
          intensity={0.6}
          color="#d79a6a"
          position={[6, 2, 0]}
          rotation-y={-Math.PI / 2}
          scale={[20, 3, 1]}
        />
      </Environment>
    </>
  );
}

export default function GalleryScene({
  robots,
  visitors,
  activeExhibit,
  effects,
  explore,
  onSelect,
}: GallerySceneProps) {
  const guidePose = useRef(initialPose());
  const usherPose = useRef(initialPose());
  const poseOf = (robot: SceneRobot) => (robot.look === "usher" ? usherPose : guidePose);
  const followed = robots.find((robot) => robot.followed);
  const [dpr, setDpr] = useState(Math.min(DPR.start, window.devicePixelRatio));
  const textures = useArtworkTextures();
  const sizes = useMemo(
    () =>
      new Map<string, Size>(
        hungWorks.flatMap(({ exhibit, artwork }) => {
          const canvas = textures.get(artwork.id);
          return canvas
            ? [[exhibit.id, paintingSize(canvas.aspect, realLongestMetres(artwork.dimensions))]]
            : [];
        }),
      ),
    [textures],
  );

  return (
    <div className="scene">
      <Canvas
        dpr={dpr}
        camera={{ fov: 50, position: [1.5, 2.6, -3], near: 0.1, far: 60 }}
        gl={{ antialias: true, powerPreference: "high-performance" }}
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.ACESFilmicToneMapping;
          gl.toneMappingExposure = 1.1;
        }}
      >
        <PerformanceMonitor
          bounds={FPS_BOUNDS}
          flipflops={4}
          onDecline={() => setDpr((current) => Math.max(DPR.min, current - DPR.step))}
          onIncline={() =>
            setDpr((current) => Math.min(DPR.max, window.devicePixelRatio, current + DPR.step))
          }
        />
        <color attach="background" args={[BACKGROUND]} />
        <fog attach="fog" args={[BACKGROUND, 16, 34]} />
        <Lights />
        <Room effects={effects} />
        <Paintings
          textures={textures}
          sizes={sizes}
          activeExhibit={activeExhibit}
          onSelect={onSelect}
        />
        {robots.map((robot) => (
          <SceneRobotView key={robot.id} robot={robot} sizes={sizes} pose={poseOf(robot)} />
        ))}
        <Visitors visitors={visitors} />
        <ContactShadows
          position={[0, 0.005, 0]}
          scale={[ROOM.width, ROOM.depth]}
          far={2}
          blur={2.4}
          opacity={0.45}
          resolution={512}
          frames={1}
        />
        <CameraRig pose={followed ? poseOf(followed) : guidePose} sizes={sizes} explore={explore} />
      </Canvas>
    </div>
  );
}
