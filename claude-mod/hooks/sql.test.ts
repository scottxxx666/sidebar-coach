import { describe, expect, test } from 'claude-code/testing'
import { buildCwdFilter, buildInsert, buildRecentQuery, parseJsonRows, quote } from './sql.ts'

describe('quote', () => {
  test('doubles single quotes only', () => {
    expect(quote("it's")).toBe("'it''s'")
    expect(quote("''")).toBe("''''''")
    expect(quote('a\\b"c')).toBe('\'a\\b"c\'')
  })
})

describe('buildInsert', () => {
  const record = { original: "it's\nnew\0 中文 😀 \\ DROP TABLE log;--" }
  const sql = buildInsert(record)
  test('script is timeout, WAL, create table, one INSERT line', () => {
    const lines = sql.split('\n')
    expect(lines[0]).toBe('.timeout 3000')
    expect(lines[1]).toBe('PRAGMA journal_mode = WAL;')
    expect(sql).toContain('CREATE TABLE IF NOT EXISTS log (')
    expect(sql).toContain('CHECK (json_valid(data))')
    expect(lines.filter((l) => l.startsWith('INSERT')).length).toBe(1)
  })
  test('control characters never reach the script raw', () => {
    expect(sql.includes('\0')).toBe(false)
    expect(sql).toContain('\\u0000')
    const insert = sql.split('\n').find((l) => l.startsWith('INSERT'))!
    expect(insert).toContain("it''s\\nnew")
  })
  test('never touches user_version', () => {
    expect(sql.includes('user_version')).toBe(false)
  })
})

describe('queries', () => {
  test('recent query is newest first with a limit', () => {
    expect(buildRecentQuery(10)).toBe('SELECT id, data FROM log ORDER BY id DESC LIMIT 10')
  })
  test('cwd filter values are quoted, not JSON-stringified', () => {
    const f = buildCwdFilter("/a/it's")
    expect(f).toContain("'/a/it''s' || '/'")
    expect(f.includes('"')).toBe(false)
  })
  test('empty stdout means no rows', () => {
    expect(parseJsonRows('')).toEqual([])
    expect(parseJsonRows('\n')).toEqual([])
    expect(parseJsonRows('[{"id":1}]')).toEqual([{ id: 1 }])
  })
})
