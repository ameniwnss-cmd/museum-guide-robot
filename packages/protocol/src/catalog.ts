import type { z } from "zod";
import {
  ArtworkEvent,
  ArtworkTelemetry,
  BeaconScan,
  CommandAck,
  DeviceStatus,
  NodeCommand,
  RobotCommand,
  RobotEvent,
  RobotRoute,
  RobotSonar,
  RobotTelemetry,
  RoomEvent,
  RoomTelemetry,
} from "./messages.ts";

export const CATALOG = {
  robot: {
    telemetry: RobotTelemetry,
    event: RobotEvent,
    status: DeviceStatus,
    cmd: RobotCommand,
    ack: CommandAck,
    beacons: BeaconScan,
    route: RobotRoute,
    sonar: RobotSonar,
  },
  artwork: {
    telemetry: ArtworkTelemetry,
    event: ArtworkEvent,
    status: DeviceStatus,
    cmd: NodeCommand,
    ack: CommandAck,
  },
  room: {
    telemetry: RoomTelemetry,
    event: RoomEvent,
    status: DeviceStatus,
    cmd: NodeCommand,
    ack: CommandAck,
  },
} as const;

type Catalog = typeof CATALOG;

export type DeviceKind = keyof Catalog;
export type ChannelOf<K extends DeviceKind> = Extract<keyof Catalog[K], string>;
export type Channel = { [K in DeviceKind]: ChannelOf<K> }[DeviceKind];
export type MessageOf<K extends DeviceKind, C extends ChannelOf<K>> = z.infer<Catalog[K][C]>;

export const DEVICE_KINDS = Object.keys(CATALOG) as DeviceKind[];

export function isDeviceKind(value: string | undefined): value is DeviceKind {
  return value !== undefined && Object.hasOwn(CATALOG, value);
}

export function isChannelOf<K extends DeviceKind>(
  kind: K,
  value: string | undefined,
): value is ChannelOf<K> {
  return value !== undefined && Object.hasOwn(CATALOG[kind], value);
}

export function schemaFor(kind: DeviceKind, channel: string): z.ZodType {
  if (!isChannelOf(kind, channel)) {
    throw new Error(`Channel "${channel}" is not valid for ${kind}`);
  }
  return (CATALOG[kind] as Record<string, z.ZodType>)[channel] as z.ZodType;
}
