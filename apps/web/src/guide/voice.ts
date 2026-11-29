import { speechChunks } from "@museum/voice/text";
import type { MicVAD } from "@ricky0123/vad-web";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../data/api.ts";

const VAD_ASSETS = "/vad/";
const PAUSE_BEFORE_REPLY_MS = 700;
const SHORTEST_SPEECH_MS = 350;
const CALM_THRESHOLD = 0.55;
const TALKING_THRESHOLD = 0.85;
const SAMPLE_RATE = 16_000;
const NOT_SPEECH = /^(thank you\.?|thanks for watching!?|you|bye\.?|\.|okay\.?)$/i;

export type ListenerState = "off" | "starting" | "listening" | "hearing" | "unavailable";

export interface ListenerHandlers {
  onSpeechStart(): void;
  onUtterance(audio: Blob): void;
}

export const isNoise = (transcript: string) => transcript === "" || NOT_SPEECH.test(transcript);

export function useListener(handlers: ListenerHandlers) {
  const [state, setState] = useState<ListenerState>(() =>
    typeof navigator.mediaDevices === "undefined" ? "unavailable" : "off",
  );
  const vad = useRef<MicVAD | null>(null);
  const latest = useRef(handlers);
  latest.current = handlers;

  const start = useCallback(async () => {
    if (vad.current) {
      await vad.current.start();
      setState("listening");
      return;
    }
    setState("starting");
    try {
      const { MicVAD, utils } = await import("@ricky0123/vad-web");
      vad.current = await MicVAD.new({
        model: "v5",
        baseAssetPath: VAD_ASSETS,
        onnxWASMBasePath: VAD_ASSETS,
        startOnLoad: false,
        redemptionMs: PAUSE_BEFORE_REPLY_MS,
        minSpeechMs: SHORTEST_SPEECH_MS,
        positiveSpeechThreshold: CALM_THRESHOLD,
        negativeSpeechThreshold: CALM_THRESHOLD - 0.15,
        getStream: () =>
          navigator.mediaDevices.getUserMedia({
            audio: {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          }),
        onSpeechRealStart: () => {
          setState("hearing");
          latest.current.onSpeechStart();
        },
        onVADMisfire: () => setState("listening"),
        onSpeechEnd: (audio) => {
          setState("listening");
          const wav = utils.encodeWAV(audio, 1, SAMPLE_RATE, 1, 16);
          latest.current.onUtterance(new Blob([wav], { type: "audio/wav" }));
        },
      });
      await vad.current.start();
      setState("listening");
    } catch {
      vad.current = null;
      setState("unavailable");
    }
  }, []);

  const stop = useCallback(async () => {
    await vad.current?.pause();
    setState((current) => (current === "unavailable" ? current : "off"));
  }, []);

  const robotTalking = useCallback((talking: boolean) => {
    const threshold = talking ? TALKING_THRESHOLD : CALM_THRESHOLD;
    vad.current?.setOptions({
      positiveSpeechThreshold: threshold,
      negativeSpeechThreshold: threshold - 0.15,
    });
  }, []);

  useEffect(
    () => () => {
      void vad.current?.destroy();
      vad.current = null;
    },
    [],
  );

  return { state, start, stop, robotTalking };
}

export type OnSpeechStart = (heard: boolean) => void;

interface Clip {
  readonly text: string;
  readonly audio: Promise<AudioBuffer | null>;
  onStart: OnSpeechStart | null;
  readonly onEnd: (() => void) | null;
}

export interface SpeakOptions {
  readonly queued?: boolean;
  readonly onStart?: OnSpeechStart;
  readonly onEnd?: () => void;
}

const START_DELAY_S = 0.03;
const LOOKAHEAD_S = 0.25;
const STREAMING_RATIO = 1.3;
const RATIO_WEIGHT = 0.5;
const DUCKED = 0.25;
const MUTED = (robotId: string) => `muted:${robotId}`;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

function started(clip: Clip, heard: boolean): void {
  const onStart = clip.onStart;
  clip.onStart = null;
  onStart?.(heard);
}

function fallback(text: string): Promise<void> {
  return new Promise((resolve) => {
    if (typeof speechSynthesis === "undefined") return resolve();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "en-US";
    utterance.onend = () => resolve();
    utterance.onerror = () => resolve();
    speechSynthesis.speak(utterance);
  });
}

export function useSpeaker(robotId: string) {
  const [enabled, setEnabledState] = useState(() => localStorage.getItem(MUTED(robotId)) === null);
  const [speaking, setSpeaking] = useState(false);
  const setEnabled = useCallback(
    (on: boolean) => {
      setEnabledState(on);
      if (on) localStorage.removeItem(MUTED(robotId));
      else localStorage.setItem(MUTED(robotId), "1");
    },
    [robotId],
  );
  const context = useRef<AudioContext | null>(null);
  const output = useRef<GainNode | null>(null);
  const queue = useRef<Clip[]>([]);
  const scheduled = useRef<AudioBufferSourceNode[]>([]);
  const ratio = useRef(STREAMING_RATIO * 2);
  const running = useRef(false);
  const generation = useRef(0);

  const audioContext = useCallback(() => {
    if (!context.current) {
      context.current = new AudioContext();
      output.current = context.current.createGain();
      output.current.connect(context.current.destination);
    }
    if (context.current.state === "suspended") void context.current.resume();
    return context.current;
  }, []);

  useEffect(() => {
    const wake = () => {
      audioContext();
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
    };
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    return wake;
  }, [audioContext]);

  const fetchClip = useCallback(
    (text: string, after: Promise<unknown>): Promise<AudioBuffer | null> =>
      after
        .then(async () => {
          const requested = performance.now();
          const audio = await audioContext().decodeAudioData(await api.speak(text, robotId));
          const seconds = (performance.now() - requested) / 1000;
          const measured = audio.duration / Math.max(0.05, seconds);
          ratio.current = ratio.current * (1 - RATIO_WEIGHT) + measured * RATIO_WEIGHT;
          return audio;
        })
        .catch(() => null),
    [robotId, audioContext],
  );

  const play = useCallback(
    async (run: number) => {
      running.current = true;
      const ctx = audioContext();
      let endsAt = 0;
      const live = () => run === generation.current;
      while (queue.current.length > 0 && live()) {
        const clip = queue.current[0];
        if (!clip) break;
        if (endsAt === 0 && ratio.current < STREAMING_RATIO) {
          await Promise.all(queue.current.map((queued) => queued.audio));
        }
        const audio = await clip.audio;
        if (!live()) return;
        if (audio) {
          const startAt = Math.max(ctx.currentTime + START_DELAY_S, endsAt);
          const source = ctx.createBufferSource();
          source.buffer = audio;
          source.connect(output.current ?? ctx.destination);
          source.onended = () => {
            if (live()) clip.onEnd?.();
          };
          source.start(startAt);
          scheduled.current.push(source);
          endsAt = startAt + audio.duration;
          await pause((startAt - ctx.currentTime) * 1000);
          if (!live()) return;
          setSpeaking(true);
          started(clip, true);
          queue.current.shift();
          await pause((endsAt - ctx.currentTime - LOOKAHEAD_S) * 1000);
        } else {
          setSpeaking(true);
          started(clip, true);
          await fallback(clip.text);
          if (live()) clip.onEnd?.();
          queue.current.shift();
          endsAt = 0;
        }
      }
      if (!live()) return;
      await pause((endsAt - ctx.currentTime) * 1000);
      if (!live()) return;
      scheduled.current = [];
      running.current = false;
      setSpeaking(false);
    },
    [audioContext],
  );

  const silence = useCallback(() => {
    generation.current++;
    running.current = false;
    for (const clip of queue.current) started(clip, false);
    queue.current = [];
    for (const source of scheduled.current) {
      try {
        source.stop();
      } catch {}
    }
    scheduled.current = [];
    if (typeof speechSynthesis !== "undefined") speechSynthesis.cancel();
    setSpeaking(false);
  }, []);

  const duck = useCallback((quiet: boolean) => {
    const at = context.current?.currentTime ?? 0;
    output.current?.gain.setTargetAtTime(quiet ? DUCKED : 1, at, 0.1);
  }, []);

  const speak = useCallback(
    (text: string, { queued = false, onStart, onEnd }: SpeakOptions = {}) => {
      if (!enabled) {
        onStart?.(false);
        return;
      }
      if (!queued) silence();
      speechChunks(text).forEach((chunk, i, chunks) => {
        const previous = queue.current.at(-1)?.audio ?? Promise.resolve();
        queue.current.push({
          text: chunk,
          audio: fetchClip(chunk, previous),
          onStart: i === 0 ? (onStart ?? null) : null,
          onEnd: i === chunks.length - 1 ? (onEnd ?? null) : null,
        });
      });
      if (!running.current) void play(generation.current);
    },
    [enabled, silence, fetchClip, play],
  );

  useEffect(() => silence, [silence]);

  return { supported: true, enabled, setEnabled, speaking, speak, silence, duck };
}
