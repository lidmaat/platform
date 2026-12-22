// Many callers asking the same thing at the same moment get one answer: the first one asks, the
// others wait for its result. Nothing is kept afterwards, so no answer is older than the question
// that was already being asked. For reads that a crowd makes together (a hall reloading its seats).

export interface SingleFlight<T> {
  run(key: string, job: () => Promise<T>): Promise<T>;
  /** Questions being asked right now. */
  readonly size: number;
}

export function createSingleFlight<T>(): SingleFlight<T> {
  const flying = new Map<string, Promise<T>>();
  return {
    run(key, job) {
      const asked = flying.get(key);
      if (asked) return asked;
      const answer = job().finally(() => flying.delete(key));
      flying.set(key, answer);
      return answer;
    },
    get size() {
      return flying.size;
    },
  };
}
