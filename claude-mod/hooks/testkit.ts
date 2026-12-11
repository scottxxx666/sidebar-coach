import type { On, ProcessRunInit, ProcessRunResult } from 'claude-code'
import { mock, type Engine } from 'claude-code/testing'

export type Call = { argv: readonly string[]; init?: ProcessRunInit }
export type Reject = { deny: string }
export type Runner = (call: Call) => ProcessRunResult | Reject | Promise<ProcessRunResult | Reject>

export const ok = (stdout = '', stderr = '', exitCode = 0): ProcessRunResult => ({
  exitCode,
  stdout,
  stderr,
  isStdoutTruncated: false,
  isStderrTruncated: false,
})

export const agyOk = (rewritten: string, notes = '說明'): ProcessRunResult =>
  ok(JSON.stringify({ status: 'SUCCESS', structured_output: { rewritten, notes } }))

/** Mocks everything beneath the plugin; `run` answers every `$.process.run`. */
export function world(on: On, run: Runner) {
  const clock = mock.clock(on, { now: Date.parse('2026-12-10T08:00:00.000Z') })
  mock.env(on, { HOME: '/home/u' })
  const calls: Call[] = []
  const logs: string[] = []
  const written: string[] = []
  const writes: { path: string; text: string }[] = []
  const renamed: { from: string; to: string }[] = []
  const failWrite = { error: undefined as string | undefined }
  const registered: string[] = []
  const seen: { text: string }[] = []
  on('prompt.submit', (_, e) => {
    seen.push(e)
    return { text: e.text }
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('process.run', async (_, e) => {
    const call = { argv: e.argv, init: e.init }
    calls.push(call)
    const out = await run(call)
    return 'deny' in out ? { deny: out.deny } : { value: out }
  })
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_DATA: '/data' } }))
  on('fs.write', (_, e) => {
    if (failWrite.error) return { deny: failWrite.error }
    written.push(e.path)
    writes.push({ path: e.path, text: e.text })
    return { value: undefined }
  })
  on('fs.rename', (_, e) => {
    renamed.push({ from: e.from, to: e.to })
    return { value: undefined }
  })
  on('command.register', (_, e) => {
    registered.push((e as { name: string }).name)
    return { value: { command: 'english' } }
  })
  on('session.cwd', () => ({ value: '/a/proj' }))
  on('session.id', () => ({ value: 'sid-1' }))
  on('session.redact', (_, e) => ({ value: e.text.replaceAll('sk-SECRET', '[redacted]') }))
  on('ui.log', (_, e) => {
    logs.push(e.text)
    return { value: undefined }
  })
  return { clock, calls, logs, written, writes, renamed, failWrite, registered, seen }
}

/** Runs timers and background work until nothing is left. */
export async function flush(clock: { advance: (ms: number) => Promise<void>; settle: () => Promise<void> }) {
  for (let i = 0; i < 5; i++) {
    await clock.advance(0)
    await clock.settle()
  }
}

/** The records the plugin inserted, parsed back out of the sqlite3 stdin scripts. */
export function inserted(calls: readonly Call[]): Record<string, unknown>[] {
  return calls
    .filter((c) => c.argv[0] === 'sqlite3' && c.init?.stdin?.includes('INSERT INTO log'))
    .map((c) => {
      const m = /INSERT INTO log\(data\) VALUES \('(.*)'\);\n/.exec(c.init!.stdin!)
      return JSON.parse(m![1]!.replaceAll("''", "'"))
    })
}

/** Raises `prompt.submit` as the person's Enter: the test kit stamps no origin, so one is given. */
export function typed($: Engine, text: string, over: object = {}) {
  return $.prompt.submit({ text, origin: { kind: 'composer' }, ...over } as never)
}
