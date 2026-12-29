"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState, useTransition } from "react";
import type { Problem } from "@/core/errors";
import { type LocalizedText } from "@/core/text";
import type { Locale } from "@/core/locale";
import { type ApiResult, settle } from "@/lib/api-client";

// What the forms and admin actions share: calling the API, showing its errors, and the small
// helpers of a form. Error messages come from one namespace, `errors.<code>`.

/**
 * onSubmit handler for client-side forms. Unlike `<form action={fn}>`, React does not reset
 * the fields afterwards, so a typo does not wipe what the user typed.
 */
export function submitHandler(fn: (form: FormData) => unknown) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // A rejection is reported, not swallowed: it would otherwise leave no trace at all.
    void Promise.resolve(fn(new FormData(event.currentTarget))).catch((err: unknown) => reportError(err));
  };
}

/** The id of the <FieldError> under the input with this id. */
export const errorId = (inputId: string) => `${inputId}-error`;

/** Marks an input invalid and points it at its <FieldError id={errorId(inputId)}>. */
export function invalidProps(inputId: string, error: string | null | undefined) {
  return error ? { "aria-invalid": true, "aria-describedby": errorId(inputId) } : {};
}

/**
 * The form field an error belongs to, by error code (`venue_name_taken: "name"`) or, for
 * `invalid_request`, by the body field the API names (`endsAt: "endTime"`, `"label.nl": …`).
 */
export type ErrorFields = Partial<Record<string, string>>;

/** The first field of `fields` the problem points at, or null for an error of the whole form. */
export function errorField(problem: Problem, fields: ErrorFields): string | null {
  if (problem.code !== "invalid_request") return fields[problem.code] ?? null;
  for (const { path } of problem.errors ?? []) {
    const field = fields[path] ?? fields[path.split(".")[0] ?? path];
    if (field) return field;
  }
  return null;
}

/** A form value that is one of the allowed ones, else undefined (the API then refuses what is missing). */
export function oneOf<T extends string>(allowed: readonly T[], value: unknown): T | undefined {
  return allowed.find((candidate) => candidate === value);
}

/** The text per language, read from one form field for each. */
export function localizedFields(locales: readonly Locale[], read: (locale: Locale) => string): LocalizedText {
  return Object.fromEntries(locales.map((l) => [l, read(l)]));
}

/** Codes that mean: this session may not do this (anymore). */
const NO_ACCESS = ["not_signed_in", "not_staff", "missing_permission", "origin_not_allowed"];

/**
 * The message for a problem: `errors.<code>` when there is one, else one that fits the kind
 * of failure. The one place that decides what an unknown error says.
 */
export function useProblemText() {
  const t = useTranslations();
  return (problem: Problem): string => {
    const { code } = problem;
    // A code that carries a number (price_changed, capacity_below_taken) has it as the first problem's message.
    if (t.has(`errors.${code}` as never)) return t(`errors.${code}` as never, { value: problem.errors?.[0]?.message ?? "" } as never);
    if (code === "network_error") return t("common.networkError");
    if (code === "timeout") return t("common.timeout");
    if (NO_ACCESS.includes(code)) return t("common.noAccess");
    if (code === "too_many_requests") return t("common.tooManyRequests");
    return t("common.unexpectedError");
  };
}

/**
 * Runs an API call from an admin page: tracks pending, turns a problem into a message and
 * refreshes the page data on success (`refresh: false` when the caller navigates away next).
 * `run` returns true when the call succeeded. With `fields`, an error that belongs to a
 * field is shown there (`errorFor`) instead of for the whole form (`error`).
 */
export function useApiAction({ fields = {}, refresh = true }: { fields?: ErrorFields; refresh?: boolean } = {}) {
  const t = useTranslations("common");
  const router = useRouter();
  const problemText = useProblemText();
  // A count, not a flag: when calls overlap, the form stays busy until the last one is done.
  const [calling, setCalling] = useState(0);
  // The page is read again after a success: until it has, the form is still busy.
  const [refreshing, startRefresh] = useTransition();
  const [failure, setFailure] = useState<{ text: string; field: string | null } | null>(null);

  async function run(call: () => Promise<ApiResult<unknown>>): Promise<boolean> {
    setCalling((n) => n + 1);
    setFailure(null);
    // Whatever the call does, the form must not stay disabled.
    const result = await settle(call).finally(() => setCalling((n) => n - 1));
    if (!result.ok) {
      const { problem } = result;
      const field = errorField(problem, fields);
      // The form-wide "check the fields" says nothing next to one field.
      const text = field && problem.code === "invalid_request" ? t("fieldInvalid") : problemText(problem);
      setFailure({ text, field });
      return false;
    }
    if (refresh) startRefresh(() => router.refresh());
    return true;
  }

  return {
    run,
    /** Opens a page after a success; busy until it is there, so nothing is sent twice. */
    go: (path: string, how: "push" | "replace" = "push") => startRefresh(() => router[how](path)),
    pending: calling > 0 || refreshing,
    /** The error of the whole form, if any. */
    error: failure && !failure.field ? failure.text : null,
    /** The error of one field, if any. */
    errorFor: (field: string) => (failure?.field === field ? failure.text : null),
    /** An error found before calling the API. */
    fail: (text: string, field: string | null = null) => setFailure({ text, field }),
    clearError: () => setFailure(null),
  };
}

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

/**
 * The `requestId` of a request that must happen once: the same as long as its content is, so sending it again after its
 * answer got lost repeats it. `renew` when it got its answer: the same content is then a new request.
 */
export function useRequestId() {
  const attempt = useRef<{ content: string; id: string } | null>(null);
  return {
    of(body: unknown): string {
      const content = JSON.stringify(body);
      if (attempt.current?.content !== content) attempt.current = { content, id: randomId() };
      return attempt.current.id;
    },
    renew() {
      attempt.current = null;
    },
  };
}

/** Returned by a submit that is leaving the page: the button stays busy until it is gone. */
export const LEAVING = Symbol("leaving");

/**
 * The busy/error state every form needs. `submit(fn)` clears the error, marks the form busy
 * and runs `fn`; a text it returns is shown as the error. A throw is not swallowed, but does
 * not leave the form busy either.
 */
export function useSubmit() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(fn: () => Promise<string | typeof LEAVING | null | undefined | void>) {
    setPending(true);
    setError(null);
    let leaving = false;
    try {
      const result = await fn();
      if (result === LEAVING) leaving = true;
      else if (result) setError(result);
    } finally {
      if (!leaving) setPending(false);
    }
  }

  return { pending, error, setError, submit };
}
