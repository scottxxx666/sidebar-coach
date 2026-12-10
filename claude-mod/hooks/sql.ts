export function quote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

export const SCHEMA_SQL = `PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS log (
  id   INTEGER PRIMARY KEY,
  data TEXT NOT NULL CHECK (json_valid(data))
);`

/** Full stdin script for `sqlite3 <db>`. Never touches user_version. */
export function buildInsert(record: Record<string, unknown>): string {
  return [
    '.timeout 3000',
    SCHEMA_SQL,
    `INSERT INTO log(data) VALUES (${quote(JSON.stringify(record))});`,
    '',
  ].join('\n')
}

export function buildRecentQuery(limit: number): string {
  const n = Math.max(1, Math.trunc(limit))
  return `SELECT id, data FROM log ORDER BY id DESC LIMIT ${n}`
}

/** WHERE condition matching rows whose cwd is `root` or below it; `/a/foo` does not match `/a/foobar`. */
export function buildCwdFilter(root: string): string {
  return `instr(data->>'cwd' || '/', ${quote(root)} || '/') = 1`
}

/** `sqlite3 -json` prints nothing at all when there are no rows. */
export function parseJsonRows(stdout: string): Record<string, unknown>[] {
  if (stdout.trim() === '') return []
  return JSON.parse(stdout)
}
