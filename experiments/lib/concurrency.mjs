import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";

function abortError() {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

export function boundedConcurrency(override = process.env.ROPE_EXPERIMENT_CONCURRENCY) {
  const text = override?.trim();
  if (text) {
    const value = Number(text);
    if (!Number.isInteger(value) || value < 1) throw new Error("concurrency must be a positive integer");
    return value;
  }
  return Math.max(1, Math.min(4, availableParallelism() - 1));
}

export function createRunner() {
  const active = new Set();
  const controller = new AbortController();
  let interrupt = null;

  function abort(signal) {
    if (interrupt) return;
    interrupt = signal;
    controller.abort();
    for (const child of active) {
      try {
        child.kill("SIGTERM");
      } catch {
        // Child may have just exited.
      }
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Child already exited.
        }
      }, 200);
      timer.unref();
    }
  }

  const onSigint = () => abort("SIGINT");
  const onSigterm = () => abort("SIGTERM");

  return {
    signal: controller.signal,
    interrupted() {
      return interrupt;
    },
    exitCode() {
      return interrupt === "SIGINT" ? 130 : 143;
    },
    listenSignals() {
      process.once("SIGINT", onSigint);
      process.once("SIGTERM", onSigterm);
    },
    disposeSignals() {
      process.removeListener("SIGINT", onSigint);
      process.removeListener("SIGTERM", onSigterm);
    },
    abort,
    activeCount() {
      return active.size;
    },
    spawn(command, args, options = {}) {
      if (interrupt) return Promise.reject(abortError());
      return new Promise((resolve) => {
        const child = spawn(command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
        active.add(child);
        let stdout = "";
        let stderr = "";
        let error = null;
        let settled = false;
        const finish = (status, signal) => {
          if (settled) return;
          settled = true;
          active.delete(child);
          if (interrupt) {
            resolve({ rejected: abortError() });
            return;
          }
          resolve({ status, signal: signal ?? null, stdout, stderr, error });
        };
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk) => {
          stderr += chunk;
        });
        child.on("error", (spawnError) => {
          error = spawnError;
          finish(null, null);
        });
        child.on("close", (status, signal) => finish(status, signal));
      }).then((result) => {
        if (result.rejected) throw result.rejected;
        return result;
      });
    },
  };
}

const defaultRunner = createRunner();

export function installInterruptHandling() {
  defaultRunner.listenSignals();
  return defaultRunner;
}

export function spawnAsync(command, args, options = {}) {
  return defaultRunner.spawn(command, args, options);
}

export async function runBounded(items, worker, { concurrency = boundedConcurrency(), signal } = {}) {
  if (!Number.isInteger(concurrency) || concurrency < 1) throw new Error("concurrency must be a positive integer");
  if (signal?.aborted) throw abortError();
  const results = new Array(items.length);
  if (items.length === 0) return results;

  return new Promise((resolve, reject) => {
    let next = 0;
    let active = 0;
    let firstError = null;
    let settled = false;

    const finishIfDone = () => {
      if (settled) return;
      if (firstError && active === 0) {
        settled = true;
        reject(firstError);
      } else if (!firstError && next >= items.length && active === 0) {
        settled = true;
        resolve(results);
      }
    };

    const launch = () => {
      if (settled) return;
      if (firstError) {
        finishIfDone();
        return;
      }
      while (active < concurrency && next < items.length) {
        const index = next++;
        active += 1;
        Promise.resolve()
          .then(() => worker(items[index], index))
          .then(
            (value) => {
              results[index] = value;
            },
            (error) => {
              if (!firstError) firstError = error;
            },
          )
          .finally(() => {
            active -= 1;
            if (firstError) finishIfDone();
            else if (next >= items.length && active === 0) finishIfDone();
            else launch();
          });
      }
      finishIfDone();
    };

    signal?.addEventListener(
      "abort",
      () => {
        if (!firstError) firstError = abortError();
        if (active === 0) finishIfDone();
      },
      { once: true },
    );
    launch();
  });
}
