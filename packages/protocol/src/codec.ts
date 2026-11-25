import { z } from "zod";
import { type ChannelOf, type DeviceKind, type MessageOf, schemaFor } from "./catalog.ts";
import { buildTopic, parseTopic, type TopicAddress } from "./topics.ts";

export type Envelope = {
  [K in DeviceKind]: {
    [C in ChannelOf<K>]: { kind: K; deviceId: string; channel: C; data: MessageOf<K, C> };
  }[ChannelOf<K>];
}[DeviceKind];

export type DecodeError = "unknown-topic" | "invalid-json" | "invalid-payload";

export type DecodeResult =
  | { ok: true; envelope: Envelope }
  | { ok: false; error: DecodeError; detail?: string };

export function decode(topic: string, payload: string): DecodeResult {
  const address = parseTopic(topic);
  if (!address) return { ok: false, error: "unknown-topic" };

  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return { ok: false, error: "invalid-json" };
  }

  const parsed = schemaFor(address.kind, address.channel).safeParse(json);
  if (!parsed.success) {
    return { ok: false, error: "invalid-payload", detail: z.prettifyError(parsed.error) };
  }
  return { ok: true, envelope: { ...address, data: parsed.data } as Envelope };
}

export interface Encoded {
  readonly topic: string;
  readonly payload: string;
}

export function encode<K extends DeviceKind, C extends ChannelOf<K>>(
  kind: K,
  deviceId: string,
  channel: C,
  data: MessageOf<K, C>,
): Encoded {
  const topic = buildTopic({ kind, deviceId, channel } as TopicAddress);
  const valid = schemaFor(kind, channel).parse(data);
  return { topic, payload: JSON.stringify(valid) };
}
