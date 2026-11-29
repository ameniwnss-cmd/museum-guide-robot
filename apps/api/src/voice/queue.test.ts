import { describe, expect, it } from "vitest";
import { VoiceQueue } from "./queue.ts";

describe("VoiceQueue", () => {
  it("speaks one clip at a time and lets a live request pass prepared ones", async () => {
    const order: string[] = [];
    const queue = new VoiceQueue(async (text) => {
      order.push(text);
      await new Promise((resolve) => setTimeout(resolve, 1));
      return Buffer.from(text);
    });
    const all = [
      queue.say("a", "v", false),
      queue.say("b", "v", false),
      queue.say("c", "v", false),
      queue.say("live", "v"),
      queue.say("c", "v"),
    ];
    expect((await Promise.all(all)).map(String)).toEqual(["a", "b", "c", "live", "c"]);
    expect(order).toEqual(["a", "c", "live", "b"]);
  });

  it("carries on after a clip fails", async () => {
    const queue = new VoiceQueue(async (text) => {
      if (text === "bad") throw new Error("no");
      return Buffer.from(text);
    });
    const bad = queue.say("bad", "v");
    const good = queue.say("good", "v");
    await expect(bad).rejects.toThrow("no");
    expect(String(await good)).toBe("good");
  });
});
