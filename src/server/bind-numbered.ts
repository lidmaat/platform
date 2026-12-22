import { type SQL, sql } from "drizzle-orm";

/**
 * Turns SQL with numbered parameters ($1, $2, …), as pg-boss writes it, into a drizzle query with those values
 * bound in their place. Only parameters outside quotes count: a `$1` inside a string ('…'), a quoted name ("…")
 * or a dollar-quoted body ($$…$$, $tag$…$tag$) stays text, so a pg-boss update that puts one there cannot shift
 * the values. A parameter without a value is an error, not a silent null.
 */
export function bindNumbered(text: string, values: readonly unknown[]): SQL {
  const chunks: SQL[] = [];
  let start = 0;
  let i = 0;
  const flush = (end: number) => {
    if (end > start) chunks.push(sql.raw(text.slice(start, end)));
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "'" || ch === '"') {
      // To the closing quote; a doubled quote ('' or "") is an escaped one and stays inside.
      i++;
      while (i < text.length) {
        if (text[i] === ch && text[i + 1] === ch) i += 2;
        else if (text[i] === ch) break;
        else i++;
      }
      i++;
      continue;
    }
    if (ch === "$") {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i))?.[0];
      if (tag) {
        const close = text.indexOf(tag, i + tag.length);
        i = close < 0 ? text.length : close + tag.length;
        continue;
      }
      const number = /^\$(\d+)/.exec(text.slice(i));
      if (number) {
        const index = Number(number[1]) - 1;
        if (index < 0 || index >= values.length) throw new Error(`no value for parameter $${number[1]}`);
        flush(i);
        chunks.push(sql`${values[index]}`);
        i += number[0].length;
        start = i;
        continue;
      }
    }
    i++;
  }
  flush(text.length);
  return sql.join(chunks);
}
