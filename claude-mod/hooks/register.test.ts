import { expect, test } from 'claude-code/testing'
import { agyOk, flush, inserted, ok, typed, world } from './testkit.ts'

const isAgy = (argv: readonly string[]) => argv[0] === 'agy'

test('session.start makes the data dir, agy cwd and registers /english', async ($, on) => {
  const w = world(on, () => ok())
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/a/proj', surface: 'terminal', isInteractive: true })
  expect(w.calls[0]!.argv).toEqual(['mkdir', '-p', '/home/u/.local/share/sidebar-coach'])
  expect(w.written).toContain('/data/agy-cwd/.keep')
  expect(w.registered).toEqual(['english'])
})

test('prompt.submit hands next the event unchanged, for coached and skipped prompts alike', async ($, on) => {
  const w = world(on, () => agyOk('x'))
  const text = 'i want you help me fix this bug it not work'
  expect((await typed($, text)).text).toBe(text)
  expect((await typed($, 'ok')).text).toBe('ok')
  await flush(w.clock)
  expect(w.seen.map((e) => e.text)).toEqual([text, 'ok'])
})

test('non-composer origins, slash commands and short prompts are not coached', async ($, on) => {
  const w = world(on, () => agyOk('x'))
  await typed($, 'please fix this bug now', { origin: { kind: 'peer' } })
  await typed($, 'please fix this bug now', { origin: { kind: 'task-notification' } })
  await typed($, 'fix bug')
  await typed($, '請幫我修正這個問題然後再跑一次測試')
  await flush(w.clock)
  expect(w.calls.filter((c) => isAgy(c.argv)).length).toBe(0)
  expect(inserted(w.calls).length).toBe(0)
})

test('hook returns before the provider finishes; one record is written when it does', async ($, on) => {
  let release: () => void = () => {}
  const gate = new Promise<void>((r) => (release = r))
  const w = world(on, async (c) => {
    if (isAgy(c.argv)) {
      await gate
      return agyOk('Please help me.', '說明')
    }
    return ok()
  })
  const r = await typed($, 'help me please now')
  expect(r.text).toBe('help me please now')
  await flush(w.clock)
  expect(w.calls.filter((c) => isAgy(c.argv)).length).toBe(1)
  expect(inserted(w.calls).length).toBe(0)
  release()
  await flush(w.clock)
  const [rec] = inserted(w.calls)
  expect(rec).toMatchObject({
    project: 'proj',
    cwd: '/a/proj',
    sessionId: 'sid-1',
    provider: 'agy',
    model: 'gemini-4-hydrogen-low',
    original: 'help me please now',
    rewritten: 'Please help me.',
    notes: '說明',
    status: 'ok',
  })
  expect(typeof rec!.ms).toBe('number')
  expect(rec!.ts).toBe('2026-12-10T08:00:00.000Z')
})

test('image placeholders and pasted blocks are stripped before coaching', async ($, on) => {
  const w = world(on, () => agyOk('x'))
  await typed($, '[Image #1] help me fix this bug <pasted_content id="p">log log log</pasted_content id="p">')
  await flush(w.clock)
  expect(inserted(w.calls)[0]!.original).toBe('help me fix this bug')
})

test('original is redacted at enqueue time', async ($, on) => {
  const w = world(on, () => agyOk('x'))
  await typed($, 'use key sk-SECRET to call it')
  await flush(w.clock)
  const agy = w.calls.find((c) => isAgy(c.argv))!
  expect(agy.argv[2]!.includes('sk-SECRET')).toBe(false)
  expect(inserted(w.calls)[0]!.original).toBe('use key [redacted] to call it')
})

test('provider failure still writes an error record', async ($, on) => {
  const w = world(on, (c) => {
    if (isAgy(c.argv)) return { deny: 'spawn agy ENOENT' }
    return ok()
  })
  await typed($, 'help me please now')
  await flush(w.clock)
  const [rec] = inserted(w.calls)
  expect(rec).toMatchObject({ status: 'error', original: 'help me please now' })
  expect(String(rec!.error)).toContain('ENOENT')
  expect('rewritten' in rec!).toBe(false)
})

const msg = (i: number) => `please fix bug number ${'abcdefgh'[i - 1]} now`

test('queue runs one at a time, keeps 5 and drops the oldest with a debug log', async ($, on) => {
  const gates: (() => void)[] = []
  let active = 0
  let maxActive = 0
  const w = world(on, async (c) => {
    if (!isAgy(c.argv)) return ok()
    active++
    maxActive = Math.max(maxActive, active)
    await new Promise<void>((r) => gates.push(r))
    active--
    return agyOk('r')
  })
  // prompt a starts and blocks; 2-8 queue up: 7 waiting, cap 5 drops 2 and 3
  await typed($, msg(1))
  await flush(w.clock)
  for (let i = 2; i <= 8; i++) await typed($, msg(i))
  await flush(w.clock)
  expect(w.logs.filter((l) => l.includes('dropped')).length).toBe(2)
  for (let i = 0; i < 6; i++) {
    gates.shift()?.()
    await flush(w.clock)
  }
  expect(maxActive).toBe(1)
  const originals = inserted(w.calls).map((r) => r.original)
  expect(originals).toEqual([1, 4, 5, 6, 7, 8].map((i) => msg(i)))
})

