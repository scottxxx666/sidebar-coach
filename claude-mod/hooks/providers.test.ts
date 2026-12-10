import { describe, expect, test, type Engine } from 'claude-code/testing'
import { buildPrompt } from './providers.ts'
import { agyOk, flush, inserted, ok, typed, world } from './testkit.ts'

const TEXT = 'help me fix this bug please'
const isAgy = (argv: readonly string[]) => argv[0] === 'agy'

async function runOnce($: Engine, w: ReturnType<typeof world>) {
  await typed($, TEXT)
  await flush(w.clock)
  return { rec: inserted(w.calls)[0]!, agy: w.calls.find((c) => isAgy(c.argv)) }
}

describe('agy provider', () => {
  test('success: exact argv, run options and record', async ($, on) => {
    const w = world(on, () => agyOk('Please help me fix this bug.', '改成禮貌說法'))
    const { rec, agy } = await runOnce($, w)
    expect(rec).toMatchObject({ status: 'ok', rewritten: 'Please help me fix this bug.', notes: '改成禮貌說法', provider: 'agy' })
    const argv = agy!.argv
    expect(argv.slice(0, 3)).toEqual(['agy', '-p', buildPrompt(TEXT)])
    expect(argv.slice(3, 6)).toEqual(['--output-format', 'json', '--json-schema'])
    expect(JSON.parse(argv[6]!).required).toEqual(['rewritten', 'notes'])
    expect(argv.slice(7)).toEqual(['--model', 'gemini-4-hydrogen-low', '--mode', 'plan', '--sandbox', '--print-timeout', '60s'])
    expect(agy!.init).toEqual({ cwd: '/data/agy-cwd', stdin: '', timeoutMs: 65000 })
    expect(agy!.init!.terminal).toBeUndefined()
    expect(agy!.init!.sandbox).toBeUndefined()
  })
  test('prompt wraps the original in triple quotes at the end', () => {
    expect(buildPrompt('hi there').endsWith('"""\nhi there\n"""')).toBe(true)
  })
  test('exitCode not 0 is an error record', async ($, on) => {
    const w = world(on, (c) => (isAgy(c.argv) ? ok('', 'boom', 2) : ok()))
    const { rec } = await runOnce($, w)
    expect(rec.status).toBe('error')
    expect(String(rec.error)).toContain('exit 2')
  })
  test('ENOENT reject is an error record', async ($, on) => {
    const w = world(on, (c) => {
      if (isAgy(c.argv)) return { deny: 'spawn agy ENOENT' }
      return ok()
    })
    const { rec } = await runOnce($, w)
    expect(rec.status).toBe('error')
    expect(String(rec.error)).toContain('ENOENT')
  })
  test('timeout reject is an error record', async ($, on) => {
    const w = world(on, (c) => {
      if (isAgy(c.argv)) return { deny: 'aborted: still running after 65000ms' }
      return ok()
    })
    const { rec } = await runOnce($, w)
    expect(String(rec.error)).toContain('still running after 65000ms')
  })
  test('error text is cut to 500 characters', async ($, on) => {
    const w = world(on, (c) => (isAgy(c.argv) ? ok('', 'x'.repeat(2000), 1) : ok()))
    const { rec } = await runOnce($, w)
    expect(String(rec.error).length).toBe(500)
  })
  test('stdout that is not JSON is an error record', async ($, on) => {
    const w = world(on, (c) => (isAgy(c.argv) ? ok('hello') : ok()))
    const { rec } = await runOnce($, w)
    expect(rec.status).toBe('error')
    expect(String(rec.error)).toContain('not JSON')
  })
  test('status other than SUCCESS is an error record', async ($, on) => {
    const w = world(on, (c) =>
      isAgy(c.argv) ? ok(JSON.stringify({ status: 'ERROR', structured_output: { rewritten: 'a', notes: 'b' } })) : ok(),
    )
    expect((await runOnce($, w)).rec.status).toBe('error')
  })
  test('missing structured_output is an error record', async ($, on) => {
    const w = world(on, (c) => (isAgy(c.argv) ? ok(JSON.stringify({ status: 'SUCCESS' })) : ok()))
    const { rec } = await runOnce($, w)
    expect(rec.status).toBe('error')
    expect(String(rec.error)).toContain('rewritten')
  })
  test('structured_output without rewritten is an error record', async ($, on) => {
    const w = world(on, (c) =>
      isAgy(c.argv) ? ok(JSON.stringify({ status: 'SUCCESS', structured_output: { notes: 'n' } })) : ok(),
    )
    expect((await runOnce($, w)).rec.status).toBe('error')
  })
})

test('empty agyModel passes no --model', { options: { agyModel: '' } }, async ($, on) => {
  const w = world(on, (c) => (isAgy(c.argv) ? agyOk('x') : ok()))
  const { rec, agy } = await runOnce($, w)
  expect(agy!.argv.includes('--model')).toBe(false)
  expect(rec.model).toBe('default')
})

test('agyPath, agyModel and timeoutSec are used', { options: { agyPath: '/opt/agy', agyModel: 'm-1', timeoutSec: 10 } }, async ($, on) => {
  const w = world(on, (c) => (c.argv[0] === '/opt/agy' ? agyOk('x') : ok()))
  await typed($, TEXT)
  await flush(w.clock)
  const agy = w.calls.find((c) => c.argv[0] === '/opt/agy')!
  expect(agy.argv.slice(7)).toEqual(['--model', 'm-1', '--mode', 'plan', '--sandbox', '--print-timeout', '10s'])
  expect(agy.init!.timeoutMs).toBe(15000)
  expect(inserted(w.calls)[0]!.model).toBe('m-1')
})

describe('haiku provider', () => {
  test('success', { options: { provider: 'haiku' } }, async ($, on) => {
    const w = world(on, () => ok())
    let input: Record<string, unknown> = {}
    on('model.complete', (_, e) => {
      input = e as never
      return { value: { isAnswered: true, text: '{"rewritten":"R","notes":"N"}', usage: {} as never } }
    })
    const { rec } = await runOnce($, w)
    expect(rec).toMatchObject({ provider: 'haiku', model: 'haiku', status: 'ok', rewritten: 'R', notes: 'N' })
    expect(input.model).toBe('haiku')
    expect(input.effort).toBe('low')
    expect(input.timeoutMs).toBe(65000)
    expect(w.calls.some((c) => isAgy(c.argv))).toBe(false)
  })
  test('not answered is an error record', { options: { provider: 'haiku' } }, async ($, on) => {
    const w = world(on, () => ok())
    on('model.complete', () => ({
      value: { isAnswered: false, reason: 'api-error', status: 500, error: {} as never, usage: {} as never },
    }))
    expect((await runOnce($, w)).rec.status).toBe('error')
  })
  test('non-JSON text is an error record', { options: { provider: 'haiku' } }, async ($, on) => {
    const w = world(on, () => ok())
    on('model.complete', () => ({ value: { isAnswered: true, text: 'nope', usage: {} as never } }))
    expect((await runOnce($, w)).rec.status).toBe('error')
  })
})
