import type {
  Alert,
  CommandRecord,
  DeviceView,
  LiveMessage,
  SpeechLine,
  TourState,
} from "@museum/api-contract";

export const MAX_ALERTS = 200;
export const MAX_COMMANDS = 50;
export const MAX_SPEECH = 50;

export interface HeardLine {
  readonly seq: number;
  readonly line: SpeechLine;
}

export interface RobotVoice {
  readonly seq: number;
  readonly text: string;
  readonly atMs: number;
  readonly urgent?: boolean;
}

export interface LiveState {
  readonly devices: ReadonlyMap<string, DeviceView>;
  readonly alerts: ReadonlyMap<number, Alert>;
  readonly commands: ReadonlyMap<string, CommandRecord>;
  readonly tours: ReadonlyMap<string, TourState>;
  readonly speech: readonly HeardLine[];
  readonly voices: ReadonlyMap<string, RobotVoice>;
  readonly connected: boolean;
  readonly ready: boolean;
}

export const initialLiveState: LiveState = {
  devices: new Map(),
  alerts: new Map(),
  commands: new Map(),
  tours: new Map(),
  speech: [],
  voices: new Map(),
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
        tours: new Map(message.tours.map((t) => [t.conversationId, t])),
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
    case "tour":
      return {
        ...state,
        tours: new Map(state.tours).set(message.tour.conversationId, message.tour),
      };
    case "voice": {
      const seq = (state.voices.get(message.robotId)?.seq ?? 0) + 1;
      const voices = new Map(state.voices).set(message.robotId, {
        seq,
        text: message.text,
        atMs: message.atMs,
        ...(message.urgent ? { urgent: true } : {}),
      });
      return { ...state, voices };
    }
    case "speech": {
      const seq = (state.speech.at(-1)?.seq ?? 0) + 1;
      return {
        ...state,
        speech: [...state.speech, { seq, line: message.line }].slice(-MAX_SPEECH),
      };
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
