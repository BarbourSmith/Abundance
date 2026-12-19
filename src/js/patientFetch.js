/** How long a download may go without sending anything before it's given up. */
export const STALL_TIMEOUT_MS = 20000;

const timeoutError = (message) => new DOMException(message, "TimeoutError");

/**
 * Settles as `promise` does, or rejects with a TimeoutError after `ms`.
 * @param {Promise<unknown>} promise
 * @param {number} ms
 */
export function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () => reject(timeoutError(`No answer after ${ms} ms`)),
      ms,
    );
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * A fetch that gives up, with a TimeoutError, once nothing has arrived for
 * STALL_TIMEOUT_MS. A slow download that keeps going is never cut off. It
 * resolves when the whole body is here, because Octokit takes a body that
 * breaks off for an empty one.
 */
export async function fetchUnlessStalled(url, options = {}) {
  const controller = new AbortController();
  const cancel = () => controller.abort(options.signal.reason);
  if (options.signal?.aborted) cancel();
  options.signal?.addEventListener("abort", cancel);
  let timer;
  const keepWaiting = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(timeoutError("The download stalled")),
      STALL_TIMEOUT_MS,
    );
  };
  keepWaiting();
  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    if (!response.body) return response;
    const chunks = [];
    const reader = response.body.getReader();
    for (;;) {
      keepWaiting();
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
    const whole = new Response(new Blob(chunks), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
    // A Response made here has no address of its own, and Octokit reports it
    Object.defineProperty(whole, "url", { value: response.url });
    return whole;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", cancel);
  }
}

/** Whether a request failed because it got no answer in time. */
export function isTimeout(error) {
  return (
    error?.name === "TimeoutError" || error?.cause?.name === "TimeoutError"
  );
}

/**
 * Whether a request failed for a reason that may have passed on another try:
 * no connection, no answer, or a fault at the server. Octokit gives requests
 * that never got an answer status 500.
 */
export function isWorthRetrying(error) {
  return isTimeout(error) || error?.status >= 500;
}
