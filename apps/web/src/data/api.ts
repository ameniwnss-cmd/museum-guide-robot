import {
  Alert,
  CommandRecord,
  type CommandRequest,
  ConversationDetail,
  ConversationSummary,
  type FaultRequest,
  Health,
  HistoryPoint,
  LiveMessage,
  RecognitionResult,
  type TourAction,
  TourState,
  TurnResult,
  WorldSnapshot,
} from "@museum/api-contract";
import { z } from "zod";

const API_ROOT = "/api";
const MAX_RECONNECT_DELAY_MS = 10_000;

export class ApiError extends Error {
  readonly detail: string | undefined;

  constructor(message: string, detail?: string) {
    super(message);
    this.detail = detail;
  }
}

async function request<T>(path: string, schema: z.ZodType<T>, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_ROOT}${path}`, init);
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const failure = z.object({ error: z.string(), detail: z.string().optional() }).safeParse(body);
    throw new ApiError(
      failure.success ? failure.data.error : `${response.status}`,
      failure.success ? failure.data.detail : undefined,
    );
  }
  return schema.parse(body);
}

export const StaffSession = z.object({ staff: z.boolean(), configured: z.boolean() });
export type StaffSession = z.infer<typeof StaffSession>;

const post = (body?: unknown): RequestInit => ({
  method: "POST",
  headers: body === undefined ? {} : { "content-type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

export const api = {
  health: () => request("/health", Health),
  session: () => request("/auth/me", StaffSession),
  signIn: (user: string, password: string) =>
    request("/auth/login", StaffSession, post({ user, password })),
  signOut: () => request("/auth/logout", StaffSession, post()),
  history: (deviceId: string, minutes = 30) =>
    request(`/devices/${deviceId}/history?minutes=${minutes}`, z.array(HistoryPoint)),
  command: (deviceId: string, command: CommandRequest) =>
    request(`/devices/${deviceId}/commands`, CommandRecord, post(command)),
  acknowledge: (alertId: number) => request(`/alerts/${alertId}/acknowledge`, Alert, post()),
  startConversation: (robotId: string) =>
    request("/conversations", z.object({ id: z.uuid() }), post({ robotId })),
  say: (conversationId: string, text: string) =>
    request(`/conversations/${conversationId}/messages`, TurnResult, post({ text })),
  transcribe: (audio: Blob) =>
    request("/speech/transcribe", z.object({ text: z.string() }), {
      method: "POST",
      headers: { "content-type": audio.type || "audio/webm" },
      body: audio,
    }),
  speak: async (text: string, robotId: string): Promise<ArrayBuffer> => {
    const response = await fetch(`${API_ROOT}/speech/say`, post({ text, robotId }));
    if (!response.ok) throw new ApiError(`${response.status}`);
    return response.arrayBuffer();
  },
  recognize: (photo: Blob) =>
    request("/vision/recognize", RecognitionResult, {
      method: "POST",
      headers: { "content-type": photo.type || "image/jpeg" },
      body: photo,
    }),
  tourAction: (conversationId: string, action: TourAction) =>
    request(`/conversations/${conversationId}/tour/${action}`, TourState, post()),
  voice: (conversationId: string, state: "queued" | "started" | "finished") =>
    request(`/conversations/${conversationId}/voice/${state}`, z.unknown(), post()),
  conversations: (limit = 50) =>
    request(`/conversations?limit=${limit}`, z.array(ConversationSummary)),
  conversation: (id: string) => request(`/conversations/${id}`, ConversationDetail),
};

export interface FeedHandlers<T> {
  onMessage: (message: T) => void;
  onConnectionChange: (connected: boolean) => void;
}

export function openFeed<T>(
  path: string,
  schema: z.ZodType<T>,
  handlers: FeedHandlers<T>,
): () => void {
  let socket: WebSocket | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let closed = false;

  const connect = () => {
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    socket = new WebSocket(`${scheme}://${window.location.host}${path}`);
    socket.onopen = () => {
      attempt = 0;
      handlers.onConnectionChange(true);
    };
    socket.onmessage = (event) => {
      const parsed = schema.safeParse(JSON.parse(String(event.data)));
      if (parsed.success) handlers.onMessage(parsed.data);
    };
    socket.onclose = () => {
      handlers.onConnectionChange(false);
      if (closed) return;
      reconnectTimer = setTimeout(connect, Math.min(1000 * 2 ** attempt++, MAX_RECONNECT_DELAY_MS));
    };
  };

  connect();
  return () => {
    closed = true;
    clearTimeout(reconnectTimer);
    socket?.close();
  };
}

export const openLiveFeed = (handlers: FeedHandlers<LiveMessage>) =>
  openFeed(`${API_ROOT}/live`, LiveMessage, handlers);

export const openWorldFeed = (handlers: FeedHandlers<WorldSnapshot>) =>
  openFeed("/world/live", WorldSnapshot, handlers);

export const world = {
  addFault: (request: FaultRequest) =>
    fetch("/world/faults", post(request)).then((response) => {
      if (!response.ok) throw new ApiError(`${response.status}`);
    }),
  resetVisitors: () =>
    fetch("/world/visitors/reset", post()).then((response) => {
      if (!response.ok) throw new ApiError(`${response.status}`);
    }),
  clearFault: (id: number) =>
    fetch(`/world/faults/${id}`, { method: "DELETE" }).then((response) => {
      if (!response.ok) throw new ApiError(`${response.status}`);
    }),
};
