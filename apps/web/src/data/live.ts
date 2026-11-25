import type { Alert, CommandRecord, DeviceView, LiveMessage } from "@museum/api-contract";

export const MAX_ALERTS = 200;
export const MAX_COMMANDS = 50;

export interface LiveState {
  readonly devices: ReadonlyMap<string, DeviceView>;
  readonly alerts: ReadonlyMap<number, Alert>;
  readonly commands: ReadonlyMap<string, CommandRecord>;
  readonly connected: boolean;
  readonly ready: boolean;
}

export const initialLiveState: LiveState = {
  devices: new Map(),
  alerts: new Map(),
  commands: new Map(),
  connected: false,
  ready: false,
};

function capped<K, V>(map: Map<K, V>, limit: number): Map<K, V> {
  while (map.size > limit) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
  return map;
}

export function reduceLive(state: LiveState, message: LiveMessage): LiveState {
  switch (message.type) {
    case "snapshot":
      return {
        ...state,
        ready: true,
        devices: new Map(message.devices.map((d) => [d.id, d])),
        alerts: new Map([...message.alerts].reverse().map((a) => [a.id, a])),
        commands: new Map([...message.commands].reverse().map((c) => [c.commandId, c])),
      };
    case "device":
      return { ...state, devices: new Map(state.devices).set(message.device.id, message.device) };
    case "alert": {
      const alerts = new Map(state.alerts);
      alerts.delete(message.alert.id);
      alerts.set(message.alert.id, message.alert);
      return { ...state, alerts: capped(alerts, MAX_ALERTS) };
    }
    case "command": {
      const commands = new Map(state.commands);
      commands.delete(message.command.commandId);
      commands.set(message.command.commandId, message.command);
      return { ...state, commands: capped(commands, MAX_COMMANDS) };
    }
  }
}

const SEVERITY_RANK = { critical: 0, warning: 1, info: 2 } as const;

export function openAlerts(state: LiveState): Alert[] {
  return [...state.alerts.values()]
    .filter((a) => a.resolvedMs === null)
    .sort(
      (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.raisedMs - a.raisedMs,
    );
}

export function recentAlerts(state: LiveState, limit: number): Alert[] {
  return [...state.alerts.values()].sort((a, b) => b.raisedMs - a.raisedMs).slice(0, limit);
}

export function recentCommands(state: LiveState, limit: number): CommandRecord[] {
  return [...state.commands.values()].sort((a, b) => b.issuedMs - a.issuedMs).slice(0, limit);
}
