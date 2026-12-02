import type {
  RecognitionCandidate,
  SpeechKind,
  TourAction,
  TourPlan,
  TourState,
  VisitorProfile,
} from "@museum/api-contract";
import { type Artwork, artworkById } from "@museum/collection";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../data/api.ts";
import type { HeardLine } from "../data/live.ts";
import { actionsOf, sourcesOf } from "./turn.ts";
import { isNoise, useListener, useSpeaker } from "./voice.ts";

export interface Line {
  id: number;
  from: "visitor" | "robot" | "notice";
  text: string;
  photo?: string;
  guess?: RecognitionCandidate;
  sources?: Artwork[];
  actions?: string[];
  kind?: SpeechKind;
  paced?: boolean;
}

export type Busy = "idle" | "transcribing" | "looking" | "thinking" | "planning";

const NOT_RECOGNISED =
  "I couldn't recognise that painting. It may not be in this room, or try a closer, straighter photo.";

const byArtist = (work: RecognitionCandidate) => (work.artist ? ` by ${work.artist}` : "");

const aboutPainting = (work: RecognitionCandidate) =>
  `This is a photo of "${work.title}"${byArtist(work)}. Tell me about it.`;

function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.message === "agent-busy" || error.message === "speech-busy") {
      return "I'm answering a lot of questions right now. Please ask again in a few seconds.";
    }
    if (error.message === "agent-unavailable") return "My AI brain is not configured.";
    if (error.message === "unknown-conversation") {
      return "I've been restarted and lost our conversation. Tap New visitor to begin again.";
    }
    if (error.message === "tour-conflict" && error.detail) {
      return `I can't do that: ${error.detail}.`;
    }
  }
  return "Something went wrong on my side. Please try again.";
}

