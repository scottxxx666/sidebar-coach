import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { parseJsonRows, quote } from '../claude-mod/hooks/sql.ts'

const SQLITE = '/usr/bin/sqlite3'
const DAY_MS = 86_400_000
const BATCH_SIZE = 50
const AGY_KILL_MS = 605_000

export const TAXONOMY_VERSION = 1

export const TAXONOMY: { key: string; zh: string; definition: string }[] = [
  { key: 'subject-verb-agreement', zh: '主詞動詞一致', definition: 'e.g. "the test fail" -> "fails"' },
  { key: 'missing-auxiliary', zh: '缺少助動詞', definition: 'e.g. "it not work", "this function not return"' },
  {
    key: 'verb-form',
    zh: '動詞形式',
    definition:
      'wrong verb form other than tense or agreement: missing or extra "to" (e.g. "want add", "should to use"), "-ing" vs base form (e.g. "tried restart"), a noun used as a verb (e.g. "backup the database")',
  },
  { key: 'singular-plural', zh: '單複數', definition: 'wrong noun number, e.g. "unit test" -> "tests", "there is many items"' },
  { key: 'verb-tense', zh: '時態', definition: 'e.g. "yesterday" with present tense' },
  { key: 'article', zh: '冠詞', definition: 'missing, extra or wrong a/an/the' },
  { key: 'preposition', zh: '介系詞', definition: 'e.g. "explain me", "add ... in"' },
  {
    key: 'word-choice',
    zh: '用字',
    definition: 'only single-word or short-phrase substitutions; a whole-sentence rewrite does not count',
  },
  {
    key: 'word-order',
    zh: '語序',
    definition: 'includes questions without inversion; a whole-sentence rewrite also counts here',
  },
  { key: 'run-on-sentence', zh: '連寫句', definition: 'two independent clauses joined with a comma' },
  { key: 'tone', zh: '語氣', definition: 'only politeness and directness; contractions do not count' },
  { key: 'other', zh: '其他', definition: 'none of the above' },
]

const TYPE_KEYS = new Set(TAXONOMY.map((t) => t.key))
const zhName = (key: string) => TAXONOMY.find((t) => t.key === key)?.zh ?? key

export const CLASSIFY_SCHEMA = {
  type: 'object',
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'integer' }, types: { type: 'array', items: { type: 'string' } } },
        required: ['id', 'types'],
        additionalProperties: false,
      },
    },
  },
  required: ['items'],
  additionalProperties: false,
}

export const REPORT_SCHEMA = {
  type: 'object',
  properties: {
    sections: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          type: { type: 'string' },
          rule: { type: 'string' },
          pattern: { type: 'string' },
          tip: { type: 'string' },
        },
        required: ['type', 'rule', 'pattern', 'tip'],
        additionalProperties: false,
      },
    },
    focus: {
      type: 'object',
      properties: { type: { type: 'string' }, why: { type: 'string' } },
      required: ['type', 'why'],
      additionalProperties: false,
    },
  },
  required: ['sections', 'focus'],
  additionalProperties: false,
}

export type Pair = { original: string; rewritten: string }
export type BatchItem = { id: number; original: string; rewritten: string }
export type TypeStat = { type: string; count: number; examples: Pair[] }
export type Stats = {
  total: number
  withErrors: number
  prevTotal: number
  prevWithErrors: number
  unanalyzed: number
  top: TypeStat[]
}
export type Explanation = {
  sections: { type: string; rule: string; pattern: string; tip: string }[]
  focus: { type: string; why: string }
}
export type AgyOptions = { agy: string; model: string }
export type AgyResult = { ok: true; value: Record<string, unknown> } | { ok: false; error: string }

// ---------- sqlite ----------

export function sqliteWrite(db: string, sql: string): void {
  execFileSync(SQLITE, [db], { input: `.timeout 3000\n${sql}\n`, encoding: 'utf8', maxBuffer: 1 << 28 })
}

export function sqliteRead(db: string, sql: string): Record<string, unknown>[] {
  return parseJsonRows(
    execFileSync(SQLITE, ['-readonly', '-json', db, sql], { encoding: 'utf8', maxBuffer: 1 << 28 }),
  )
}

export function ensureSchema(db: string): void {
  sqliteWrite(
    db,
    `CREATE TABLE IF NOT EXISTS review_item (log_id INTEGER PRIMARY KEY REFERENCES log(id), data TEXT NOT NULL CHECK (json_valid(data)));
PRAGMA user_version = 1;`,
  )
}

