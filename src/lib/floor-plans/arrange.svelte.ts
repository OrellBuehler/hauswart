import type { Placement } from "./geometry.ts";

export type Placed = Placement & { id: string };

const SAVE_AFTER_MS = 600;

/**
 * Where the shapes of a plan are shown while they are moved: a change stays on screen until it is saved,
 * and the old place returns when saving fails. Saves go out one after the other, in the order made.
 */
export class Arrangement {
  #drafts = $state.raw<Record<string, Placement>>({});
  #saving = $state(0);
  #timers: Record<string, ReturnType<typeof setTimeout>> = {};
  #queue: Promise<void> = Promise.resolve();
  #save: (id: string, placement: Placement) => Promise<void>;
  #failed: (err: unknown) => void;

  constructor(
    save: (id: string, placement: Placement) => Promise<void>,
    failed: (err: unknown) => void,
  ) {
    this.#save = save;
    this.#failed = failed;
  }

  get saving(): boolean {
    return this.#saving > 0;
  }

  placement(shape: Placed): Placement {
    return this.#drafts[shape.id] ?? shape;
  }

  /** Shows a shape somewhere else without saving it yet. */
  move(id: string, placement: Placement): void {
    this.#drafts = { ...this.#drafts, [id]: placement };
  }

  /** Drops a change that is not on its way to the server, e.g. of a cancelled drag. */
  revert(id: string): void {
    this.#stopTimer(id);
    this.#drop(id);
  }

  /** Saves after a pause, so that a run of arrow keys is one request. */
  commitSoon(id: string): void {
    this.#stopTimer(id);
    this.#timers[id] = setTimeout(() => void this.commit(id), SAVE_AFTER_MS);
  }

  commit(id: string): Promise<void> {
    this.#stopTimer(id);
    const draft = this.#drafts[id];
    if (!draft) return this.#queue;
    this.#saving += 1;
    this.#queue = this.#queue.then(async () => {
      try {
        await this.#save(id, draft);
      } catch (err) {
        this.#failed(err);
      } finally {
        // a later move of the same shape stays shown until its own save
        if (this.#drafts[id] === draft) this.#drop(id);
        this.#saving -= 1;
      }
    });
    return this.#queue;
  }

  /** Saves what still waits for its pause. */
  flush(): void {
    for (const id of Object.keys(this.#timers)) void this.commit(id);
  }

  #stopTimer(id: string): void {
    clearTimeout(this.#timers[id]);
    delete this.#timers[id];
  }

  #drop(id: string): void {
    this.#drafts = Object.fromEntries(
      Object.entries(this.#drafts).filter(([key]) => key !== id),
    );
  }
}
