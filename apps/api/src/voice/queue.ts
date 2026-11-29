export type Synthesize = (text: string, voice: string) => Promise<Buffer>;

interface Job {
  readonly key: string;
  readonly text: string;
  readonly voice: string;
  urgent: boolean;
  resolve(clip: Buffer): void;
  reject(error: unknown): void;
}

export class VoiceQueue {
  private readonly synthesize: Synthesize;
  private readonly jobs: Job[] = [];
  private readonly pending = new Map<string, Promise<Buffer>>();
  private running = false;

  constructor(synthesize: Synthesize) {
    this.synthesize = synthesize;
  }

  say(text: string, voice: string, urgent = true): Promise<Buffer> {
    const key = `${voice}|${text}`;
    const pending = this.pending.get(key);
    if (pending) {
      const waiting = this.jobs.find((job) => job.key === key);
      if (waiting) waiting.urgent ||= urgent;
      return pending;
    }
    const promise = new Promise<Buffer>((resolve, reject) => {
      this.jobs.push({ key, text, voice, urgent, resolve, reject });
    });
    this.pending.set(key, promise);
    promise.catch(() => {}).finally(() => this.pending.delete(key));
    void this.drain();
    return promise;
  }

  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    while (this.jobs.length > 0) {
      const index = Math.max(
        0,
        this.jobs.findIndex((job) => job.urgent),
      );
      const [job] = this.jobs.splice(index, 1);
      if (!job) break;
      await this.synthesize(job.text, job.voice).then(job.resolve, job.reject);
    }
    this.running = false;
  }
}
