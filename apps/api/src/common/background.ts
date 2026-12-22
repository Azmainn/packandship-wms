import { Injectable } from "@nestjs/common";

/**
 * Work that goes on after its request was answered; shut down waits for it. Only for work
 * that may be lost in a crash, such as a mail the person can ask for again. Money, stock
 * and orders use the outbox instead (`emitEvent`).
 */
@Injectable()
export class BackgroundWork {
  readonly #running = new Set<Promise<unknown>>();

  /** `work` handles its own errors: one that still escapes is dropped here. */
  add(work: Promise<unknown>): void {
    const done = work.catch(() => undefined).finally(() => this.#running.delete(done));
    this.#running.add(done);
  }

  /** Waits for all of it, but never longer than `ms`. */
  async finish(ms = 10_000): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise((done) => (timer = setTimeout(done, ms)));
    await Promise.race([Promise.all(this.#running), late]);
    clearTimeout(timer);
  }
}
