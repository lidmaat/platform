"use client";

import { NativeSelect } from "@/components/ui/native-select";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { type LocalizedText } from "@/core/text";
import { type Layout, type Numbering, NUMBERINGS } from "@/seating/layout";

// The fields the seating plan editor's forms are made of: a label with its control, numbers that apply
// while typing or sliding, and the change callback they share.

/** `group`: changes in one group (one slider movement, typing in one field) undo as one step. */
export type OnChange = (layout: Layout, group?: string) => void;
export type Text = (value: LocalizedText) => string;

export const int = (value: string, fallback: number) =>
  Number.isFinite(Number(value)) && value.trim() !== "" ? Math.round(Number(value)) : fallback;

// ── Fields: a label with its control ─────────────────────────────────────────────────────────

/** A label above its control; the control carries the same `id`. */
export function Field({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

/** A choice from a list. `T` is the union of the values, so `onChange` needs no cast. */
export function SelectField<T extends string>({
  id,
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  value: T;
  options: { value: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <Field id={id} label={label}>
      <NativeSelect id={id} className="w-full" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </NativeSelect>
    </Field>
  );
}

/** A checkbox with its label; `mixed` shows "some, not all" (several seats, some tagged). */
export function CheckField({
  label,
  checked,
  mixed = false,
  onChange,
}: {
  label: string;
  checked: boolean;
  mixed?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input
        type="checkbox"
        checked={checked}
        ref={(el) => {
          if (el) el.indeterminate = mixed;
        }}
        onChange={(e) => onChange(e.target.checked)}
      />
      {label}
    </label>
  );
}

export function NumberingField({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: Numbering;
  onChange: (n: Numbering) => void;
}) {
  const t = useTranslations("seatingEditor.numberings");
  return (
    <SelectField id={id} label={label} value={value} options={NUMBERINGS.map((n) => ({ value: n, label: t(n) }))} onChange={onChange} />
  );
}

/** A number with its label, in one of three ways to apply what is typed. */
type NumberFieldProps = { id: string; label: string; min: number; max: number; step?: number } & (
  | { apply: "live"; value: number; onApply: (value: number) => void }
  | { apply: "clamp"; value: number; onApply: (value: number) => void }
  | { apply: "text"; value: string; onChange: (text: string) => void }
);

/**
 * - `live`: applies itself: one step (the arrows) at once, a typed number after a short pause, on
 *   Enter or on leaving the field. So typing "20" over "14" never first makes a row of 2 (which
 *   would drop seats 3–14 and their zones). Empty or out of range: nothing changes, and
 *   leaving the field shows the current value again.
 * - `clamp`: every keystroke applies, kept between `min` and `max`; an empty field applies nothing.
 * - `text`: the parent keeps the typed text and reads it when its form is submitted.
 */
export function NumberField(props: NumberFieldProps) {
  const { id, label, min, max, step } = props;
  // Emptied to type another number: nothing applies until there is one.
  const [emptied, setEmptied] = useState(false);
  return (
    <Field id={id} label={label}>
      {props.apply === "live" ? (
        <LiveNumberInput id={id} value={props.value} min={min} max={max} step={step} onApply={props.onApply} />
      ) : (
        <Input
          id={id}
          type="number"
          min={min}
          max={max}
          step={step}
          value={props.apply === "clamp" && emptied ? "" : props.value}
          onBlur={() => setEmptied(false)}
          onChange={(e) => {
            if (props.apply === "text") return props.onChange(e.target.value);
            setEmptied(e.target.value === "");
            if (e.target.value !== "") props.onApply(clampInt(e.target.value, min, max));
          }}
        />
      )}
    </Field>
  );
}

const clampInt = (value: string, min: number, max: number) => Math.min(Math.max(Math.round(Number(value)) || min, min), max);

/** Centimetres as metres in the language of the page: "7,8 m", "7.8 m". */
export function useMetres() {
  const format = useFormatter();
  return (cm: number) => `${format.number(cm / 100, { maximumFractionDigits: 2 })} m`;
}

/** A labelled range slider with its value (in `unit`, if any) and an optional hint. */
export function SliderField({
  id,
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  hint,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  hint?: string;
  onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <Label htmlFor={id}>{label}</Label>
        <span className="text-xs text-muted-foreground tabular-nums">{unit ? `${value} ${unit}` : value}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={Math.max(max, value)}
        step={step}
        value={value}
        className="w-full accent-brand"
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Quiet time after typing before a typed number is applied. */
const TYPING_PAUSE = 700;

function LiveNumberInput({
  id,
  value,
  min,
  max,
  step,
  onApply,
}: {
  id: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onApply: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  const [shown, setShown] = useState(value);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef({ value, onApply });
  // A valid number that waits for the pause after typing.
  const waiting = useRef<number | null>(null);
  useEffect(() => {
    latest.current = { value, onApply };
  });
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      // The field goes away meanwhile (something else was chosen in the plan): the number still counts.
      if (waiting.current !== null && waiting.current !== latest.current.value) latest.current.onApply(waiting.current);
      waiting.current = null;
    },
    [],
  );
  // Changed elsewhere (undo, the plan): show it.
  if (shown !== value) {
    setShown(value);
    setText(String(value));
  }
  const parse = (v: string) => {
    const n = Number.parseInt(v, 10);
    return Number.isNaN(n) || n < min || n > max ? null : n;
  };
  const apply = (v: string) => {
    clearTimeout(timer.current);
    waiting.current = null;
    const n = parse(v);
    if (n !== null && n !== latest.current.value) latest.current.onApply(n);
    return n;
  };
  return (
    <Input
      id={id}
      type="number"
      min={min}
      max={max}
      step={step}
      value={text}
      onChange={(e) => {
        const v = e.target.value;
        setText(v);
        clearTimeout(timer.current);
        const n = parse(v);
        if (n !== null && Math.abs(n - value) === 1) apply(v);
        else {
          waiting.current = n;
          timer.current = setTimeout(() => apply(v), TYPING_PAUSE);
        }
      }}
      onKeyDown={(e) => e.key === "Enter" && apply(text)}
      onBlur={() => {
        if (apply(text) === null) setText(String(value));
      }}
    />
  );
}
