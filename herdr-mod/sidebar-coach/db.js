// Same rules as claude-mod/hooks/sql.ts (design.md §3.3); keep the two in sync.

export function quote(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

/** WHERE condition matching rows whose cwd is `root` or below it; `/a/foo` does not match `/a/foobar`. */
export function buildCwdFilter(root) {
  return `instr(data->>'cwd' || '/', ${quote(root)} || '/') = 1`;
}

/** Newest first. `root` null means every project. */
export function buildRecentQuery(limit, root) {
  const n = Math.max(1, Math.trunc(limit));
  const where = root == null ? "" : ` WHERE ${buildCwdFilter(root)}`;
  return `SELECT id, data FROM log${where} ORDER BY id DESC LIMIT ${n}`;
}

export function buildMaxIdQuery() {
  return "SELECT max(id) AS maxId FROM log";
}

/** `sqlite3 -json` prints nothing at all when there are no rows. */
export function parseJsonRows(stdout) {
  if (stdout.trim() === "") return [];
  return JSON.parse(stdout);
}

/** Rows of `log` as `{ id, ...fields }`. Rows whose data is not a JSON object are skipped; unknown fields are kept untouched. */
export function parseRecords(stdout) {
  let rows;
  try {
    rows = parseJsonRows(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    try {
      const data = JSON.parse(row.data);
      if (data === null || typeof data !== "object" || Array.isArray(data)) continue;
      out.push({ ...data, id: row.id });
    } catch {
      // skip a row that cannot be parsed
    }
  }
  return out;
}

/** `max(id)` of an empty table is NULL, which `-json` prints as null. */
export function parseMaxId(stdout) {
  try {
    const id = parseJsonRows(stdout)[0]?.maxId;
    return typeof id === "number" ? id : null;
  } catch {
    return null;
  }
}
