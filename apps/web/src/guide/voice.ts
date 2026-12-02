import { museum } from "@museum/venue";
import { sentences, speechChunks } from "@museum/voice/text";
import type { MicVAD } from "@ricky0123/vad-web";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../data/api.ts";

const VAD_ASSETS = "/vad/";
const PAUSE_BEFORE_REPLY_MS = 800;
const SHORTEST_SPEECH_MS = 300;
const ECHO_TAIL_MS = 300;
const SHORTEST_RECORDING_BYTES = 1000;
const MICROPHONE: MediaStreamConstraints = {
  audio: {
    channelCount: 1,
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
  },
};
const SAMPLE_RATE = 16_000;
const NOT_SPEECH = /^(thank you\.?|thanks for watching!?|you|bye\.?|\.|okay\.?)$/i;

export type ListenerState = "off" | "starting" | "listening" | "hearing" | "unavailable";

export interface ListenerHandlers {
  onInterrupt(): void;
  onUtterance(audio: Blob): void;
}

export const isNoise = (transcript: string) => transcript === "" || NOT_SPEECH.test(transcript);

interface Recording {
  released: boolean;
  recorder: MediaRecorder | null;
}

export function useListener(handlers: ListenerHandlers) {
  const [state, setState] = useState<ListenerState>(() =>
    typeof navigator.mediaDevices === "undefined" ? "unavailable" : "off",
  );
  const [holding, setHolding] = useState(false);
  const [hushed, setHushed] = useState(false);
  const vad = useRef<MicVAD | null>(null);
  const recording = useRef<Recording | null>(null);
  const latest = useRef(handlers);
  latest.current = handlers;

  const start = useCallback(async () => {
    if (vad.current) {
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
        getStream: () => navigator.mediaDevices.getUserMedia(MICROPHONE),
        onSpeechRealStart: () => setState("hearing"),
        onVADMisfire: () => setState("listening"),
        onSpeechEnd: (audio) => {
          setState("listening");
          const wav = utils.encodeWAV(audio, 1, SAMPLE_RATE, 1, 16);
          latest.current.onUtterance(new Blob([wav], { type: "audio/wav" }));
        },
      });
      setState("listening");
    } catch {
      vad.current = null;
      setState("unavailable");
    }
  }, []);

  const stop = useCallback(async () => {
    setState((current) => (current === "unavailable" ? current : "off"));
  }, []);

  const on = state === "listening" || state === "hearing";
  const open = on && !hushed && !holding;

  useEffect(() => {
    const detector = vad.current;
    if (!detector) return;
    if (!open) {
      void detector.pause();
      setState((current) => (current === "hearing" ? "listening" : current));
      return;
    }
    const timer = setTimeout(() => void detector.start(), ECHO_TAIL_MS);
    return () => clearTimeout(timer);
  }, [open]);

  const hold = useCallback(async () => {
    if (recording.current || typeof navigator.mediaDevices === "undefined") return;
    const take: Recording = { released: false, recorder: null };
    recording.current = take;
    setHolding(true);
    latest.current.onInterrupt();
    try {
      const stream = await navigator.mediaDevices.getUserMedia(MICROPHONE);
      const close = () => {
        for (const track of stream.getTracks()) track.stop();
      };
      if (take.released) return close();
      const recorder = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      recorder.ondataavailable = (event) => chunks.push(event.data);
      recorder.onstop = () => {
        close();
        const audio = new Blob(chunks, { type: recorder.mimeType });
        if (audio.size >= SHORTEST_RECORDING_BYTES) latest.current.onUtterance(audio);
      };
      take.recorder = recorder;
      recorder.start();
    } catch {
      recording.current = null;
      setHolding(false);
      setState("unavailable");
    }
  }, []);

  const release = useCallback(() => {
    const take = recording.current;
    if (!take) return;
    take.released = true;
    recording.current = null;
    setHolding(false);
    take.recorder?.stop();
  }, []);

  useEffect(
    () => () => {
      void vad.current?.destroy();
      vad.current = null;
    },
    [],
  );

  return { state, holding, hushed, start, stop, hold, release, hush: setHushed };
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

export type VoiceKind = "quick" | "studio";

const VOICE_KIND = "voice-kind";
const FEMALE = /aria|jenny|ava|emma|michelle|sonia|libby|zira|hazel|susan|female/i;

const savedKind = (): VoiceKind =>
  localStorage.getItem(VOICE_KIND) === "studio" ? "studio" : "quick";

export function pickVoice<V extends { name: string; lang: string }>(
  voices: readonly V[],
  british: boolean,
): V | undefined {
  const accent = british ? "en-GB" : "en-US";
  const score = (voice: V) =>
    (/natural/i.test(voice.name) ? 8 : 0) +
    (/google/i.test(voice.name) ? 4 : 0) +
    (voice.lang === accent ? 2 : 0) +
    (FEMALE.test(voice.name) ? 1 : 0);
  return voices
    .filter((voice) => voice.lang.startsWith("en"))
    .sort((a, b) => score(b) - score(a))[0];
}