test('sqlite3 insert failure only goes to the debug log', async ($, on) => {
  const w = world(on, (c) => (c.argv[0] === 'sqlite3' ? ok('', 'disk I/O error', 1) : agyOk('r')))
  await typed($, 'help me please now')
  await flush(w.clock)
  expect(w.logs.some((l) => l.includes('insert failed'))).toBe(true)
})

const ENGLISH = {
  command: 'english',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
} as const

const row = (o: Record<string, string>) => ({ id: 1, data: JSON.stringify(o) })

test('/english: database does not exist', async ($, on) => {
  world(on, (c) =>
    c.argv[1] === '-readonly' ? ok('', 'Error: unable to open database "x": unable to open database file', 1) : ok(),
  )
  const r = await $.command.run(ENGLISH)
  expect(r.isTextDisplayOnly).toBe(true)
  expect(r.text).toContain('尚未建立')
})

test('/english: no rows (stdout is an empty string)', async ($, on) => {
  const w = world(on, () => ok(''))
  const r = await $.command.run(ENGLISH)
  expect(r.isTextDisplayOnly).toBe(true)
  expect(r.text).toContain('還沒有')
  const q = w.calls.find((c) => c.argv[1] === '-readonly')!
  expect(q.argv.slice(0, 3)).toEqual(['sqlite3', '-readonly', '-json'])
  expect(q.argv[3]).toBe('/home/u/.local/share/sidebar-coach/coach.db')
  expect(q.argv[4]).toBe('SELECT id, data FROM log ORDER BY id DESC LIMIT 10')
})

test('/english: fewer than 10 rows are all shown, errors too', async ($, on) => {
  const rows = [
    row({ project: 'p', ts: 't2', original: 'bad one', status: 'error', error: 'timeout' }),
    row({ project: 'p', ts: 't1', original: 'it not work', rewritten: "It doesn't work", notes: '補助動詞', status: 'ok' }),
  ]
  world(on, () => ok(JSON.stringify(rows)))
  const r = await $.command.run(ENGLISH)
  expect(r.isTextDisplayOnly).toBe(true)
  expect(r.text).toContain('it not work\n→ It doesn\'t work\n💬 補助動詞')
  expect(r.text).toContain('bad one\n⚠ timeout')
})

const USAGE_DIR = '/home/u/.local/share/sidebar-coach'
const measure = (rateLimits: unknown[], changed: string[]) =>
  ({ context: { window: 200000 }, rateLimits, changed }) as never

test('session.measure: changed rateLimits are written to a temp file, then renamed over usage.json', async ($, on) => {
  const w = world(on, () => ok())
  await $.session.measure(
    measure(
      [
        { kind: 'five_hour', percentUsed: 23.5, resetsAt: '2026-12-10T12:00:00Z', extra: 1 },
        { kind: 'spend_limit', percentUsed: 120 },
      ],
      ['context', 'rateLimits'],
    ),
  )
  await flush(w.clock)
  const tmp = `${USAGE_DIR}/usage.json.sid-1.tmp`
  const wr = w.writes.find((x) => x.path === tmp)!
  expect(JSON.parse(wr.text)).toEqual({
    ts: '2026-12-10T08:00:00.000Z',
    rateLimits: [
      { kind: 'five_hour', percentUsed: 23.5, resetsAt: '2026-12-10T12:00:00Z' },
      { kind: 'spend_limit', percentUsed: 120 },
    ],
  })
  expect(w.renamed).toEqual([{ from: tmp, to: `${USAGE_DIR}/usage.json` }])
})

test('session.measure: no rateLimits change writes nothing', async ($, on) => {
  const w = world(on, () => ok())
  await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 1 }], ['cost']))
  await flush(w.clock)
  expect(w.writes).toEqual([])
  expect(w.renamed).toEqual([])
})

test('session.measure: empty rateLimits are still written', async ($, on) => {
  const w = world(on, () => ok())
  await $.session.measure(measure([], ['rateLimits']))
  await flush(w.clock)
  expect(JSON.parse(w.writes[0]!.text).rateLimits).toEqual([])
  expect(w.renamed.length).toBe(1)
})

test('session.measure: next(e) result passes through', async ($, on) => {
  const w = world(on, () => ok())
  const r = await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 1 }], ['rateLimits', 'cost']))
  await flush(w.clock)
  expect(r.changed).toEqual(['rateLimits', 'cost'])
})

test('session.measure: a failing write is logged to debug and does not throw', async ($, on) => {
  const w = world(on, () => ok())
  w.failWrite.error = 'disk full'
  const r = await $.session.measure(measure([{ kind: 'five_hour', percentUsed: 1 }], ['rateLimits']))
  await flush(w.clock)
  expect(r.changed).toEqual(['rateLimits'])
  expect(w.logs.some((l) => l.includes('usage write failed') && l.includes('disk full'))).toBe(true)
  expect(w.renamed).toEqual([])
})
