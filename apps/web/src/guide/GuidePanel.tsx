import type { VisitorProfile } from "@museum/api-contract";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { useNow } from "../data/hooks.ts";
import type { HungWork } from "../scene/works.ts";
import { type Mood, statusCaption } from "./presence.ts";
import type { Guide, Line } from "./useGuide.ts";
import { voiceLabel } from "./voice.ts";

const TYPE_INTERVAL_MS = 28;
const CHAT_HIDDEN = "chat-hidden";
const SPOKEN_INTERVAL_MS = 120;
const TOUR_MINUTES = [10, 15, 20, 30];
const DEFAULT_INTERESTS = "Impressionist highlights";

const STARTERS = [
  { label: "I love Impressionism", question: "I have 20 minutes and I love Impressionism" },
  { label: "Van Gogh's bedroom", question: "Did Van Gogh paint his bedroom?" },
  { label: "Is it crowded?", question: "How crowded is the gallery right now?" },
  { label: "Where is the Mona Lisa?", question: "Where can I see the Mona Lisa?" },
];

const questionsAbout = (subject: string) => [
  { label: "The technique", question: `How was ${subject} painted?` },
  { label: "The artist", question: `Who painted ${subject}?` },
  { label: "How it's protected", question: `How do you protect ${subject}?` },
  { label: "A fun fact", question: `Tell me a fun fact about ${subject}.` },
];

const AUDIENCE: Record<VisitorProfile["audience"], string> = {
  general: "General visitor",
  children: "Children",
  expert: "Art expert",
};

function Typed({ text, paced, onDone }: { text: string; paced: boolean; onDone: () => void }) {
  const [shown, setShown] = useState(0);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (shown >= text.length) {
      done.current();
      return;
    }
    const timer = setTimeout(
      () => setShown(shown + 2),
      paced ? SPOKEN_INTERVAL_MS : TYPE_INTERVAL_MS,
    );
    return () => clearTimeout(timer);
  }, [shown, text, paced]);
  return (
    <>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true">
        {text.slice(0, shown)}
        {shown < text.length && <span className="caret" />}
      </span>
    </>
  );
}

