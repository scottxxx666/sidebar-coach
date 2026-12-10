import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCwdFilter, buildMaxIdQuery, buildRecentQuery, parseJsonRows, parseMaxId, parseRecords, quote } from "./db.js";

const SQLITE = "/usr/bin/sqlite3";
const SCHEMA = `PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY, data TEXT NOT NULL CHECK (json_valid(data)));`;

function withDb(fn) {
  const dir = mkdtempSync(join(tmpdir(), "coach-mod-"));
  try {
    fn(join(dir, "coach.db"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Same insert as claude-mod/hooks/sql.ts buildInsert, written with db.js's quote.
const insert = (db, record) =>
  execFileSync(SQLITE, [db], {
    input: `.timeout 3000\n${SCHEMA}\nINSERT INTO log(data) VALUES (${quote(JSON.stringify(record))});\n`,
    encoding: "utf8",
  });
const read = (db, sql) => execFileSync(SQLITE, ["-readonly", "-json", db, sql], { encoding: "utf8" });

const cases = [
  ["single quote", "it's a test"],
  ["two single quotes", "it''s"],
  ["backslash", "C:\\path\\n and \\\\ and \\u0000"],
  ["Chinese", "請幫我修正這個 bug"],
  ["emoji", "ship it 🚀👩‍💻"],
  ["NUL", "before\u0000after"],
  ["newline", "line1\nline2\r\nline3\n.quit\n.shell echo pwned"],
  ["DROP TABLE", "'); DROP TABLE log; --"],
];

for (const [name, value] of cases) {
  test(`insert round trip: ${name}`, () => {
    withDb((db) => {
      const record = { ts: "2026-12-10T08:00:00.000Z", original: value, notes: value, status: "ok" };
      insert(db, record);
      insert(db, { ...record, original: "second" });
      const rows = parseJsonRows(read(db, buildRecentQuery(10, null)));
      assert.equal(rows.length, 2);
      assert.deepEqual(JSON.parse(rows[1].data), record);
      assert.equal(JSON.parse(rows[0].data).original, "second");
      assert.equal(parseJsonRows(read(db, "SELECT count(*) AS n FROM log"))[0].n, 2);
    });
  });
}

test("quote: query-condition values are not JSON.stringify-ed", () => {
  withDb((db) => {
    insert(db, { cwd: '/a/it\'s "quoted"' });
    const hit = parseJsonRows(read(db, `SELECT id FROM log WHERE data->>'cwd' = ${quote('/a/it\'s "quoted"')}`));
    assert.equal(hit.length, 1);
    const miss = parseJsonRows(read(db, `SELECT id FROM log WHERE data->>'cwd' = ${quote(JSON.stringify('/a/it\'s "quoted"'))}`));
    assert.equal(miss.length, 0);
  });
});

test("empty result prints nothing and parses to []", () => {
  withDb((db) => {
    insert(db, { cwd: "/x" });
    const out = read(db, "SELECT id FROM log WHERE 0");
    assert.equal(out, "");
    assert.deepEqual(parseJsonRows(out), []);
    assert.deepEqual(parseRecords(out), []);
  });
});

test("buildRecentQuery with a root: same path, subfolder, /a/foo vs /a/foobar", () => {
  withDb((db) => {
    for (const cwd of ["/a/foo", "/a/foo/sub/deeper", "/a/foobar", "/a/foobar/x", "/a", "/a/it's"]) insert(db, { cwd });
    const cwds = (root) => parseRecords(read(db, buildRecentQuery(10, root))).map((r) => r.cwd).reverse();
    assert.deepEqual(cwds("/a/foo"), ["/a/foo", "/a/foo/sub/deeper"]);
    assert.deepEqual(cwds("/a/foobar"), ["/a/foobar", "/a/foobar/x"]);
    assert.deepEqual(cwds("/a/foo/sub"), ["/a/foo/sub/deeper"]);
    assert.deepEqual(cwds("/a/it's"), ["/a/it's"]);
    assert.deepEqual(cwds("/nope"), []);
    assert.equal(cwds(null).length, 6);
  });
});

test("buildRecentQuery: newest first and limited", () => {
  withDb((db) => {
    for (let i = 1; i <= 5; i++) insert(db, { n: i });
    const recs = parseRecords(read(db, buildRecentQuery(3, null)));
    assert.deepEqual(recs.map((r) => r.n), [5, 4, 3]);
    assert.deepEqual(recs.map((r) => r.id), [5, 4, 3]);
  });
});

test("buildMaxIdQuery: empty table gives null, then the newest id", () => {
  withDb((db) => {
    execFileSync(SQLITE, [db], { input: SCHEMA + "\n", encoding: "utf8" });
    assert.equal(parseMaxId(read(db, buildMaxIdQuery())), null);
    insert(db, { a: 1 });
    insert(db, { a: 2 });
    assert.equal(parseMaxId(read(db, buildMaxIdQuery())), 2);
  });
  assert.equal(parseMaxId(""), null);
  assert.equal(parseMaxId("garbage"), null);
});

test("parseRecords: skips rows with bad data, ignores unknown fields, tolerates missing ones", () => {
  const stdout = JSON.stringify([
    { id: 4, data: "not json" },
    { id: 3, data: "[1,2]" },
    { id: 2, data: "null" },
    { id: 1, data: JSON.stringify({ original: "hi", futureField: { x: 1 } }) },
  ]);
  const recs = parseRecords(stdout);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].id, 1);
  assert.equal(recs[0].original, "hi");
  assert.equal(recs[0].rewritten, undefined);
});

test("parseRecords: garbage stdout gives []", () => {
  assert.deepEqual(parseRecords("sqlite3: Error"), []);
  assert.deepEqual(parseRecords(""), []);
});

test("buildCwdFilter quotes the root", () => {
  assert.match(buildCwdFilter("/a/it's"), /'\/a\/it''s'/);
});
