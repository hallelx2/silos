import { Database, type SQLQueryBindings } from "bun:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * D1 for tests (shared by every package), on bun:sqlite. Same surface the app uses (prepare/bind/first/all/run/batch) and the same
 * meta.changes semantics, so the conditional UPDATEs that make payments idempotent are tested for real.
 *
 * Scan guard (database-design): every distinct statement goes through EXPLAIN QUERY PLAN once. A full SCAN of a
 * table or an AUTOMATIC index fails the test on the spot, unless the statement carries a `scan-ok` comment saying
 * why reading the whole table is fine (staff-only pages over small tables, audited exports).
 */
export class ScanError extends Error {}

const MIGRATIONS = join(import.meta.dir, "..", "migrations");

export interface TestD1Options {
  /** Extra migration directories applied after the main schema (e.g. the Embedly fake's own tables). */
  extra?: string[];
  /** Keep the data in this file (the local dev server). */
  file?: string;
}

export class TestD1 {
  readonly sqlite: Database;
  private planned = new Set<string>();
  readonly statements: string[] = [];
  guard = true;

  constructor(opts: TestD1Options = {}) {
    this.sqlite = new Database(opts.file ?? ":memory:");
    this.sqlite.exec("PRAGMA foreign_keys = ON;");
    const all = [MIGRATIONS, ...(opts.extra ?? [])].flatMap((dir) => readdirSync(dir).filter((n) => n.endsWith(".sql")).sort().map((f) => join(dir, f)));
    const done = (this.sqlite.query("PRAGMA user_version").get() as { user_version: number }).user_version; // a kept file has some already
    for (const f of all.slice(done)) this.sqlite.exec(readFileSync(f, "utf8"));
    this.sqlite.exec(`PRAGMA user_version = ${all.length}`);
  }

  checkPlan(sql: string) {
    if (!this.guard || this.planned.has(sql)) return;
    this.planned.add(sql);
    this.statements.push(sql);
    if (/scan-ok/i.test(sql)) return;
    // Uncached and finalized: an EXPLAIN of a write left un-finalized blocks the next COMMIT in bun:sqlite.
    const q = this.sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`);
    const rows = q.all(...(Array(q.paramsCount).fill(null) as SQLQueryBindings[])) as { detail: string }[];
    q.finalize();
    const bad = rows.map((r) => r.detail).filter((d) => (/^SCAN /.test(d) && !/^SCAN (\(|CONSTANT ROW)/.test(d)) || /AUTOMATIC/.test(d));
    if (bad.length) throw new ScanError(`Full scan in:\n${sql.replace(/\s+/g, " ").trim()}\nplan: ${rows.map((r) => r.detail).join(" | ")}`);
  }

  prepare(sql: string): TestStatement {
    return new TestStatement(this, sql, []);
  }

  async batch<T = unknown>(statements: TestStatement[]): Promise<D1Result<T>[]> {
    const out: D1Result<T>[] = [];
    for (const s of statements) this.checkPlan(s.sql);
    this.sqlite.transaction(() => {
      for (const s of statements) out.push(s.runSync() as D1Result<T>);
    })();
    return out;
  }

  async exec(sql: string) {
    this.sqlite.exec(sql);
    return { count: 1, duration: 0 };
  }

  asD1(): D1Database {
    return this as unknown as D1Database;
  }
}

function toBinding(v: unknown): SQLQueryBindings {
  if (v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  return v as SQLQueryBindings;
}

export class TestStatement {
  constructor(private db: TestD1, readonly sql: string, private params: SQLQueryBindings[]) {}

  bind(...params: unknown[]): TestStatement {
    return new TestStatement(this.db, this.sql, params.map(toBinding));
  }

  private query() {
    this.db.checkPlan(this.sql);
    return this.db.sqlite.query(this.sql);
  }

  async first<T>(col?: string): Promise<T | null> {
    // all() rather than get(): get() on INSERT ... RETURNING leaves the statement mid-step and blocks the next commit.
    const row = (this.query().all(...this.params) as Record<string, unknown>[])[0] ?? null;
    if (!row) return null;
    return (col ? row[col] : row) as T;
  }

  async all<T>(): Promise<D1Result<T>> {
    const results = this.query().all(...this.params) as T[];
    return { results, success: true, meta: meta(0, 0) } as unknown as D1Result<T>;
  }

  runSync(): D1Result {
    const q = this.query();
    if (/^\s*(\/\*.*?\*\/\s*)?(SELECT|WITH)\b/is.test(this.sql) || /\bRETURNING\b/i.test(this.sql)) {
      const results = q.all(...this.params);
      return { results, success: true, meta: meta(/\bRETURNING\b/i.test(this.sql) ? results.length : 0, 0) } as unknown as D1Result;
    }
    const r = q.run(...this.params);
    return { results: [], success: true, meta: meta(r.changes, Number(r.lastInsertRowid)) } as unknown as D1Result;
  }

  async run<T = unknown>(): Promise<D1Result<T>> {
    return this.runSync() as D1Result<T>;
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    return this.query().values(...this.params) as T[];
  }
}


function meta(changes: number, lastRowId: number) {
  return { changes, last_row_id: lastRowId, duration: 0, rows_read: 0, rows_written: changes, changed_db: changes > 0, size_after: 0 };
}
