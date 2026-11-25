import { DEVICE_KINDS, type DeviceKind, isDeviceKind } from "@museum/protocol";

export type Action =
  | { kind: "watch" }
  | { kind: "send"; device: DeviceKind; deviceId: string; command: Record<string, unknown> }
  | { kind: "beacons"; robotId: string; rssi: Record<string, number> };

export const USAGE = `Usage:
  watch                                          print every device message and check it against the schemas
  send <kind> <device-id> <action> [key=value]   send a command and wait for its ack
  beacons <robot-id> <room>=<rssi> ...           publish a fake beacon scan to a robot

Examples:
  send robot guide-1 move-to target=gallery-243
  send robot guide-1 set-expression expression=happy
  send artwork art-240 set-interval seconds=10
  beacons guide-1 gallery-243=-55 gallery-241=-78

Device kinds: ${DEVICE_KINDS.join(", ")}`;

function splitPair(pair: string): [string, string] {
  const at = pair.indexOf("=");
  if (at <= 0) throw new Error(`Expected key=value, got "${pair}"`);
  return [pair.slice(0, at), pair.slice(at + 1)];
}

function parseValue(raw: string): unknown {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw === "null") return null;
  if (raw.trim() !== "" && Number.isFinite(Number(raw))) return Number(raw);
  return raw;
}

export function parseArgs(argv: readonly string[]): Action {
  const [verb = "watch", ...rest] = argv;

  if (verb === "watch") return { kind: "watch" };

  if (verb === "send") {
    const [device, deviceId, action, ...pairs] = rest;
    if (!isDeviceKind(device) || !deviceId || !action || action.includes("=")) {
      throw new Error(USAGE);
    }
    const command: Record<string, unknown> = { action };
    for (const pair of pairs) {
      const [key, value] = splitPair(pair);
      command[key] = parseValue(value);
    }
    return { kind: "send", device, deviceId, command };
  }

  if (verb === "beacons") {
    const [robotId, ...pairs] = rest;
    if (!robotId || pairs.length === 0) throw new Error(USAGE);
    const rssi: Record<string, number> = {};
    for (const pair of pairs) {
      const [room, value] = splitPair(pair);
      const strength = Number(value);
      if (value.trim() === "" || !Number.isFinite(strength)) {
        throw new Error(`Expected <room>=<rssi>, got "${pair}"`);
      }
      rssi[room] = strength;
    }
    return { kind: "beacons", robotId, rssi };
  }

  throw new Error(USAGE);
}