const iso = (ms: number) => new Date(ms).toISOString()
const okRow = `l.data->>'status' = 'ok' AND l.data->>'original' IS NOT NULL AND l.data->>'rewritten' IS NOT NULL`
const currentItem = `r.log_id IS NOT NULL AND COALESCE(r.data->>'taxonomy', 0) >= ${TAXONOMY_VERSION}`

export function selectPending(db: string, now: Date, days: number): BatchItem[] {
  const cutoff = iso(now.getTime() - 2 * days * DAY_MS)
  const rows = sqliteRead(
    db,
    `SELECT l.id AS id, l.data->>'original' AS original, l.data->>'rewritten' AS rewritten
FROM log l LEFT JOIN review_item r ON r.log_id = l.id
WHERE ${okRow} AND l.data->>'ts' >= ${quote(cutoff)} AND NOT (${currentItem})
ORDER BY l.id`,
  )
  return rows.map((r) => ({ id: Number(r.id), original: String(r.original), rewritten: String(r.rewritten) }))
}

export function buildReviewWrite(
  rows: { id: number; types: string[]; model: string }[],
  now: Date,
  taxonomy = TAXONOMY_VERSION,
): string {
  const values = rows.map((r) => {
    const data = JSON.stringify({ types: r.types, taxonomy, model: r.model, ts: now.toISOString() })
    return `INSERT OR REPLACE INTO review_item(log_id, data) VALUES (${Math.trunc(r.id)}, ${quote(data)});`
  })
  return ['BEGIN;', ...values, 'COMMIT;'].join('\n')
}

// ---------- stats ----------

function periodCounts(db: string, from: number, to: number) {
  const where = `${okRow} AND l.data->>'ts' >= ${quote(iso(from))} AND l.data->>'ts' < ${quote(iso(to))}`
  const join = `FROM log l JOIN review_item r ON r.log_id = l.id`
  const cur = `r.data->>'taxonomy' >= ${TAXONOMY_VERSION}`
  const c = sqliteRead(
    db,
    `SELECT count(*) AS total, coalesce(sum(json_array_length(r.data->'types') > 0), 0) AS errs ${join} WHERE ${where} AND ${cur}`,
  )[0]!
  return { total: Number(c.total), withErrors: Number(c.errs) }
}

export function computeStats(db: string, now: Date, days: number): Stats {
  const n = now.getTime()
  const start = n - days * DAY_MS
  const prevStart = n - 2 * days * DAY_MS
  const curP = periodCounts(db, start, n)
  const prevP = periodCounts(db, prevStart, start)
  const where = `${okRow} AND l.data->>'ts' >= ${quote(iso(start))} AND l.data->>'ts' < ${quote(iso(n))}`
  const unRows = sqliteRead(
    db,
    `SELECT count(*) AS n FROM log l LEFT JOIN review_item r ON r.log_id = l.id WHERE ${where} AND NOT (${currentItem})`,
  )
  const typeRows = sqliteRead(
    db,
    `SELECT j.value AS type, count(DISTINCT l.id) AS n
FROM log l JOIN review_item r ON r.log_id = l.id, json_each(r.data->'types') j
WHERE ${where} AND r.data->>'taxonomy' >= ${TAXONOMY_VERSION}
GROUP BY j.value ORDER BY n DESC, j.value LIMIT 3`,
  )
  const top = typeRows.map((t) => {
    const type = String(t.type)
    const ex = sqliteRead(
      db,
      `SELECT l.data->>'original' AS original, l.data->>'rewritten' AS rewritten
FROM log l JOIN review_item r ON r.log_id = l.id
WHERE ${where} AND r.data->>'taxonomy' >= ${TAXONOMY_VERSION}
AND EXISTS (SELECT 1 FROM json_each(r.data->'types') j WHERE j.value = ${quote(type)})
ORDER BY l.data->>'ts' DESC, l.id DESC LIMIT 5`,
    )
    return {
      type,
      count: Number(t.n),
      examples: ex.map((e) => ({ original: String(e.original), rewritten: String(e.rewritten) })),
    }
  })
  return {
    total: curP.total,
    withErrors: curP.withErrors,
    prevTotal: prevP.total,
    prevWithErrors: prevP.withErrors,
    unanalyzed: Number(unRows[0]!.n),
    top,
  }
}

// ---------- agy ----------

