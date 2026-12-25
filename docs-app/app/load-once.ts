/** Calls `load` on the first call and keeps its result. It forgets a failure. */
export function loadOnce<T>(load: () => Promise<T>): () => Promise<T> {
  let result: Promise<T> | undefined
  return () =>
    (result ??= load().catch((error: unknown) => {
      result = undefined
      throw error
    }))
}
