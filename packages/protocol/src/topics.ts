import {
  type Channel,
  type ChannelOf,
  type DeviceKind,
  isChannelOf,
  isDeviceKind,
} from "./catalog.ts";

const ROOT = "museum";
const SEGMENT = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type TopicAddress = {
  [K in DeviceKind]: { kind: K; deviceId: string; channel: ChannelOf<K> };
}[DeviceKind];

export function isValidSegment(value: string): boolean {
  return SEGMENT.test(value);
}

export function buildTopic({ kind, deviceId, channel }: TopicAddress): string {
  if (!isChannelOf(kind, channel)) {
    throw new Error(`Channel "${channel}" is not valid for ${kind}`);
  }
  if (!isValidSegment(deviceId)) {
    throw new Error(`Invalid deviceId "${deviceId}": expected lowercase alphanumerics and dashes`);
  }
  return `${ROOT}/${kind}/${deviceId}/${channel}`;
}

export function parseTopic(topic: string): TopicAddress | null {
  const [root, kind, deviceId, channel, ...rest] = topic.split("/");
  if (root !== ROOT || rest.length > 0) return null;
  if (deviceId === undefined || !isValidSegment(deviceId)) return null;
  if (!isDeviceKind(kind) || !isChannelOf(kind, channel)) return null;
  return { kind, deviceId, channel } as TopicAddress;
}

export function subscriptionFor(kind: DeviceKind | "+", channel: Channel): string {
  if (kind !== "+" && !isChannelOf(kind, channel)) {
    throw new Error(`Channel "${channel}" is not valid for ${kind}`);
  }
  return `${ROOT}/${kind}/+/${channel}`;
}

export function commandTopic(kind: DeviceKind, deviceId: string): string {
  return buildTopic({ kind, deviceId, channel: "cmd" } as TopicAddress);
}