function Bubble({ line, guide }: { line: Line; guide: Guide }) {
  return (
    <div className={`line from-${line.from}${line.kind ? ` speech-${line.kind}` : ""}`}>
      {line.photo && <img className="line-photo" src={line.photo} alt="Painting you showed" />}
      <p>
        {guide.typing === line.id ? (
          <Typed
            text={line.text}
            paced={line.paced === true}
            onDone={() => guide.finishTyping(line.id)}
          />
        ) : (
          line.text
        )}
      </p>
      {line.guess && (
        <div className="line-meta">
          <button
            type="button"
            disabled={!guide.ready}
            onClick={() => guide.answerGuess(line, true)}
          >
            Yes
          </button>
          <button type="button" onClick={() => guide.answerGuess(line, false)}>
            No
          </button>
        </div>
      )}
      {((line.actions?.length ?? 0) > 0 || (line.sources?.length ?? 0) > 0) && (
        <div className="line-meta">
          {line.actions?.map((action) => (
            <span key={action} className="tag">
              {action}
            </span>
          ))}
          {line.sources?.map((artwork) => (
            <a key={artwork.id} href={artwork.url} target="_blank" rel="noreferrer">
              Source: {artwork.title}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

function Transcript({ guide }: { guide: Guide }) {
  const box = useRef<HTMLDivElement>(null);
  const newest = guide.lines.at(-1)?.id;
  useEffect(() => {
    const element = box.current;
    if (!element || newest === undefined) return;
    element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
    const observer = new MutationObserver(() => {
      element.scrollTop = element.scrollHeight;
    });
    observer.observe(element, { subtree: true, characterData: true, childList: true });
    return () => observer.disconnect();
  }, [newest]);

  return (
    <div className="transcript" ref={box} aria-live="polite">
      {guide.lines.length === 0 && (
        <p className="from-robot greeting">
          Hello! I guide visitors through these eight paintings. Start a tour, or just ask me
          something.
        </p>
      )}
      {guide.lines.map((line) => (
        <Bubble key={line.id} line={line} guide={guide} />
      ))}
      {guide.busy === "thinking" && <p className="thinking-dots">…</p>}
    </div>
  );
}

function Memory({ profile }: { profile: VisitorProfile }) {
  const facts = [
    ...(profile.audience === "general" ? [] : [AUDIENCE[profile.audience]]),
    ...(profile.brief ? ["Prefers short answers"] : []),
    ...profile.liked.map((work) => `Liked ${work.title}`),
    ...profile.notes,
  ];
  if (facts.length === 0) return null;
  return (
    <div className="memory">
      <span>Remembers</span>
      {facts.map((fact) => (
        <span key={fact} className="tag">
          {fact}
        </span>
      ))}
    </div>
  );
}

function TourBar({ guide }: { guide: Guide }) {
  const { live, plan, touring, ready } = guide;
  const [interests, setInterests] = useState(DEFAULT_INTERESTS);
  const [minutes, setMinutes] = useState(15);

  if (!touring || !live || !plan) {
    return (
      <form
        className="tour-bar"
        onSubmit={(event) => {
          event.preventDefault();
          void guide.startTour(interests.trim() || DEFAULT_INTERESTS, minutes);
        }}
      >
        <input
          value={interests}
          maxLength={200}
          aria-label="What would you like to see?"
          onChange={(event) => setInterests(event.target.value)}
        />
        <select
          value={minutes}
          aria-label="Tour length"
          onChange={(event) => setMinutes(Number(event.target.value))}
        >
          {TOUR_MINUTES.map((m) => (
            <option key={m} value={m}>
              {m} min
            </option>
          ))}
        </select>
        <button type="submit" className="accent" disabled={!ready}>
          Start tour
        </button>
      </form>
    );
  }

  const busy = live.phase === "walking" || live.phase === "answering";
  return (
    <div className="tour-bar">
      <span className="tour-count">
        Stop {plan.current + 1} of {plan.stops.length} · {Math.round(plan.minutes)} min
      </span>
      <button
        type="button"
        disabled={plan.current === 0 || live.phase === "answering"}
        onClick={() => void guide.tourAction("back")}
      >
        Back
      </button>
      {live.phase === "paused" ? (
        <button type="button" onClick={() => void guide.tourAction("resume")}>
          Resume
        </button>
      ) : (
        <button
          type="button"
          disabled={live.phase === "waiting"}
          onClick={() => void guide.tourAction("pause")}
        >
          Pause
        </button>
      )}
      <button type="button" onClick={() => void guide.tourAction("end")}>
        End
      </button>
      <button
        type="button"
        className="accent"
        disabled={busy}
        onClick={() => void guide.tourAction("continue")}
      >
        {live.phase === "waiting" ? "Try again" : "Continue →"}
      </button>
    </div>
  );
}

const MIC = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" strokeLinecap="round" />
  </svg>
);

const CAMERA = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d="M4 8h3l2-3h6l2 3h3v11H4z" strokeLinejoin="round" />
    <circle cx="12" cy="13" r="3.5" />
  </svg>
);

const MUTED = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3M4 4l16 16" strokeLinecap="round" />
  </svg>
);

const typesInto = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  target.closest("input, textarea, select, button, a, [contenteditable]") !== null;

function HoldToTalk({ guide }: { guide: Guide }) {
  const { holding, hold, release, state } = guide.listener;
  const unavailable = state === "unavailable" || !guide.conversation;
  const replying = guide.speaking || guide.busy !== "idle";

  useEffect(() => {
    if (unavailable) return;
    const down = (event: KeyboardEvent) => {
      if (event.code !== "Space" || typesInto(event.target)) return;
      event.preventDefault();
      if (!event.repeat) void hold();
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") release();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", release);
    };
  }, [unavailable, hold, release]);

  const label = holding
    ? "Listening… release to send"
    : replying
      ? "Hold to interrupt (space)"
      : "Hold to talk (space)";

  return (
    <button
      type="button"
      className={`hold-talk${holding ? " holding" : ""}`}
      disabled={unavailable}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        void hold();
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onContextMenu={(event) => event.preventDefault()}
    >
      {label}
    </button>
  );
}

function Composer({ guide }: { guide: Guide }) {
  const [draft, setDraft] = useState("");
  const photoInput = useRef<HTMLInputElement>(null);
  const { listener, ready } = guide;
  const handsFree = listener.state === "listening" || listener.state === "hearing";
  const micLabel =
    listener.state === "unavailable"
      ? "Microphone not available"
      : handsFree
        ? "Mute the microphone"
        : "Talk hands-free";

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready || !draft.trim()) return;
    void guide.ask(draft);
    setDraft("");
  };

  return (
    <form className="composer" onSubmit={submit}>
      <button
        type="button"
        className={`round mic-${listener.state}`}
        disabled={listener.state === "unavailable" || listener.state === "starting"}
        onClick={() => void (handsFree ? listener.stop() : listener.start())}
        aria-pressed={handsFree}
        aria-label={micLabel}
        title={micLabel}
      >
        {handsFree ? MIC : MUTED}
      </button>
      <button
        type="button"
        className="round"
        disabled={!ready}
        onClick={() => photoInput.current?.click()}
        aria-label="Show the robot a painting"
        title="Show the robot a painting"
      >
        {CAMERA}
      </button>
      <input
        ref={photoInput}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void guide.showPhoto(file);
        }}
      />
      <div className="ask">
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Ask Ami a question…"
          aria-label="Ask Ami a question"
          disabled={!guide.conversation}
          maxLength={1000}
        />
        <button type="submit" disabled={!ready || draft.trim() === ""}>
          Ask
        </button>
      </div>
    </form>
  );
}

