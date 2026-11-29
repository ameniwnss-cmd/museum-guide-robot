import { OrbitControls } from "@react-three/drei";
import { useFrame, useThree } from "@react-three/fiber";
import { type RefObject, useMemo, useRef } from "react";
import * as THREE from "three";
import {
  followPose,
  insideRoom,
  keepClear,
  type Pose,
  restingPose,
  type Size,
  showcasePose,
} from "./layout.ts";
import { easing, turnToward } from "./motion.ts";
import type { RobotPose } from "./pose.ts";
import { workAt } from "./works.ts";

const POSITION_RATE = 2;
const LOOK_RATE = 3;
const HEADING_RATE = 1.6;
const CLEARANCE = 2.6;

type Mode = "follow" | "showcase" | "resting";

const FALLBACK_SIZE: Size = { width: 2.6, height: 2 };

interface CameraRigProps {
  pose: RefObject<RobotPose>;
  sizes: ReadonlyMap<string, Size>;
  explore: boolean;
}

export function CameraRig({ pose, sizes, explore }: CameraRigProps) {
  const { camera, size } = useThree();
  const look = useRef(new THREE.Vector3(5.5, 1.1, -9.5));
  const heading = useRef(0);
  const followed = useRef(pose);
  const mode = useRef<Mode>("resting");
  const goal = useMemo(() => ({ eye: new THREE.Vector3(), look: new THREE.Vector3() }), []);

  useFrame((_, delta) => {
    const robot = pose.current;
    if (explore || !robot.ready) return;
    const dt = Math.min(delta, 0.05);
    const switched = followed.current !== pose;
    followed.current = pose;
    const at = [robot.x, 0, robot.z] as const;

    if (robot.walking) {
      if (mode.current !== "follow") heading.current = robot.heading;
      mode.current = "follow";
    } else if (robot.exhibit) mode.current = "showcase";
    else if (robot.docked || switched) mode.current = "resting";

    let target: Pose;
    const work = workAt(robot.exhibit);
    if (mode.current === "showcase" && work) {
      const painting = sizes.get(work.exhibit.id) ?? FALLBACK_SIZE;
      target = showcasePose(work.exhibit, size.width / size.height, painting);
    } else if (mode.current === "follow") {
      if (robot.walking) {
        heading.current = turnToward(heading.current, robot.heading, easing(HEADING_RATE, dt));
      }
      target = followPose(at, heading.current);
    } else {
      target = restingPose(at);
    }

    goal.eye.set(...target.eye);
    goal.look.set(...target.look);
    camera.position.lerp(goal.eye, easing(POSITION_RATE, dt));
    if (mode.current === "follow") {
      const [x, z] = keepClear(camera.position.x, camera.position.z, robot.x, robot.z, CLEARANCE);
      const [clearX, , clearZ] = insideRoom([x, camera.position.y, z]);
      camera.position.x = clearX;
      camera.position.z = clearZ;
    }
    look.current.lerp(goal.look, easing(LOOK_RATE, dt));
    camera.lookAt(look.current);
  });

  return explore ? (
    <OrbitControls
      target={look.current.toArray()}
      enableDamping
      enablePan={false}
      minDistance={1.5}
      maxDistance={9}
      minPolarAngle={Math.PI * 0.2}
      maxPolarAngle={Math.PI * 0.52}
    />
  ) : null;
}
