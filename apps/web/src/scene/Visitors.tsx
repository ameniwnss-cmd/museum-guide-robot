import type { WorldSnapshot } from "@museum/api-contract";
import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { toWorld } from "./layout.ts";
import { easing } from "./motion.ts";

const CAPACITY = 400;
const CLEAR_OF_CAMERA = 1.8;
const COATS = ["#8c9bb5", "#b58c8c", "#9cae8f", "#c2a878", "#8f8ba8", "#6f93a0", "#a77f66"];

type Visitor = WorldSnapshot["visitors"][number];

interface Walker {
  x: number;
  z: number;
  goalX: number;
  goalZ: number;
  heading: number;
  look: number;
}

function TouchWarning({ at }: { at: readonly [number, number, number] }) {
  const ring = useRef<THREE.Mesh>(null);
  useFrame(({ clock }) => {
    if (ring.current) ring.current.scale.setScalar(1 + 0.25 * Math.sin(clock.elapsedTime * 6));
  });
  return (
    <mesh ref={ring} position={[at[0], 0.03, at[2]]} rotation-x={-Math.PI / 2}>
      <ringGeometry args={[0.32, 0.42, 32]} />
      <meshBasicMaterial color="#ff4d4d" transparent opacity={0.85} toneMapped={false} />
    </mesh>
  );
}

export function Visitors({ visitors }: { visitors: readonly Visitor[] }) {
  const bodies = useRef<THREE.InstancedMesh>(null);
  const heads = useRef<THREE.InstancedMesh>(null);
  const walkers = useRef(new Map<number, Walker>());
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const coats = useMemo(() => COATS.map((coat) => new THREE.Color(coat)), []);

  useEffect(() => {
    const seen = new Set<number>();
    for (const visitor of visitors) {
      seen.add(visitor.id);
      const [x, , z] = toWorld(visitor);
      const walker = walkers.current.get(visitor.id);
      if (walker) {
        walker.goalX = x;
        walker.goalZ = z;
      } else {
        walkers.current.set(visitor.id, {
          x,
          z,
          goalX: x,
          goalZ: z,
          heading: 0,
          look: visitor.look,
        });
      }
    }
    for (const id of walkers.current.keys()) if (!seen.has(id)) walkers.current.delete(id);
  }, [visitors]);

  useFrame(({ camera }, delta) => {
    const body = bodies.current;
    const head = heads.current;
    if (!body || !head) return;
    const blend = easing(5, Math.min(delta, 0.05));
    let index = 0;
    for (const walker of walkers.current.values()) {
      if (index >= CAPACITY) break;
      const dx = walker.goalX - walker.x;
      const dz = walker.goalZ - walker.z;
      if (Math.hypot(dx, dz) > 0.05) walker.heading = Math.atan2(dx, dz);
      walker.x += dx * blend;
      walker.z += dz * blend;
      const gap = Math.hypot(camera.position.x - walker.x, camera.position.z - walker.z);
      const scale = gap < CLEAR_OF_CAMERA ? 0 : 1;
      dummy.rotation.set(0, walker.heading, 0);
      dummy.scale.setScalar(scale);
      dummy.position.set(walker.x, 0.6, walker.z);
      dummy.updateMatrix();
      body.setMatrixAt(index, dummy.matrix);
      body.setColorAt(index, coats[walker.look % coats.length] as THREE.Color);
      dummy.position.set(walker.x, 1.32, walker.z);
      dummy.updateMatrix();
      head.setMatrixAt(index, dummy.matrix);
      index++;
    }
    body.count = index;
    head.count = index;
    body.instanceMatrix.needsUpdate = true;
    head.instanceMatrix.needsUpdate = true;
    if (body.instanceColor) body.instanceColor.needsUpdate = true;
  });

  const touching = visitors.filter((visitor) => visitor.touching);
  return (
    <group>
      {touching.map((visitor) => (
        <TouchWarning key={visitor.id} at={toWorld(visitor)} />
      ))}
      <instancedMesh ref={bodies} args={[undefined, undefined, CAPACITY]} frustumCulled={false}>
        <capsuleGeometry args={[0.2, 0.72, 4, 12]} />
        <meshStandardMaterial roughness={0.85} transparent opacity={0.82} />
      </instancedMesh>
      <instancedMesh ref={heads} args={[undefined, undefined, CAPACITY]} frustumCulled={false}>
        <sphereGeometry args={[0.16, 16, 12]} />
        <meshStandardMaterial color="#d8b49a" roughness={0.8} transparent opacity={0.9} />
      </instancedMesh>
    </group>
  );
}
