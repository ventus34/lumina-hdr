export function abortError(reason) {
  if (reason instanceof Error && reason.name === 'AbortError') return reason;
  const message = reason instanceof Error ? reason.message :
    typeof reason === 'string' ? reason : 'The operation was aborted.';
  const error = new Error(message, reason instanceof Error ? { cause: reason } : undefined);
  error.name = 'AbortError';
  return error;
}

export function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError(signal.reason);
}

export async function withOperationTimeout(promise, signal, {
  holdWorkOnAbort = false, timeoutMs = 60_000, description = 'Image decoding'
} = {}) {
  // Always observe the supplied promise, even if cancellation has already arrived.
  const observed = Promise.resolve(promise);
  let onAbort;
  let timeoutId;
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      const error = new Error(`${description} timed out after ${timeoutMs / 1000} seconds.`);
      error.name = 'TimeoutError';
      reject(error);
    }, timeoutMs);
    if (signal && !holdWorkOnAbort) {
      onAbort = () => reject(abortError(signal.reason));
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
  });
  try {
    const result = await Promise.race([timeout, observed]);
    throwIfAborted(signal);
    return result;
  } finally {
    clearTimeout(timeoutId);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** Close a native resource even if it arrives after a cancellation or timeout. */
export async function withResourceTimeout(promise, signal, dispose, options) {
  let abandoned = false;
  let resource;
  const close = () => {
    if (!resource) return;
    const value = resource;
    resource = null;
    dispose(value);
  };
  const observed = Promise.resolve(promise).then((value) => {
    resource = value;
    if (abandoned) close();
    throwIfAborted(signal);
    return value;
  });
  try {
    return await withOperationTimeout(observed, signal, options);
  } catch (error) {
    abandoned = true;
    close();
    throw error;
  }
}
