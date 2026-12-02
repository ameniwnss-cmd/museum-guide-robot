import { describe, expect, it } from "vitest";
import {
  hashPassword,
  newSecret,
  passwordMatches,
  SESSION_COOKIE,
  SESSION_HOURS,
  StaffAuth,
} from "./auth.ts";

const secret = newSecret();
const passwordHash = hashPassword("correct horse");
const header = (setCookie: string | null) => setCookie?.split(";")[0] ?? "";

describe("staff sign-in", () => {
  it("never stores the password itself", () => {
    expect(passwordHash).not.toContain("correct horse");
    expect(passwordMatches("correct horse", passwordHash)).toBe(true);
    expect(passwordMatches("wrong horse", passwordHash)).toBe(false);
  });

  it("accepts the right user and password with a protected cookie", () => {
    const auth = new StaffAuth({ passwordHash, secret });
    const setCookie = auth.signIn("staff", "correct horse");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    expect(auth.isStaff(header(setCookie))).toBe(true);
  });

  it("rejects a wrong password or user", () => {
    const auth = new StaffAuth({ passwordHash, secret });
    expect(auth.signIn("staff", "nope")).toBeNull();
    expect(auth.signIn("admin", "correct horse")).toBeNull();
  });

  it("rejects a cookie that was edited or signed with another secret", () => {
    const auth = new StaffAuth({ passwordHash, secret });
    const mine = header(auth.signIn("staff", "correct horse"));
    expect(auth.isStaff(`${mine}x`)).toBe(false);
    expect(new StaffAuth({ secret: newSecret() }).isStaff(mine)).toBe(false);
    expect(auth.isStaff(`${SESSION_COOKIE}=anything.else`)).toBe(false);
  });

  it("expires the session", () => {
    let now = 0;
    const auth = new StaffAuth({ passwordHash, secret, now: () => now });
    const mine = header(auth.signIn("staff", "correct horse"));
    now = SESSION_HOURS * 3_600_000 + 1;
    expect(auth.isStaff(mine)).toBe(false);
  });

  it("stays locked until it is set up", () => {
    const auth = new StaffAuth();
    expect(auth.canSignIn).toBe(false);
    expect(auth.signIn("staff", "")).toBeNull();
    expect(auth.isStaff(`${SESSION_COOKIE}=a.b`)).toBe(false);
  });
});
