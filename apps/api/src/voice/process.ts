import { type ChildProcess, fork } from "node:child_process";
import { constants, setPriority } from "node:os";
import { fileURLToPath } from "node:url";
import type { Synthesize } from "./queue.ts";

type Reply =
  | { type: "ready" }
  | { type: "clip"; clip: Uint8Array }
  | { type: "failed"; message: string };

const WORKER = fileURLToPath(new URL("./worker.ts", import.meta.url));

function launch(): Promise<ChildProcess> {
  const child = fork(WORKER, [], {
    serialization: "advanced",
    execArgv: [],
    env: { ...process.env, WATCH_REPORT_DEPENDENCIES: undefined },
  });
  return new Promise((resolve, reject) => {
    child.once("exit", (code) => reject(new Error(`the voice process exited with ${code}`)));
    const onMessage = (reply: Partial<Reply>) => {
      if (reply.type !== "ready") return;
      child.off("message", onMessage);
      try {
        if (child.pid) setPriority(child.pid, constants.priority.PRIORITY_ABOVE_NORMAL);
      } catch {}
      resolve(child);
    };
    child.on("message", onMessage);
  });
}

export async function startVoiceProcess(): Promise<Synthesize> {
  let child: ChildProcess | null = await launch();
  child.once("exit", () => {
    child = null;
  });

  return async (text, voice) => {
    if (!child) {
      child = await launch();
      child.once("exit", () => {
        child = null;
      });
    }
    const worker = child;
    return new Promise<Buffer>((resolve, reject) => {
      const settle = () => {
        worker.off("message", onMessage);
        worker.off("exit", onExit);
      };
      const onMessage = (reply: Partial<Reply>) => {
        if (reply.type !== "clip" && reply.type !== "failed") return;
        settle();
        if (reply.type === "clip" && reply.clip) resolve(Buffer.from(reply.clip));
        else reject(new Error(reply.type === "failed" ? reply.message : "empty clip"));
      };
      const onExit = () => {
        settle();
        reject(new Error("the voice process stopped"));
      };
      worker.on("message", onMessage);
      worker.on("exit", onExit);
      worker.send({ text, voice });
    });
  };
}
