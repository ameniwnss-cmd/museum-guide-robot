import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "staff";
export const SESSION_HOURS = 12;
export const MIN_PASSWORD_CHARS = 8;
export const MIN_SECRET_CHARS = 32;
const KEY_BYTES = 32;
const SALT_BYTES = 16;

export interface StaffSettings {
  readonly user?: string | undefined;
  readonly passwordHash?: string | undefined;
  readonly secret?: string | undefined;
  readonly now?: () => number;
}

const derive = (password: string, salt: Buffer) => scryptSync(password, salt, KEY_BYTES);

export function hashPassword(password: string, salt = randomBytes(SALT_BYTES)): string {
  return `scrypt:${salt.toString("base64url")}:${derive(password, salt).toString("base64url")}`;
}

export const newSecret = () => randomBytes(KEY_BYTES).toString("base64url");

function same(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export function passwordMatches(password: string, stored: string): boolean {
  const [scheme, salt, key] = stored.split(":");
  if (scheme !== "scrypt" || !salt || !key) return false;
  return same(derive(password, Buffer.from(salt, "base64url")), Buffer.from(key, "base64url"));
}

function cookieValue(header: string | undefined, name: string): string | null {
  for (const part of header?.split(";") ?? []) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

const cookie = (value: string, maxAge: number) =>
  `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;

export class StaffAuth {
  private readonly user: string;
  private readonly passwordHash: string | null;
  private readonly secret: string | null;
  private readonly now: () => number;

  constructor(settings: StaffSettings = {}) {
    this.user = settings.user || "staff";
    this.passwordHash = settings.passwordHash || null;
    const secret = settings.secret ?? "";
    this.secret = secret.length >= MIN_SECRET_CHARS ? secret : null;
    this.now = settings.now ?? Date.now;
  }

  get canSignIn(): boolean {
    return this.secret !== null && this.passwordHash !== null;
  }

  signIn(user: string, password: string): string | null {
    if (!this.secret || !this.passwordHash) return null;
    const known = passwordMatches(password, this.passwordHash);
    if (!known || user !== this.user) return null;
    const expires = this.now() + SESSION_HOURS * 3_600_000;
    const body = Buffer.from(JSON.stringify({ user, expires })).toString("base64url");
    return cookie(`${body}.${this.sign(body, this.secret)}`, SESSION_HOURS * 3600);
  }

  signOut(): string {
    return cookie("", 0);
  }

  expiry(cookieHeader: string | undefined): number | null {
    if (!this.secret) return null;
    const [body, signature] = cookieValue(cookieHeader, SESSION_COOKIE)?.split(".") ?? [];
    if (!body || !signature) return null;
    if (!same(Buffer.from(signature), Buffer.from(this.sign(body, this.secret)))) return null;
    try {
      const { expires } = JSON.parse(Buffer.from(body, "base64url").toString()) as {
        expires?: unknown;
      };
      return typeof expires === "number" && expires > this.now() ? expires : null;
    } catch {
      return null;
    }
  }

  isStaff(cookieHeader: string | undefined): boolean {
    return this.expiry(cookieHeader) !== null;
  }

  private sign(body: string, secret: string): string {
    return createHmac("sha256", secret).update(body).digest("base64url");
  }
}
