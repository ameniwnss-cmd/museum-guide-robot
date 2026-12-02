import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { hashPassword, MIN_PASSWORD_CHARS, newSecret } from "../packages/api-contract/src/auth.ts";

const envFile = new URL("../.env", import.meta.url);

let muted = false;
const output = new Writable({
  write(chunk, _encoding, done) {
    if (!muted) process.stdout.write(chunk);
    done();
  },
});
const input = createInterface({ input: process.stdin, output, terminal: true });

const ask = (question: string) =>
  new Promise<string>((resolve) => {
    muted = false;
    input.question(question, (answer) => {
      muted = false;
      process.stdout.write("\n");
      resolve(answer);
    });
    muted = true;
  });

function withSetting(text: string, name: string, value: string): string {
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}=.*$`, "m");
  if (pattern.test(text)) return text.replace(pattern, line);
  return `${text.replace(/\n*$/, "\n")}${line}\n`;
}

const password = await ask(`New staff password (at least ${MIN_PASSWORD_CHARS} characters): `);
const again = await ask("Type it again: ");
input.close();

if (password.length < MIN_PASSWORD_CHARS || password !== again) {
  console.error(password === again ? "Too short." : "The two passwords differ.");
  process.exit(1);
}

const current = existsSync(envFile) ? readFileSync(envFile, "utf8") : "";
let next = withSetting(current, "STAFF_PASSWORD_HASH", hashPassword(password));
next = withSetting(next, "AUTH_SECRET", newSecret());
writeFileSync(envFile, next);
console.log('Saved to .env. Sign in as "staff" after restarting the API and the simulator.');
