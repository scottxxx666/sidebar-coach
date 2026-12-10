import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildCwdFilter, buildInsert, buildRecentQuery, parseJsonRows, quote } from '../claude-mod/hooks/sql.ts'

const SQLITE = '/usr/bin/sqlite3'

function withDb(fn: (db: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'coach-'))
  try {
    fn(join(dir, 'coach.db'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const write = (db: string, sql: string) => execFileSync(SQLITE, [db], { input: sql, encoding: 'utf8' })
const read = (db: string, sql: string) =>
  parseJsonRows(execFileSync(SQLITE, ['-readonly', '-json', db, sql], { encoding: 'utf8' }))

const cases: [string, string][] = [
  ['single quote', "it's a test"],
  ['two single quotes', "it''s"],
  ['backslash', 'C:\\path\\n and \\\\ and \\u0000'],
  ['Chinese', '請幫我修正這個 bug'],
  ['emoji', 'ship it 🚀👩‍💻'],
  ['NUL', 'before\u0000after'],
  ['newline', 'line1\nline2\r\nline3\n.quit\n.shell echo pwned'],
  ['DROP TABLE', "'); DROP TABLE log; --"],
]

for (const [name, value] of cases) {
  test(`insert round trip: ${name}`, () => {
    withDb((db) => {
      const record = { ts: '2026-12-10T08:00:00.000Z', original: value, notes: value, status: 'ok' }
      write(db, buildInsert(record))
      write(db, buildInsert({ ...record, original: 'second' }))
      const rows = read(db, buildRecentQuery(10))
      assert.equal(rows.length, 2)
      assert.deepEqual(JSON.parse(String(rows[1]!.data)), record)
      assert.equal(JSON.parse(String(rows[0]!.data)).original, 'second')
      // the table is still there and was not dropped
      assert.equal(read(db, 'SELECT count(*) AS n FROM log')[0]!.n, 2)
    })
  })
}

test('buildInsert does not change user_version', () => {
  withDb((db) => {
    write(db, buildInsert({ a: 1 }))
    assert.equal(read(db, 'PRAGMA user_version')[0]!.user_version, 0)
    write(db, 'PRAGMA user_version = 7')
    write(db, buildInsert({ a: 2 }))
    assert.equal(read(db, 'PRAGMA user_version')[0]!.user_version, 7)
  })
})

test('empty result prints nothing and parses to []', () => {
  withDb((db) => {
    write(db, buildInsert({ cwd: '/x' }))
    const out = execFileSync(SQLITE, ['-readonly', '-json', db, 'SELECT id FROM log WHERE 0'], { encoding: 'utf8' })
    assert.equal(out, '')
    assert.deepEqual(parseJsonRows(out), [])
  })
})

test('quote: query-condition values are not JSON.stringify-ed', () => {
  withDb((db) => {
    write(db, buildInsert({ cwd: '/a/it\'s "quoted"' }))
    const hit = read(db, `SELECT id FROM log WHERE data->>'cwd' = ${quote('/a/it\'s "quoted"')}`)
    assert.equal(hit.length, 1)
    const miss = read(db, `SELECT id FROM log WHERE data->>'cwd' = ${quote(JSON.stringify('/a/it\'s "quoted"'))}`)
    assert.equal(miss.length, 0)
  })
})

test('buildCwdFilter: same path, subdirectory, and /a/foo vs /a/foobar', () => {
  withDb((db) => {
    for (const cwd of ['/a/foo', '/a/foo/sub/deeper', '/a/foobar', '/a/foobar/x', '/a', "/a/it's"]) {
      write(db, buildInsert({ cwd }))
    }
    const cwds = (root: string) =>
      read(db, `SELECT data->>'cwd' AS cwd FROM log WHERE ${buildCwdFilter(root)} ORDER BY id`).map((r) => r.cwd)
    assert.deepEqual(cwds('/a/foo'), ['/a/foo', '/a/foo/sub/deeper'])
    assert.deepEqual(cwds('/a/foobar'), ['/a/foobar', '/a/foobar/x'])
    assert.deepEqual(cwds('/a/foo/sub'), ['/a/foo/sub/deeper'])
    assert.deepEqual(cwds("/a/it's"), ["/a/it's"])
    assert.deepEqual(cwds('/nope'), [])
  })
})
