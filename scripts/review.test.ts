import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildInsert } from '../claude-mod/hooks/sql.ts'
import {
  TAXONOMY_VERSION,
  buildReviewWrite,
  classifyBatch,
  classifyPending,
  computeStats,
  ensureSchema,
  localDate,
  renderReport,
  selectPending,
  sqliteRead,
  sqliteWrite,
  type Explanation,
  type Stats,
} from './review.ts'

process.env.TZ = 'Asia/Taipei'

const DAY = 86_400_000
const NOW = new Date('2026-12-17T08:00:00.000Z')
const DAYS = 7

function withDir(fn: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'coach-review-'))
  try {
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

type Seed = { ts: string; original?: string; rewritten?: string; status?: string }
/** Seeds log rows; ids are 1..n in order. */
function seed(db: string, rows: Seed[]) {
  for (const r of rows) {
    const rec: Record<string, unknown> = {
      ts: r.ts,
      original: r.original ?? 'it not work',
      rewritten: r.rewritten ?? "it doesn't work",
      status: r.status ?? 'ok',
    }
    execFileSync('/usr/bin/sqlite3', [db], { input: buildInsert(rec) })
  }
}
const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString()
const review = (db: string, id: number, types: string[], taxonomy = TAXONOMY_VERSION) =>
  sqliteWrite(db, buildReviewWrite([{ id, types, model: 'm' }], NOW, taxonomy))

const FAKE_AGY = `#!/bin/sh
dir=$(dirname "$0")
[ -n "$FAKE_AGY_CALLS" ] && echo "$*" >> "$FAKE_AGY_CALLS"
prev=""
kind=""
for a in "$@"; do
  if [ "$prev" = "--json-schema" ]; then
    case "$a" in
      *'"sections"'*) kind=report ;; # the report schema also contains "items"
      *'"items"'*) kind=classify ;;
    esac
  fi
  prev="$a"
done
[ -f "$dir/exit_code" ] && exit "$(cat "$dir/exit_code")"
cat "$dir/$kind.out"
`
function makeAgy(dir: string, outs: { classify?: string; report?: string; exit?: number } = {}) {
  const path = join(dir, 'fake-agy.sh')
  writeFileSync(path, FAKE_AGY)
  chmodSync(path, 0o755)
  if (outs.classify !== undefined) writeFileSync(join(dir, 'classify.out'), outs.classify)
  if (outs.report !== undefined) writeFileSync(join(dir, 'report.out'), outs.report)
  if (outs.exit !== undefined) writeFileSync(join(dir, 'exit_code'), String(outs.exit))
  return path
}
const envelope = (o: unknown) => JSON.stringify({ status: 'SUCCESS', structured_output: o })

// ---------- selection ----------

test('selection: unanalyzed, old taxonomy in; error, current taxonomy, too old out', () => {
  withDir((dir) => {
    const db = join(dir, 'coach.db')
    seed(db, [
      { ts: ago(DAY) }, // 1 unanalyzed
      { ts: ago(DAY) }, // 2 old taxonomy
      { ts: ago(DAY), status: 'error' }, // 3
      { ts: ago(DAY) }, // 4 current taxonomy
      { ts: ago(2 * DAYS * DAY + 1) }, // 5 too old
      { ts: ago(10 * DAY) }, // 6 previous period, unanalyzed
    ])
    ensureSchema(db)
    review(db, 2, ['article'], 0)
    review(db, 4, [])
    assert.deepEqual(selectPending(db, NOW, DAYS).map((p) => p.id), [1, 2, 6])
    assert.equal(sqliteRead(db, 'PRAGMA user_version')[0]!.user_version, 1)
  })
})

// ---------- time zone ----------

test('time zone: local 00:30 (previous UTC day) lands in the right period', () => {
  withDir((dir) => {
    const db = join(dir, 'coach.db')
    // 2026-12-10 00:30 +08:00 = 2026-12-09T16:30Z
    const localMidnightish = '2026-12-09T16:30:00.000Z'
    assert.equal(localDate(new Date(localMidnightish)), '2026-12-10')
    // now = 2026-12-17 00:10 +08:00 -> current = [12-10 00:10, 12-17 00:10) local
    const now = new Date('2026-12-16T16:10:00.000Z')
    seed(db, [
      { ts: localMidnightish }, // 1: local 12-10 00:30, after the start -> current
      { ts: '2026-12-09T16:00:00.000Z' }, // 2: local 12-10 00:00, before the start -> previous
    ])
    ensureSchema(db)
    review(db, 1, ['article'])
    review(db, 2, [])
    const s = computeStats(db, now, 7)
    assert.equal(s.total, 1)
    assert.equal(s.withErrors, 1)
    assert.equal(s.prevTotal, 1)
    assert.equal(localDate(now), '2026-12-17')
  })
})

test('time zone: boundary instants (now-days is current, now is excluded)', () => {
  withDir((dir) => {
    const db = join(dir, 'coach.db')
    seed(db, [
      { ts: ago(DAYS * DAY) }, // 1: exactly now-days -> current
      { ts: ago(DAYS * DAY + 1) }, // 2: 1ms before -> previous
      { ts: ago(0) }, // 3: exactly now -> excluded
      { ts: ago(2 * DAYS * DAY) }, // 4: exactly now-2days -> previous
    ])
    ensureSchema(db)
    for (const id of [1, 2, 3, 4]) review(db, id, ['article'])
    const s = computeStats(db, NOW, DAYS)
    assert.equal(s.total, 1)
    assert.equal(s.prevTotal, 2)
  })
})

// ---------- response handling ----------

const batch = [
  { id: 10, original: 'it not work', rewritten: "it doesn't work" },
  { id: 11, original: 'a b', rewritten: 'c d' },
  { id: 12, original: 'e f', rewritten: 'g h' },
]

function classifyWith(dir: string, outs: Parameters<typeof makeAgy>[1]) {
  const agy = makeAgy(dir, outs)
  return classifyBatch(batch, { agy, model: 'm' })
}

test('response: foreign id ignored, unknown type -> other, duplicates removed, missing id absent', () => {
  withDir((dir) => {
    const r = classifyWith(dir, {
      classify: envelope({
        items: [
          { id: 10, types: ['article', 'bogus', 'article', 'other'] },
          { id: 999, types: ['article'] },
          { id: 11, types: [] },
        ],
      }),
    })
    assert.ok(r.ok)
    assert.deepEqual([...r.results], [
      [10, ['article', 'other']],
      [11, []],
    ])
    assert.ok(!r.results.has(12))
    assert.ok(!r.results.has(999))
  })
})

test('response: missing id is not written, and is retried on the next selection', () => {
  withDir((dir) => {
    const db = join(dir, 'coach.db')
    seed(db, [{ ts: ago(DAY) }, { ts: ago(DAY) }])
    ensureSchema(db)
    const agy = makeAgy(dir, { classify: envelope({ items: [{ id: 1, types: ['article'] }] }) })
    classifyPending(db, selectPending(db, NOW, DAYS), { agy, model: 'm' }, NOW)
    assert.deepEqual(sqliteRead(db, 'SELECT log_id FROM review_item').map((r) => r.log_id), [1])
    assert.deepEqual(selectPending(db, NOW, DAYS).map((p) => p.id), [2])
  })
})

test('response: non-JSON stdout fails', () => {
  withDir((dir) => {
    const r = classifyWith(dir, { classify: 'sorry, no json' })
    assert.equal(r.ok, false)
  })
})

test('response: status not SUCCESS or no structured_output fails', () => {
  withDir((dir) => {
    assert.equal(classifyWith(dir, { classify: JSON.stringify({ status: 'ERROR' }) }).ok, false)
    assert.equal(classifyWith(dir, { classify: JSON.stringify({ status: 'SUCCESS' }) }).ok, false)
  })
})

test('response: non-zero exit fails even with valid stdout', () => {
  withDir((dir) => {
    const r = classifyWith(dir, { classify: envelope({ items: [] }), exit: 3 })
    assert.equal(r.ok, false)
    assert.match(String((r as { error: string }).error), /exited with 3/)
  })
})

test('response: ENOENT agy path fails', () => {
  const r = classifyBatch(batch, { agy: '/nonexistent/agy', model: 'm' })
  assert.equal(r.ok, false)
  assert.match(String((r as { error: string }).error), /ENOENT/)
})

test('failed batch writes nothing and does not throw', () => {
  withDir((dir) => {
    const db = join(dir, 'coach.db')
    seed(db, [{ ts: ago(DAY) }])
    ensureSchema(db)
    const agy = makeAgy(dir, { classify: 'nope' })
    classifyPending(db, selectPending(db, NOW, DAYS), { agy, model: 'm' }, NOW)
    assert.equal(sqliteRead(db, 'SELECT count(*) AS n FROM review_item')[0]!.n, 0)
  })
})

test('original === rewritten: stored as no errors without calling agy', () => {
  withDir((dir) => {
    const db = join(dir, 'coach.db')
    const calls = join(dir, 'calls')
    process.env.FAKE_AGY_CALLS = calls
    try {
      seed(db, [{ ts: ago(DAY), original: 'All good.', rewritten: 'All good.' }])
      ensureSchema(db)
      const agy = makeAgy(dir, { classify: envelope({ items: [] }) })
      classifyPending(db, selectPending(db, NOW, DAYS), { agy, model: 'm' }, NOW)
      assert.equal(existsSync(calls), false)
      const row = sqliteRead(db, 'SELECT data FROM review_item WHERE log_id = 1')[0]!
      const data = JSON.parse(String(row.data))
      assert.deepEqual(data.types, [])
      assert.equal(data.model, 'none')
      assert.equal(data.taxonomy, TAXONOMY_VERSION)
    } finally {
      delete process.env.FAKE_AGY_CALLS
    }
  })
})

// ---------- stats ----------

test('stats: 3 article errors in one sentence count once; unanalyzed not in denominator', () => {
  withDir((dir) => {
    const db = join(dir, 'coach.db')
    seed(db, [
      { ts: ago(DAY), original: 'fix bug in code of test', rewritten: 'fix the bug in the code of the test' },
      { ts: ago(2 * DAY) },
      { ts: ago(3 * DAY) }, // unanalyzed
      { ts: ago(3 * DAY) }, // old taxonomy: counts as unanalyzed
      { ts: ago(3 * DAY), status: 'error' }, // never counted
    ])
    ensureSchema(db)
    review(db, 1, ['article', 'article', 'article'].slice(0, 1)) // deduped by the writer
    review(db, 2, [])
    review(db, 4, ['tone'], 0)
    const s = computeStats(db, NOW, DAYS)
    assert.equal(s.total, 2)
    assert.equal(s.withErrors, 1)
    assert.equal(s.unanalyzed, 2)
    assert.deepEqual(s.top.map((t) => [t.type, t.count]), [['article', 1]])
    assert.equal(s.top[0]!.examples[0]!.original, 'fix bug in code of test')
  })
})

test('stats: top 3 by count, examples limited to 5 and newest first', () => {
  withDir((dir) => {
    const db = join(dir, 'coach.db')
    const rows: Seed[] = []
    for (let i = 0; i < 7; i++) rows.push({ ts: ago((8 - i) * 3_600_000), original: `o${i}`, rewritten: `r${i}` })
    seed(db, rows)
    ensureSchema(db)
    for (let id = 1; id <= 7; id++) review(db, id, ['article'])
    for (let id = 1; id <= 3; id++) review(db, id, ['article', 'tone'])
    for (let id = 1; id <= 2; id++) review(db, id, ['article', 'tone', 'preposition'])
    review(db, 1, ['article', 'tone', 'preposition', 'other'])
    const s = computeStats(db, NOW, DAYS)
    assert.deepEqual(s.top.map((t) => [t.type, t.count]), [['article', 7], ['tone', 3], ['preposition', 2]])
    assert.deepEqual(s.top[0]!.examples.map((e) => e.original), ['o6', 'o5', 'o4', 'o3', 'o2'])
  })
})

// ---------- report ----------

const range = { from: new Date('2026-12-10T08:00:00Z'), to: new Date('2026-12-17T08:00:00Z') }
const ex = (n: number) => Array.from({ length: n }, (_, i) => ({ original: `bad ${i}`, rewritten: `good ${i}` }))
const baseStats: Stats = {
  total: 380,
  withErrors: 156,
  prevTotal: 100,
  prevWithErrors: 47,
  unanalyzed: 0,
  top: [
    { type: 'missing-auxiliary', count: 12, examples: ex(2) },
    { type: 'article', count: 9, examples: ex(1) },
  ],
}
const explanation: Explanation = {
  sections: [
    { type: 'missing-auxiliary', rule: 'R1', pattern: 'P1', tip: 'T1' },
    { type: 'article', rule: 'R2', pattern: 'P2', tip: 'T2' },
  ],
  focus: { type: 'missing-auxiliary', why: 'WHY' },
}

test('report: full explanation, fewer than 3 types', () => {
  const md = renderReport(baseStats, explanation, range)
  assert.equal(
    md,
    [
      '# Sidebar Coach 回顧 2026-12-10 ～ 2026-12-17',
      '',
      '## 下週練習重點：缺少助動詞',
      'WHY',
      '',
      '## 1. 缺少助動詞（12 句）',
      '規則：R1',
      '你常這樣寫：P1',
      '- bad 0 → good 0',
      '- bad 1 → good 1',
      '記法：T1',
      '',
      '## 2. 冠詞（9 句）',
      '規則：R2',
      '你常這樣寫：P2',
      '- bad 0 → good 0',
      '記法：T2',
      '',
      '---',
      '參考：分析 380 句，其中 41% 有錯（上期 47%）',
      '',
    ].join('\n'),
  )
})

test('report: no errors', () => {
  const md = renderReport({ ...baseStats, withErrors: 0, top: [] }, null, range)
  assert.match(md, /沒有發現錯誤/)
  assert.doesNotMatch(md, /說明產生失敗/)
  assert.doesNotMatch(md, /^## /m)
  assert.match(md, /參考：分析 380 句，其中 0% 有錯（上期 47%）/)
})

test('report: nothing analyzed', () => {
  const md = renderReport({ ...baseStats, total: 0, withErrors: 0, top: [], unanalyzed: 4 }, null, range)
  assert.match(md, /沒有已分析的句子/)
  assert.match(md, /參考：分析 0 句，4 句未分析/)
})

test('report: explanation failure keeps numbers and examples, marks failure', () => {
  const md = renderReport(baseStats, null, range)
  assert.match(md, /## 1\. 缺少助動詞（12 句）\n- bad 0 → good 0\n- bad 1 → good 1\n\n## 2\. 冠詞（9 句）/)
  assert.doesNotMatch(md, /規則：|你常這樣寫：|記法：|下週練習重點/)
  const lines = md.trimEnd().split('\n')
  // a blank line stays between the text and `---`, otherwise Markdown renders a setext heading
  assert.equal(lines.at(-4), '說明產生失敗')
  assert.equal(lines.at(-3), '')
  assert.equal(lines.at(-2), '---')
  assert.match(lines.at(-1)!, /^參考：/)
})

test('report: footer without previous period, with unanalyzed count', () => {
  const noPrev = renderReport({ ...baseStats, prevTotal: 0, prevWithErrors: 0 }, explanation, range)
  assert.match(noPrev, /參考：分析 380 句，其中 41% 有錯\n/)
  assert.doesNotMatch(noPrev, /上期/)
  const un = renderReport({ ...baseStats, unanalyzed: 5 }, explanation, range)
  assert.match(un, /參考：分析 380 句，其中 41% 有錯（上期 47%），5 句未分析\n/)
})

// ---------- e2e ----------

test('e2e: two runs, second makes no classification calls', () => {
  withDir((dir) => {
    const db = join(dir, 'data', 'coach.db')
    const calls = join(dir, 'calls')
    const now = Date.now()
    const t = (d: number) => new Date(now - d * DAY).toISOString()
    execFileSync('mkdir', ['-p', join(dir, 'data')])
    seed(db, [
      { ts: t(1), original: 'it not work', rewritten: "it doesn't work" },
      { ts: t(2), original: 'fix bug', rewritten: 'fix the bug' },
      { ts: t(3), original: 'same', rewritten: 'same' },
      { ts: t(4), status: 'error' },
      { ts: t(9), original: 'old bug', rewritten: 'the old bug' }, // previous period
    ])
    const agy = makeAgy(dir, {
      classify: envelope({
        items: [
          { id: 1, types: ['missing-auxiliary'] },
          { id: 2, types: ['article'] },
          { id: 5, types: ['article'] },
        ],
      }),
      report: envelope({
        sections: [
          { type: 'missing-auxiliary', rule: 'R1', pattern: 'P1', tip: 'T1' },
          { type: 'article', rule: 'R2', pattern: 'P2', tip: 'T2' },
        ],
        focus: { type: 'article', why: 'WHY' },
      }),
    })
    const run = () =>
      spawnSync(
        process.execPath,
        [join(import.meta.dirname, 'review.ts'), '--db', db, '--agy', agy],
        { encoding: 'utf8', env: { ...process.env, FAKE_AGY_CALLS: calls } },
      )
    const classifyCalls = () =>
      existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').filter((l) => l.includes('"required":["items"]')).length : 0

    const first = run()
    assert.equal(first.status, 0, first.stderr)
    assert.equal(classifyCalls(), 1)
    assert.equal(sqliteRead(db, 'SELECT count(*) AS n FROM review_item')[0]!.n, 4)
    assert.equal(sqliteRead(db, 'PRAGMA user_version')[0]!.user_version, 1)
    const reportFile = join(dir, 'data', 'reports', `${localDate(new Date(now))}.md`)
    assert.ok(existsSync(reportFile))
    assert.equal(readFileSync(reportFile, 'utf8'), first.stdout)
    assert.match(first.stdout, /## 下週練習重點：冠詞\nWHY/)
    assert.match(first.stdout, /## 1\. 冠詞（1 句）|## 1\. 缺少助動詞（1 句）/)
    assert.match(first.stdout, /參考：分析 3 句，其中 67% 有錯（上期 100%）\n/)

    const second = run()
    assert.equal(second.status, 0, second.stderr)
    assert.equal(classifyCalls(), 1)
    assert.equal(sqliteRead(db, 'SELECT count(*) AS n FROM review_item')[0]!.n, 4)
  })
})

test('e2e: missing database exits 1', () => {
  const r = spawnSync(process.execPath, [join(import.meta.dirname, 'review.ts'), '--db', '/nonexistent/x.db'], {
    encoding: 'utf8',
  })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /not found/)
})
