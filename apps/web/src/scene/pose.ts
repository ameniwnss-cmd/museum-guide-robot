export interface RobotPose {
  x: number;
  z: number;
  heading: number;
  walking: boolean;
  exhibit: string | null;
  docked: boolean;
  ready: boolean;
}

export const initialPose = (): RobotPose => ({
  x: 0,
  z: 0,
  heading: 0,
  walking: false,
  exhibit: null,
  docked: false,
  ready: false,
});