export function useGuide(
  robotId: string,
  tours: ReadonlyMap<string, TourState>,
  speech: readonly HeardLine[],
) {
  const [conversation, setConversation] = useState<string | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [typing, setTyping] = useState<number | null>(null);
  const [busy, setBusy] = useState<Busy>("idle");
  const [failed, setFailed] = useState(false);
  const [plan, setPlan] = useState<TourPlan | null>(null);
  const [profile, setProfile] = useState<VisitorProfile | null>(null);
  const nextId = useRef(0);
  const session = useRef(0);
  const asked = useRef(0);
  const interrupts = useRef(0);
  const holdingTalk = useRef(false);
  const speaker = useSpeaker(robotId);
  const live = conversation ? tours.get(conversation) : undefined;
  const touring = live !== undefined && live.phase !== "finished";
  const heard = useRef<{ conversation: string | null; seq: number }>({
    conversation: null,
    seq: 0,
  });

  const add = useCallback((line: Omit<Line, "id">) => {
    const id = nextId.current++;
    setLines((current) => [...current, { ...line, id }]);
    setTyping(line.from === "robot" ? id : null);
  }, []);

  const finishTyping = useCallback((id: number) => {
    setTyping((current) => (current === id ? null : current));
  }, []);

  const report = useCallback(
    (error: unknown) => {
      setFailed(true);
      add({ from: "notice", text: errorText(error) });
    },
    [add],
  );

  const begin = useCallback(async () => {
    const current = ++session.current;
    speaker.silence();
    setLines([]);
    setTyping(null);
    setPlan(null);
    setProfile(null);
    setFailed(false);
    setBusy("idle");
    setConversation(null);
    try {
      const { id } = await api.startConversation(robotId);
      if (current === session.current) setConversation(id);
    } catch (error) {
      if (current === session.current) report(error);
    }
  }, [robotId, report, speaker.silence]);

  useEffect(() => {
    if (robotId) void begin();
  }, [robotId, begin]);

  useEffect(() => {
    const latest = speech.at(-1)?.seq ?? 0;
    if (heard.current.conversation !== conversation) {
      heard.current = { conversation, seq: latest };
      return;
    }
    const fresh = speech.filter((h) => h.seq > heard.current.seq);
    heard.current.seq = latest;
    for (const { line } of fresh) {
      if (line.conversationId !== conversation) continue;
      if (holdingTalk.current) {
        add({ from: "robot", text: line.text, kind: line.kind });
        continue;
      }
      const report = (state: "queued" | "started" | "finished") => {
        api.voice(line.conversationId, state).catch(() => {});
      };
      if (speaker.enabled) report("queued");
      const artwork = line.artworkId ? artworkById(line.artworkId) : undefined;
      speaker.speak(line.text, {
        queued: true,
        onEnd: () => report("finished"),
        onStart: (heard) => {
          if (heard) report("started");
          add({
            from: "robot",
            text: line.text,
            kind: line.kind,
            sources: artwork ? [artwork] : undefined,
            paced: heard,
          });
        },
      });
    }
  }, [speech, conversation, add, speaker]);

  const tourAction = async (action: TourAction) => {
    if (!conversation) return;
    if (action === "continue" || action === "back" || action === "end") speaker.silence();
    try {
      await api.tourAction(conversation, action);
    } catch (error) {
      add({ from: "notice", text: errorText(error) });
    }
  };

  const ask = async (text: string, shown?: Omit<Line, "id" | "from">) => {
    const question = text.trim();
    if (!question || !conversation || (busy !== "idle" && !shown)) return;
    const current = session.current;
    const turnNumber = ++asked.current;
    speaker.silence();
    const heardSoFar = interrupts.current;
    add({ from: "visitor", ...(shown ?? { text: question }) });
    setBusy("thinking");
    setFailed(false);
    try {
      const turn = await api.say(conversation, question);
      if (current !== session.current) return;
      setPlan(turn.tour);
      setProfile(turn.profile);
      if (turnNumber !== asked.current) return;
      if (heardSoFar !== interrupts.current) {
        add({
          from: "robot",
          text: turn.reply,
          sources: sourcesOf(turn),
          actions: actionsOf(turn),
        });
        return;
      }
      const report = (state: "queued" | "started" | "finished") => {
        api.voice(conversation, state).catch(() => {});
      };
      if (speaker.enabled) report("queued");
      speaker.speak(turn.reply, {
        onEnd: () => report("finished"),
        onStart: (heard) => {
          if (heard) report("started");
          if (current !== session.current) return;
          setBusy("idle");
          add({
            from: "robot",
            text: turn.reply,
            sources: sourcesOf(turn),
            actions: actionsOf(turn),
            paced: heard,
          });
        },
      });
    } catch (error) {
      if (current === session.current && turnNumber === asked.current) {
        setBusy("idle");
        report(error);
      }
    }
  };

  const startTour = (interests: string, minutes: number) =>
    ask(`I'd like a ${minutes}-minute tour${interests ? `, I'm interested in ${interests}` : ""}.`);

  const latestAsk = useRef(ask);
  latestAsk.current = ask;
  const idle = useRef(true);
  idle.current = busy === "idle" && conversation !== null;

  const interrupt = () => {
    interrupts.current++;
    speaker.silence();
    setTyping(null);
    setBusy("idle");
    idle.current = conversation !== null;
  };

  const listener = useListener({
    onInterrupt: interrupt,
    onUtterance: async (audio) => {
      if (!idle.current) return;
      idle.current = false;
      setBusy("transcribing");
      try {
        const text = (await api.transcribe(audio)).text.trim();
        if (isNoise(text)) {
          setBusy("idle");
          return;
        }
        await latestAsk.current(text, { text });
      } catch (error) {
        setBusy("idle");
        report(error);
      }
    },
  });

  holdingTalk.current = listener.holding;

  const wasSpeaking = useRef(false);
  useEffect(() => {
    if (wasSpeaking.current && !speaker.speaking) setTyping(null);
    wasSpeaking.current = speaker.speaking;
  }, [speaker.speaking]);

  const showPhoto = async (file: File) => {
    const photo = URL.createObjectURL(file);
    setBusy("looking");
    try {
      const { match, candidates } = await api.recognize(file);
      if (match) {
        await ask(aboutPainting(match), { text: "What's this painting?", photo });
        return;
      }
      add({ from: "visitor", text: "What's this painting?", photo });
      const guess = candidates[0];
      add(
        guess
          ? {
              from: "notice",
              text: `I'm not sure. Is it “${guess.title}”${byArtist(guess)}?`,
              guess,
            }
          : { from: "notice", text: NOT_RECOGNISED },
      );
    } catch (error) {
      report(error);
    } finally {
      setBusy("idle");
    }
  };

  const answerGuess = (line: Line, yes: boolean) => {
    setLines((current) => current.map((l) => (l.id === line.id ? { ...l, guess: undefined } : l)));
    if (!line.guess) return;
    if (yes) void ask(aboutPainting(line.guess), { text: `Yes, it's “${line.guess.title}”` });
    else add({ from: "notice", text: NOT_RECOGNISED });
  };

  return {
    conversation,
    lines,
    typing,
    finishTyping,
    busy,
    failed,
    plan: live?.plan ?? plan,
    live,
    touring,
    profile,
    speaker,
    listener,
    speaking: speaker.speaking || typing !== null,
    ready: conversation !== null && busy === "idle",
    begin,
    ask,
    startTour,
    tourAction,
    showPhoto,
    answerGuess,
  };
}

export type Guide = ReturnType<typeof useGuide>;
