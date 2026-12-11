import type { EngineInterface, Register } from 'claude-code'
import { cleanText, shouldCoach } from './filter.ts'
import { dataDir, insertRecord, readRecent, writeUsage } from './db.ts'
import {
  configFrom,
  errorText,
  modelLabel,
  runAgy,
  runHaiku,
  type Config,
  type Outcome,
} from './providers.ts'

const MAX_QUEUE = 5

type Job = { original: string; cwd: string; sessionId: string }

function basename(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() ?? ''
}

function formatRows(rows: Record<string, unknown>[]): string {
  const blocks = rows.map((row) => {
    let d: Record<string, string | undefined> = {}
    try {
      d = JSON.parse(String(row.data))
    } catch {}
    const head = `[${d.project ?? '?'}] ${d.ts ?? ''}`
    if (d.status === 'error') return `${head}\n${d.original ?? ''}\n⚠ ${d.error ?? 'error'}`
    return `${head}\n${d.original ?? ''}\n→ ${d.rewritten ?? ''}\n💬 ${d.notes ?? ''}`
  })
  return blocks.join('\n\n')
}

type Dollar = EngineInterface

// Module-level state: validate only lets `$` flow into top-level functions.
const queue: Job[] = []
let running = false
let agyDir: string | undefined

async function getAgyDir($: Dollar): Promise<string> {
  if (agyDir) return agyDir
  const env = await $.process.hookEnv()
  const dir = `${env.CLAUDE_PLUGIN_DATA}/agy-cwd`
  await $.fs.write(`${dir}/.keep`, '')
  agyDir = dir
  return dir
}

async function runJob($: Dollar, cfg: Config, job: Job): Promise<void> {
  const started = await $.clock.now()
  let outcome: Outcome
  if (cfg.provider === 'haiku') {
    outcome = await runHaiku($, cfg, job.original)
  } else {
    try {
      outcome = await runAgy($, cfg, await getAgyDir($), job.original)
    } catch (err) {
      outcome = { ok: false, error: errorText(err) }
    }
  }
  const ended = await $.clock.now()
  await insertRecord($, {
    ts: new Date(ended).toISOString(),
    project: basename(job.cwd),
    cwd: job.cwd,
    sessionId: job.sessionId,
    provider: cfg.provider,
    model: modelLabel(cfg),
    ms: ended - started,
    original: job.original,
    ...(outcome.ok
      ? { rewritten: outcome.rewritten, notes: outcome.notes, status: 'ok' }
      : { status: 'error', error: outcome.error }),
  })
}

async function drain($: Dollar, cfg: Config): Promise<void> {
  if (running) return
  running = true
  try {
    for (let job = queue.shift(); job; job = queue.shift()) {
      try {
        await runJob($, cfg, job)
      } catch (err) {
        $.ui.log(`sidebar-coach: job failed: ${String(err)}`, { to: 'debug' })
      }
    }
  } finally {
    running = false
  }
}

async function enqueue($: Dollar, cfg: Config, text: string): Promise<void> {
  const original = await $.session.redact(text)
  const cwd = await $.session.cwd()
  const sessionId = await $.session.id()
  if (queue.length >= MAX_QUEUE) {
    const dropped = queue.shift()
    $.ui.log(`sidebar-coach: queue full, dropped oldest: ${dropped?.original.slice(0, 40)}`, {
      to: 'debug',
    })
  }
  queue.push({ original, cwd, sessionId })
  $.clock.after(0, () => {
    void drain($, cfg)
  })
}

async function setup($: Dollar): Promise<void> {
  await $.process.run(['mkdir', '-p', await dataDir($)])
  await getAgyDir($)
  await $.command.register({ name: 'english', description: 'Show your latest English rewrites' })
}

async function showRecent($: Dollar): Promise<{ text: string; isTextDisplayOnly: true }> {
  try {
    const { rows, missing } = await readRecent($, 10)
    if (missing) return { text: '還沒有任何紀錄（資料庫尚未建立）。', isTextDisplayOnly: true }
    if (rows.length === 0) return { text: '還沒有任何紀錄。', isTextDisplayOnly: true }
    return { text: formatRows(rows), isTextDisplayOnly: true }
  } catch (err) {
    return { text: `讀取紀錄失敗：${String(err)}`, isTextDisplayOnly: true }
  }
}

export const register: Register = (on, options) => {
  const cfg = configFrom(options)

  on('session.start', async ($, e, next) => {
    try {
      await setup($)
    } catch (err) {
      $.ui.log(`sidebar-coach: session.start setup failed: ${String(err)}`, { to: 'debug' })
    }
    return next(e)
  })

  on('prompt.submit', ($, e, next) => {
    const text = cleanText(e.text)
    if (shouldCoach(e, text)) {
      enqueue($, cfg, text).catch((err) => {
        $.ui.log(`sidebar-coach: enqueue failed: ${String(err)}`, { to: 'debug' })
      })
    }
    return next(e)
  })

  on('session.measure', ($, e, next) => {
    if (e.changed.includes('rateLimits')) {
      void (async () => writeUsage($, e.rateLimits, await $.session.id()))().catch((err) => {
        $.ui.log(`sidebar-coach: usage write failed: ${String(err)}`, { to: 'debug' })
      })
    }
    return next(e)
  })

  on('command.run', { command: 'english' }, ($) => showRecent($))
}
