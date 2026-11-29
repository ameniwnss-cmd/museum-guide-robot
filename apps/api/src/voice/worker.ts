import { Kokoro, toWav } from "@museum/voice";

const send = (message: unknown) => process.send?.(message);

const kokoro = await Kokoro.load();
process.on("message", ({ text, voice }: { text: string; voice: string }) => {
  kokoro
    .speak(text, voice)
    .then((audio) => send({ type: "clip", clip: toWav(audio) }))
    .catch((error: unknown) => send({ type: "failed", message: String(error) }));
});
process.on("disconnect", () => process.exit(0));
send({ type: "ready" });
