import { describe, expect, it } from "vitest";
import { toWav, trimSilence } from "./kokoro.ts";
import { normalize, pieces, sentences, speechChunks } from "./text.ts";

describe("normalize", () => {
  it("reads years and date ranges the way a guide says them", () => {
    expect(normalize("painted in 1906")).toBe("painted in 19 oh 6");
    expect(normalize("from 1884–86")).toBe("from 18 84 to 86");
    expect(normalize("the 1880s")).toBe("the 18 80s");
    expect(normalize("around 1900")).toBe("around 19 hundred");
  });

  it("straightens quotes and odd hyphens", () => {
    expect(normalize("“Toulouse‑Lautrec’s” work")).toBe('"Toulouse-Lautrec\'s" work');
  });
});

describe("pieces", () => {
  it("keeps punctuation apart from the words to pronounce", () => {
    expect(pieces("Hello, world!")).toEqual([
      { text: "Hello", punctuation: false },
      { text: ", ", punctuation: true },
      { text: "world", punctuation: false },
      { text: "!", punctuation: true },
    ]);
  });
});

describe("sentences", () => {
  it("splits a reply so the first sentence can be spoken right away", () => {
    expect(sentences("Here it is. Notice the light! What do you see?")).toEqual([
      "Here it is. Notice the light!",
      "What do you see?",
    ]);
  });

  it("does not split after an initial or a decimal", () => {
    expect(sentences("It measures 2.5 metres across, roughly.")).toHaveLength(1);
  });
});

describe("toWav", () => {
  it("writes a mono 16-bit wave file", () => {
    const wav = toWav({ samples: new Float32Array([0, 1, -1]), sampleRate: 24_000 });
    expect(wav.subarray(0, 4).toString()).toBe("RIFF");
    expect(wav.readUInt32LE(24)).toBe(24_000);
    expect(wav.length).toBe(44 + 6);
    expect(wav.readInt16LE(46)).toBe(32767);
  });
});

describe("trimSilence", () => {
  it("keeps only a short breath of silence around the speech", () => {
    const samples = new Float32Array(1000);
    samples.fill(0.5, 400, 500);
    const trimmed = trimSilence({ samples, sampleRate: 100 });
    expect(trimmed.samples.length).toBe(5 + 100 + 12);
    expect(trimSilence({ samples: new Float32Array(10), sampleRate: 100 }).samples.length).toBe(0);
  });
});

describe("speechChunks", () => {
  it("speaks the first sentence alone, then the rest in as few pieces as fit", () => {
    const text =
      "Here is Water Lilies. Monet painted it in 1906. There is no horizon. Look at the light.";
    expect(speechChunks(text)).toEqual([
      "Here is Water Lilies.",
      "Monet painted it in 1906. There is no horizon. Look at the light.",
    ]);
    expect(speechChunks(text, 30)).toEqual([
      "Here is Water Lilies.",
      "Monet painted it in 1906.",
      "There is no horizon.",
      "Look at the light.",
    ]);
    expect(speechChunks("")).toEqual([]);
  });
});