interface GuidePanelProps {
  guide: Guide;
  mood: Mood;
  focus: HungWork | undefined;
}

export function GuidePanel({ guide, mood, focus }: GuidePanelProps) {
  const now = useNow(500);
  const { plan, live, touring } = guide;
  const subject = touring ? "this work" : focus ? `"${focus.artwork.title}"` : null;
  const chips = subject ? questionsAbout(subject) : STARTERS;
  const [open, setOpen] = useState(() => localStorage.getItem(CHAT_HIDDEN) === null);
  const show = (next: boolean) => {
    setOpen(next);
    if (next) localStorage.removeItem(CHAT_HIDDEN);
    else localStorage.setItem(CHAT_HIDDEN, "1");
  };

  return (
    <>
      {!open && (
        <button type="button" className="guide-show pill" onClick={() => show(true)}>
          💬 Chat with Ami
        </button>
      )}
      <section className="guide" aria-label="Talk to Ami" hidden={!open}>
        {plan && plan.stops.length > 0 && (
          <div className="progress" aria-hidden="true">
            {plan.stops.map((stop, index) => (
              <span
                key={stop.artworkId}
                title={stop.title}
                className={
                  live?.phase === "finished" || (touring && index < plan.current)
                    ? "done"
                    : touring && index === plan.current
                      ? "current"
                      : ""
                }
              />
            ))}
          </div>
        )}
        <header className="guide-header">
          <div className={`voice-bars${guide.speaking ? " talking" : ""}`} aria-hidden="true">
            <span />
            <span />
            <span />
            <span />
          </div>
          <div className="guide-title">
            <p>
              Ami <em>your guide</em>
            </p>
            <p className="guide-status">{statusCaption(mood, now)}</p>
          </div>
          {guide.speaker.kind === "quick" && guide.speaker.voices.length > 0 && (
            <select
              className="voice-pick"
              aria-label="Ami's voice"
              value={guide.speaker.voiceName}
              onChange={(event) => guide.speaker.chooseVoice(event.target.value)}
            >
              {guide.speaker.voices.map((voice) => (
                <option key={voice.name} value={voice.name}>
                  {voiceLabel(voice.name)}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            className="ghost"
            title="Quick starts at once. Studio sounds richer but takes longer."
            onClick={() => {
              guide.speaker.silence();
              guide.speaker.setKind(guide.speaker.kind === "quick" ? "studio" : "quick");
            }}
          >
            {guide.speaker.kind === "quick" ? "Quick voice" : "Studio voice"}
          </button>
          <button type="button" className="ghost" onClick={() => void guide.begin()}>
            New visitor
          </button>
          <button type="button" className="ghost" onClick={() => show(false)}>
            Hide
          </button>
        </header>
        <Transcript guide={guide} />
        {guide.profile && <Memory profile={guide.profile} />}
        <div className="chips">
          {chips.map((chip) => (
            <button
              key={chip.label}
              type="button"
              disabled={!guide.ready}
              onClick={() => void guide.ask(chip.question)}
            >
              {chip.label}
            </button>
          ))}
        </div>
        <Composer guide={guide} />
        <HoldToTalk guide={guide} />
        <TourBar guide={guide} />
      </section>
    </>
  );
}
