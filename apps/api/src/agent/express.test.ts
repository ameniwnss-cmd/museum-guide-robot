import { museum } from "@museum/venue";
import { describe, expect, it } from "vitest";
import { parseLines } from "./express.ts";

const stops = museum.exhibits.slice(0, 2).map((e) => ({
  artworkId: e.artworkId,
  title: e.id,
  artist: null,
  exhibitId: e.id,
  minutes: 0.2,
}));
const [first, second] = stops.map((s) => s.artworkId);

describe("parseLines", () => {
  it("keeps the first good line of each work and ignores self-talk and strangers", () => {
    const reply = `${first}|Look at the dots.\n${first}|Wait, I need to fix the ID.\n- ${second}: A quiet room.\n999|Elsewhere.`;
    expect(parseLines(reply, stops)).toEqual(
      new Map([
        [first, "Look at the dots."],
        [second, "A quiet room."],
      ]),
    );
    expect(parseLines(`${second}|Wait, wrong one.`, stops).size).toBe(0);
  });
});
