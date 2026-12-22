import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { bindNumbered } from "./bind-numbered";

// pg-boss sends its SQL with $1, $2 … through our transaction (inTransaction in ./queue.ts). Each value must land in
// its own place, also when the same number comes twice, past $9, or when a $ is part of a quoted text.

const dialect = new PgDialect();
const run = (text: string, values: unknown[]) => dialect.sqlToQuery(bindNumbered(text, values));

describe("bindNumbered", () => {
  it("binds each number to its value, in any order and more than once", () => {
    const values = Array.from({ length: 11 }, (_, i) => `v${i + 1}`);
    const query = run("insert into job (a, b, k) values ($2, $1, $11) on conflict do update set a = $2", values);
    expect(query.sql).toBe("insert into job (a, b, k) values ($1, $2, $3) on conflict do update set a = $4");
    expect(query.params).toEqual(["v2", "v1", "v11", "v2"]);
  });

  it("leaves a $ inside quotes and dollar-quoted bodies alone", () => {
    const text = `select '$1 it''s $2', "col$1", $$ body $1 $$, $fn$ $2 $fn$, $1 where note = 'cost: $3'`;
    const query = run(text, ["only"]);
    expect(query.params).toEqual(["only"]);
    expect(query.sql).toBe(`select '$1 it''s $2', "col$1", $$ body $1 $$, $fn$ $2 $fn$, $1 where note = 'cost: $3'`);
  });

  it("refuses a parameter without a value", () => {
    expect(() => bindNumbered("select $1, $2", ["one"])).toThrow(/\$2/);
  });

  it("passes SQL without parameters through", () => {
    expect(run("select 1", [])).toEqual({ sql: "select 1", params: [] });
  });
});
