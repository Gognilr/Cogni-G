/**
 * Defers a synchronous callback by one event-loop turn.
 *
 * This intentionally does not create a worker: callers using better-sqlite3
 * retain their current connection and transaction semantics.
 */
export function deferSync<T>(fn: () => T): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    setImmediate(() => {
      try {
        resolve(fn());
      } catch (error) {
        reject(error);
      }
    });
  });
}
