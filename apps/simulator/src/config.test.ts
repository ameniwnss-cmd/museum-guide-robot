import { describe, expect, it } from "vitest";
import { Env } from "./config.ts";

describe("simulator settings", () => {
  it("turns the default start time into minutes after midnight", () => {
    expect(Env.parse({}).SIM_START).toBe(12 * 60);
  });

  it("parses a configured start time and speed", () => {
    expect(Env.parse({ SIM_START: "16:45", SIM_SPEED: "20" })).toMatchObject({
      SIM_START: 16 * 60 + 45,
      SIM_SPEED: 20,
    });
  });

  it("skips closed hours unless told not to", () => {
    expect(Env.parse({}).SIM_SKIP_CLOSED).toBe(true);
    expect(Env.parse({ SIM_SKIP_CLOSED: "false" }).SIM_SKIP_CLOSED).toBe(false);
  });

  it("rejects an impossible time", () => {
    expect(() => Env.parse({ SIM_START: "25:00" })).toThrow();
  });
});
