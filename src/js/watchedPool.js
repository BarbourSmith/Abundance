/**
 * A workerpool pool of one worker that is replaced when it stops responding.
 *
 * The mesh workers run long synchronous OpenCascade calls and download
 * OpenCascade and fonts. If one of those never ended, its task never settled,
 * and every task behind it waited forever. Here a worker that has sent nothing
 * for a while is thrown away and its task is run again on a fresh one. A task
 * that goes on reporting progress can take as long as it needs.
 *
 * Tasks only read shapes, so running one twice is safe.
 *
 * The worker sends events while a task runs (see runTask in meshWorker.ts):
 * {} is a sign of life, {ready} means OpenCascade is loaded, {loadFailed} that
 * it can't be, and {crashed} that its memory may be corrupt.
 */

/** How many workers a task may stall or crash before it fails. */
const MAX_TRIES = 2;

/** How long a worker that hasn't started yet may be silent. */
export const START_SILENCE_MS = 60000;

/** Waits before each new try at a worker that failed to start. */
const START_RETRY_DELAYS_MS = [1000, 3000];

const START_FAILURE =
  "The display engine couldn't start. Check your internet connection, then reload the page.";

export class WatchedPool {
  /**
   * @param {() => object} makePool Makes a workerpool pool of one worker.
   * @param {() => number} silenceMs How long a worker may be silent.
   */
  constructor(makePool, silenceMs) {
    this._makePool = makePool;
    this._silenceMs = silenceMs;
    this._pool = null;
    /** Whether the live worker has loaded OpenCascade. */
    this._ready = false;
    /** Tasks in order; the first one is running. */
    this._tasks = [];
    this._running = false;
  }

  /**
   * Runs a method of the worker, after the tasks already asked for.
   * @param {string} method
   * @param {unknown[]} [args]
   * @returns {Promise<any>}
   */
  exec(method, args = []) {
    return new Promise((resolve, reject) => {
      this._tasks.push({
        method,
        args,
        resolve,
        reject,
        tries: 0,
        startFailures: 0,
      });
      this._next();
    });
  }

  /** The worker's methods as functions, as workerpool's own proxy() gives. */
  async proxy() {
    return new Proxy(
      {},
      {
        get: (_target, method) =>
          // An object with a `then` would be taken for a promise
          typeof method === "string" && method !== "then"
            ? (...args) => this.exec(method, args)
            : undefined,
      },
    );
  }

  _next() {
    if (this._running || this._tasks.length === 0) return;
    this._running = true;
    this._run(this._tasks[0]);
  }

  _finish(task, settle) {
    this._tasks.shift();
    this._running = false;
    settle();
    this._next();
  }

  _run(task) {
    let over = false;
    let damaged = false;
    let timer;
    const end = () => {
      over = true;
      clearTimeout(timer);
    };
    // Watches from now on for a silence of the length allowed
    const watch = () => {
      clearTimeout(timer);
      const limit = this._ready ? this._silenceMs() : START_SILENCE_MS;
      const due = Date.now() + limit;
      timer = setTimeout(() => {
        // Far too late: the computer slept or this page was busy, so the
        // worker may not have been silent at all.
        if (Date.now() - due > 5000) return watch();
        end();
        if (this._ready) this._retry(task, "stopped responding");
        else this._retryStart(task, "no answer");
      }, limit);
    };
    const onEvent = (event) => {
      if (over) return;
      if (event?.ready) this._ready = true;
      if (event?.loadFailed) {
        end();
        // The worker has already tried the download several times
        this._failStart(task, event.loadFailed);
        return;
      }
      if (event?.crashed) {
        if (task.tries + 1 < MAX_TRIES) {
          end();
          this._retry(task, `crashed (${event.crashed})`);
          return;
        }
        // Crashed again: what it can still make is better than nothing
        damaged = true;
      }
      watch();
    };
    const settle = (deliver) => {
      end();
      if (damaged) this._discard();
      this._finish(task, deliver);
    };

    watch();
    this._pool ??= this._makePool();
    let answer;
    try {
      answer = this._pool.exec(task.method, task.args, { on: onEvent });
    } catch (error) {
      // Something that can't be sent to a worker. The pool is left waiting
      // for an answer to it, so it can't be used again.
      damaged = true;
      settle(() => task.reject(error));
      return;
    }
    answer.then(
      (result) => {
        if (!over) settle(() => task.resolve(result));
      },
      (error) => {
        if (over) return;
        // A task's own failure is always an Error. When the worker itself
        // fails, workerpool gives no reason at all.
        if (!(error instanceof Error)) {
          end();
          if (this._ready) this._retry(task, "failed");
          else this._retryStart(task, "its script couldn't be loaded");
          return;
        }
        settle(() => task.reject(error));
      },
    );
  }

  /** Throws the worker away; the next task starts a fresh one. */
  _discard() {
    const pool = this._pool;
    this._pool = null;
    this._ready = false;
    Promise.resolve(pool?.terminate(true)).catch(() => {});
  }

  _retry(task, problem) {
    console.warn(
      `[mesh worker] ${problem} during "${task.method}"; replacing it.`,
    );
    this._discard();
    task.tries += 1;
    if (task.tries < MAX_TRIES) {
      this._run(task);
      return;
    }
    this._finish(task, () =>
      task.reject(
        new Error(`The display engine ${problem} while running this twice.`),
      ),
    );
  }

  _retryStart(task, reason) {
    const delay = START_RETRY_DELAYS_MS[task.startFailures];
    task.startFailures += 1;
    if (delay === undefined) {
      this._failStart(task, reason);
      return;
    }
    console.warn(`[mesh worker] failed to start (${reason}); trying again.`);
    this._discard();
    setTimeout(() => this._run(task), delay);
  }

  /** Fails every task waiting, since none can run. Later ones try again. */
  _failStart(task, reason) {
    console.error(`[mesh worker] couldn't start: ${reason}`);
    this._discard();
    const waiting = this._tasks;
    this._tasks = [];
    this._running = false;
    waiting.forEach((each) => each.reject(new Error(START_FAILURE)));
  }
}
