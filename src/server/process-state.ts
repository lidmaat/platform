// State that must exist once per process. Next.js compiles the startup code
// (src/instrumentation.ts), src/proxy.ts and the routes as separate entries, and in
// development reloads modules after every change: a module-level `let` or `new Map()` can
// exist more than once, so the worker started at startup and the API routes would each see
// their own copy. Shared state (a database pool, the queue, rate limiters, open streams)
// lives here instead, under a name unique in the app. ESLint (eslint.config.mjs) refuses
// module-level state elsewhere in server code.

const KEY = Symbol.for("lidmaat.process-state");
const store = ((globalThis as { [KEY]?: Map<string, unknown> })[KEY] ??= new Map());

/**
 * The value for `name`, made by `init` the first time any bundle asks. Keep mutable state as
 * fields of the returned object (`state.boss = …`), never by reassigning the variable.
 */
export function processState<T extends object>(name: string, init: () => T): T {
  if (!store.has(name)) store.set(name, init());
  return store.get(name) as T;
}
