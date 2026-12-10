import type { EngineInterface as Engine } from 'claude-code'
import { buildInsert, buildRecentQuery, parseJsonRows } from './sql.ts'

export async function dataDir($: Engine): Promise<string> {
  const home = (await $.env.get('HOME')) ?? ''
  return `${home}/.local/share/sidebar-coach`
}

export async function dbPath($: Engine): Promise<string> {
  return `${await dataDir($)}/coach.db`
}

/** Failures go to the debug log only; nothing is drawn on screen. */
export async function insertRecord($: Engine, record: Record<string, unknown>): Promise<void> {
  try {
    const res = await $.process.run(['sqlite3', await dbPath($)], {
      stdin: buildInsert(record),
      timeoutMs: 5000,
    })
    if (res.exitCode !== 0) {
      $.ui.log(`sidebar-coach: sqlite3 insert failed (${res.exitCode}): ${res.stderr}`, { to: 'debug' })
    }
  } catch (err) {
    $.ui.log(`sidebar-coach: sqlite3 insert failed: ${String(err)}`, { to: 'debug' })
  }
}

export type Recent = { rows: Record<string, unknown>[]; missing: boolean }

/** Latest rows, newest first. `missing` is true when the database file does not exist yet. */
export async function readRecent($: Engine, limit: number): Promise<Recent> {
  const res = await $.process.run(
    ['sqlite3', '-readonly', '-json', await dbPath($), buildRecentQuery(limit)],
    { timeoutMs: 5000 },
  )
  if (res.exitCode !== 0) {
    if (/unable to open database/.test(res.stderr)) return { rows: [], missing: true }
    throw new Error(res.stderr.trim() || `sqlite3 exited ${res.exitCode}`)
  }
  return { rows: parseJsonRows(res.stdout), missing: false }
}