export function runAgy(prompt: string, schema: object, opts: AgyOptions): AgyResult {
  const cwd = mkdtempSync(join(tmpdir(), 'coach-agy-'))
  try {
    const argv = [
      '-p', prompt,
      '--output-format', 'json',
      '--json-schema', JSON.stringify(schema),
      '--model', opts.model,
      '--mode', 'plan',
      '--sandbox',
      '--print-timeout', '600s',
    ]
    const r = spawnSync(opts.agy, argv, {
      cwd,
      input: '',
      encoding: 'utf8',
      timeout: AGY_KILL_MS,
      killSignal: 'SIGKILL',
      maxBuffer: 1 << 28,
    })
    if (r.error) return { ok: false, error: `agy failed to run: ${r.error.message}` }
    if (r.status !== 0) {
      return { ok: false, error: `agy exited with ${r.status ?? r.signal}: ${String(r.stderr).slice(0, 300)}` }
    }
    let out: any
    try {
      out = JSON.parse(r.stdout)
    } catch {
      return { ok: false, error: `agy stdout is not JSON: ${String(r.stdout).slice(0, 200)}` }
    }
    if (out?.status !== 'SUCCESS') return { ok: false, error: `agy status ${JSON.stringify(out?.status)}` }
    const so = out.structured_output
    if (so === null || typeof so !== 'object' || Array.isArray(so)) {
      return { ok: false, error: 'agy reply has no structured_output object' }
    }
    return { ok: true, value: so }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

export function buildClassifyPrompt(batch: BatchItem[]): string {
  const lines = TAXONOMY.map((t) => `- ${t.key}: ${t.definition}`).join('\n')
  const items = batch.map(({ id, original, rewritten }) => ({ id, original, rewritten }))
  return (
    'You are an English writing teacher. For each item, compare `original` (written by a non-native developer) with `rewritten` (a native rewrite). List which error types the original contains, using only these types:\n' +
    lines +
    '\nCount each type at most once per item. Ignore changes that are purely stylistic and not errors. Ignore capitalization and punctuation entirely. Output JSON only.\n\n"""\n' +
    JSON.stringify(items) +
    '\n"""'
  )
}

export function normalizeTypes(types: unknown): string[] {
  if (!Array.isArray(types)) return []
  const out: string[] = []
  for (const t of types) {
    const key = typeof t === 'string' && TYPE_KEYS.has(t) ? t : 'other'
    if (!out.includes(key)) out.push(key)
  }
  return out
}

/** Ids outside the batch are ignored; ids the model skipped are absent from the result. */
export function parseClassification(value: Record<string, unknown>, batch: BatchItem[]): Map<number, string[]> {
  const ids = new Set(batch.map((b) => b.id))
  const result = new Map<number, string[]>()
  const items = value.items
  if (!Array.isArray(items)) return result
  for (const it of items) {
    if (it === null || typeof it !== 'object') continue
    const id = (it as { id?: unknown }).id
    if (typeof id !== 'number' || !ids.has(id)) continue
    result.set(id, normalizeTypes((it as { types?: unknown }).types))
  }
  return result
}

export function classifyBatch(
  batch: BatchItem[],
  opts: AgyOptions,
): { ok: true; results: Map<number, string[]> } | { ok: false; error: string } {
  const r = runAgy(buildClassifyPrompt(batch), CLASSIFY_SCHEMA, opts)
  if (!r.ok) return r
  return { ok: true, results: parseClassification(r.value, batch) }
}

export function buildReportPrompt(top: TypeStat[]): string {
  const input = top.map((t) => ({ type: t.type, name: zhName(t.type), examples: t.examples }))
  return (
    "You are an English writing teacher for a Taiwanese software engineer. For each error type below, using the learner's own sentences as examples, write in Traditional Chinese: a one-sentence rule, the most common wrong pattern in these examples, and a short tip to remember it. Finally pick ONE type as next week's focus and explain why. Output JSON only.\n\n\"\"\"\n" +
    JSON.stringify(input) +
    '\n"""'
  )
}

export function parseExplanation(value: Record<string, unknown>): Explanation | null {
  const { sections, focus } = value as { sections?: unknown; focus?: unknown }
  if (!Array.isArray(sections) || focus === null || typeof focus !== 'object') return null
  return value as unknown as Explanation
}

// ---------- report ----------

export const localDate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

const pct = (errs: number, total: number) => Math.round((100 * errs) / total)

export function renderReport(
  stats: Stats,
  explanation: Explanation | null,
  range: { from: Date; to: Date },
): string {
  const out: string[] = [`# Sidebar Coach 回顧 ${localDate(range.from)} ～ ${localDate(range.to)}`, '']
  if (stats.total === 0 || stats.withErrors === 0 || stats.top.length === 0) {
    out.push(stats.total === 0 ? '這段期間沒有已分析的句子。' : '這段期間沒有發現錯誤。', '')
  } else {
    if (explanation) {
      out.push(`## 下週練習重點：${zhName(explanation.focus.type)}`, explanation.focus.why, '')
    }
    stats.top.forEach((t, i) => {
      out.push(`## ${i + 1}. ${zhName(t.type)}（${t.count} 句）`)
      const sec = explanation?.sections.find((s) => s.type === t.type)
      if (sec) {
        out.push(`規則：${sec.rule}`, `你常這樣寫：${sec.pattern}`)
      }
      for (const e of t.examples) out.push(`- ${e.original} → ${e.rewritten}`)
      if (sec) out.push(`記法：${sec.tip}`)
      out.push('')
    })
    if (!explanation) out.push('說明產生失敗', '')
  }
  let footer = `參考：分析 ${stats.total} 句`
  if (stats.total > 0) {
    footer += `，其中 ${pct(stats.withErrors, stats.total)}% 有錯`
    if (stats.prevTotal > 0) footer += `（上期 ${pct(stats.prevWithErrors, stats.prevTotal)}%）`
  }
  if (stats.unanalyzed > 0) footer += `，${stats.unanalyzed} 句未分析`
  out.push('---', footer, '')
  return out.join('\n')
}

// ---------- main ----------

const log = (msg: string) => process.stderr.write(`${msg}\n`)

export function classifyPending(db: string, pending: BatchItem[], opts: AgyOptions, now: Date): void {
  const same = pending.filter((p) => p.original === p.rewritten)
  const todo = pending.filter((p) => p.original !== p.rewritten)
  if (same.length > 0) {
    sqliteWrite(db, buildReviewWrite(same.map((p) => ({ id: p.id, types: [], model: 'none' })), now))
  }
  const batches: BatchItem[][] = []
  for (let i = 0; i < todo.length; i += BATCH_SIZE) batches.push(todo.slice(i, i + BATCH_SIZE))
  batches.forEach((batch, i) => {
    const t0 = Date.now()
    const r = classifyBatch(batch, opts)
    const secs = Math.round((Date.now() - t0) / 1000)
    if (!r.ok) {
      log(`batch ${i + 1}/${batches.length}: ${batch.length} sentences failed after ${secs}s: ${r.error}`)
      return
    }
    log(`batch ${i + 1}/${batches.length}: ${batch.length} sentences … ${secs}s`)
    const rows = [...r.results].map(([id, types]) => ({ id, types, model: opts.model }))
    if (rows.length > 0) sqliteWrite(db, buildReviewWrite(rows, new Date()))
  })
}

export function main(argv: string[]): number {
  const { values } = parseArgs({
    args: argv,
    options: {
      days: { type: 'string', default: '7' },
      model: { type: 'string', default: 'gemini-4-neon-high' },
      agy: { type: 'string', default: 'agy' },
      db: { type: 'string', default: join(homedir(), '.local/share/sidebar-coach/coach.db') },
    },
  })
  const days = Number(values.days)
  if (!(days > 0) || !Number.isFinite(days)) {
    log(`invalid --days: ${values.days}`)
    return 1
  }
  const db = values.db!
  if (!existsSync(db)) {
    log(`database not found: ${db}`)
    return 1
  }
  const opts: AgyOptions = { agy: values.agy!, model: values.model! }
  const now = new Date()

  ensureSchema(db)
  const pending = selectPending(db, now, days)
  log(`${pending.length} sentences to analyze`)
  classifyPending(db, pending, opts, now)

  const stats = computeStats(db, now, days)
  let explanation: Explanation | null = null
  if (stats.withErrors > 0 && stats.top.length > 0) {
    const r = runAgy(buildReportPrompt(stats.top), REPORT_SCHEMA, opts)
    if (r.ok) explanation = parseExplanation(r.value)
    if (!explanation) log(`report explanation failed${r.ok ? ': unexpected shape' : `: ${r.error}`}`)
  }
  const report = renderReport(stats, explanation, { from: new Date(now.getTime() - days * DAY_MS), to: now })
  const dir = join(dirname(db), 'reports')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${localDate(now)}.md`), report)
  process.stdout.write(report)
  return 0
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2))