const SILENCE_CHECK_MS = 300;
const QUICK_VOICE = (robotId: string) => `quick-voice:${robotId}`;
const SAMPLE_LINE = "Hello, I am your guide. Shall we look at a painting?";

const englishVoices = () =>
  typeof speechSynthesis === "undefined"
    ? []
    : speechSynthesis.getVoices().filter((voice) => voice.lang.startsWith("en"));

export const voiceLabel = (name: string) =>
  name
    .replace(/^Microsoft /, "")
    .replace(/ Online \(Natural\)/, "")
    .replace(/ - English \((.*)\)$/, " ($1)");

function useEnglishVoices() {
  const [voices, setVoices] = useState(englishVoices);
  useEffect(() => {
    if (typeof speechSynthesis === "undefined") return;
    const update = () => setVoices(englishVoices());
    update();
    speechSynthesis.addEventListener("voiceschanged", update);
    return () => speechSynthesis.removeEventListener("voiceschanged", update);
  }, []);
  return voices;
}

function utter(text: string, robotId: string, onStart: () => void): Promise<void> {
  if (typeof speechSynthesis === "undefined") return Promise.resolve();
  const robot = museum.devices.find((d) => d.id === robotId);
  const british = robot?.kind === "robot" && robot.role === "usher";
  const chosen = localStorage.getItem(QUICK_VOICE(robotId));
  const voices = speechSynthesis.getVoices();
  const voice = voices.find((v) => v.name === chosen) ?? pickVoice(voices, british);
  const kept: SpeechSynthesisUtterance[] = [];
  const say = (sentence: string) =>
    new Promise<void>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(sentence);
      utterance.lang = voice?.lang ?? "en-US";
      if (voice) utterance.voice = voice;
      let began = false;
      const done = () => {
        clearTimeout(giveUp);
        clearInterval(watch);
        resolve();
      };
      const giveUp = setTimeout(done, 4000 + sentence.length * 100);
      const watch = setInterval(() => {
        if (began && !speechSynthesis.speaking && !speechSynthesis.pending) done();
      }, SILENCE_CHECK_MS);
      utterance.onstart = () => {
        began = true;
        onStart();
      };
      kept.push(utterance);
      utterance.onend = done;
      utterance.onerror = done;
      speechSynthesis.speak(utterance);
    });
  return Promise.all(sentences(text).map(say)).then(() => {
    kept.length = 0;
  });
}

export function useSpeaker(robotId: string) {
  const [enabled, setEnabledState] = useState(() => localStorage.getItem(MUTED(robotId)) === null);
  const [speaking, setSpeaking] = useState(false);
  const [kind, setKindState] = useState<VoiceKind>(savedKind);
  const synthesizing = useRef(false);
  const voices = useEnglishVoices();
  const [chosen, setChosen] = useState(() => localStorage.getItem(QUICK_VOICE(robotId)));
  useEffect(() => setChosen(localStorage.getItem(QUICK_VOICE(robotId))), [robotId]);
  const voiceName =
    voices.find((v) => v.name === chosen)?.name ?? pickVoice(voices, false)?.name ?? "";
  const setKind = useCallback((next: VoiceKind) => {
    setKindState(next);
    localStorage.setItem(VOICE_KIND, next);
  }, []);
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
    (text: string, after: Promise<unknown>, run: number): Promise<AudioBuffer | null> =>
      after
        .then(async () => {
          if (run !== generation.current) return null;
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
          synthesizing.current = true;
          await utter(clip.text, robotId, () => {
            if (!live()) return;
            setSpeaking(true);
            started(clip, true);
          });
          if (!live()) return;
          synthesizing.current = false;
          started(clip, false);
          clip.onEnd?.();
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
    [audioContext, robotId],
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
    if (synthesizing.current) speechSynthesis.cancel();
    synthesizing.current = false;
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
      const parts = kind === "quick" ? [text] : speechChunks(text);
      parts.forEach((chunk, i, chunks) => {
        const previous = queue.current.at(-1)?.audio ?? Promise.resolve();
        queue.current.push({
          text: chunk,
          audio:
            kind === "quick"
              ? Promise.resolve(null)
              : fetchClip(chunk, previous, generation.current),
          onStart: i === 0 ? (onStart ?? null) : null,
          onEnd: i === chunks.length - 1 ? (onEnd ?? null) : null,
        });
      });
      if (!running.current) void play(generation.current);
    },
    [enabled, kind, silence, fetchClip, play],
  );

  useEffect(() => silence, [silence]);

  const chooseVoice = useCallback(
    (name: string) => {
      localStorage.setItem(QUICK_VOICE(robotId), name);
      setChosen(name);
      silence();
      void utter(SAMPLE_LINE, robotId, () => {});
    },
    [robotId, silence],
  );

  return {
    supported: true,
    enabled,
    setEnabled,
    kind,
    setKind,
    voices,
    voiceName,
    chooseVoice,
    speaking,
    speak,
    silence,
    duck,
  };
}
