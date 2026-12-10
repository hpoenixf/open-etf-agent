export async function bounded<T>(promise: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let cancel!: () => void;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([promise, stopped]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
// Notification is not Run work. After a confirmed sealed-final commit it gets
// one bounded observation window, never a retry or proof of remote termination.
export async function observeCommittedPublication<Event>(
  callback: (event: Event) => unknown,
  event: Event,
  signal: AbortSignal
): Promise<boolean> {
  signal.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const observed = Promise.resolve()
    .then(() => {
      signal.throwIfAborted();
      return callback(event);
    })
    .then(
      () => true,
      () => false
    );
  try {
    return await bounded(
      Promise.race([
        observed,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), 100);
        })
      ]),
      signal
    );
  } finally {
    clearTimeout(timer);
  }
}
