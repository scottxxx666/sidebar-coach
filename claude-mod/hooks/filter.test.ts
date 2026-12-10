import { describe, expect, test } from 'claude-code/testing'
import { cleanText, shouldCoach } from './filter.ts'

const composer = { kind: 'composer' }
const coach = (text: string, over: Record<string, unknown> = {}) =>
  shouldCoach({ origin: composer, ...over } as never, cleanText(text))

describe('shouldCoach', () => {
  test('slash command is skipped', () => {
    expect(coach('please fix this bug now', { command: { name: 'foo' } })).toBe(false)
  })
  test('meta prompt is skipped', () => {
    expect(coach('please fix this bug now', { isMeta: true })).toBe(false)
  })
  test('only composer origin is coached', () => {
    for (const kind of ['bridge', 'sdk', 'task-notification', 'scheduled-trigger', 'peer', 'plugin']) {
      expect(coach('please fix this bug now', { origin: { kind } })).toBe(false)
    }
    expect(coach('please fix this bug now')).toBe(true)
  })
  test('word count boundary: 3 words no, 4 words yes', () => {
    expect(coach('fix this bug')).toBe(false)
    expect(coach('fix this bug now')).toBe(true)
  })
  test('contractions count as one word', () => {
    expect(coach("don't fix it")).toBe(false)
    expect(coach("don't fix it now")).toBe(true)
  })
  test('mixed Chinese and English: English must outnumber CJK letters', () => {
    expect(coach('please fix this bug 好')).toBe(true)
    expect(coach('please fix this bug 好好好好')).toBe(false)
  })
  test('pure Chinese, Japanese, Korean are skipped', () => {
    expect(coach('請幫我修正這個問題然後再跑一次測試')).toBe(false)
    expect(coach('このバグを直してください お願いします')).toBe(false)
    expect(coach('이 버그를 고쳐 주세요 부탁드립니다')).toBe(false)
  })
  test('too long is skipped, 2000 chars is fine', () => {
    const unit = 'fix it '
    expect(coach(unit.repeat(Math.floor(2000 / unit.length)))).toBe(true)
    expect(coach('word '.repeat(401))).toBe(false)
  })
})

describe('cleanText', () => {
  test('image only leaves too few words', () => {
    expect(cleanText('[Image #1]')).toBe('')
    expect(coach('[Image #1] [Image #2] look')).toBe(false)
  })
  test('image plus English sentence keeps the sentence', () => {
    expect(cleanText('[Image #1] please fix this bug now')).toBe('please fix this bug now')
    expect(coach('[Image #1] please fix this bug now')).toBe(true)
  })
  test('several placeholders are all removed', () => {
    expect(cleanText('[Image #1] a [Image #2] b [Image #10]')).toBe('a  b')
  })
  test('look-alike text is kept', () => {
    expect(cleanText('see [Image] and [Image #x] here')).toBe('see [Image] and [Image #x] here')
  })
  test('pasted block removed, own sentence kept', () => {
    const t = 'please fix this bug now <pasted_content id="p1">lots of log text here</pasted_content id="p1">'
    expect(cleanText(t)).toBe('please fix this bug now')
  })
  test('two blocks with different ids', () => {
    const t = '<pasted_content id="a">one</pasted_content id="a"> hello <pasted_content id="b">two</pasted_content id="b">'
    expect(cleanText(t)).toBe('hello')
  })
  test('block content with newlines and < characters', () => {
    const t = 'keep me <pasted_content id="x">line1\n<div>a < b</div>\nline3</pasted_content id="x"> tail'
    expect(cleanText(t)).toBe('keep me  tail')
  })
  test('opening tag without closing tag does not eat following text', () => {
    const t = 'before <pasted_content id="x"> and the rest of my own words'
    expect(cleanText(t)).toBe(t)
  })
  test('a closing tag with a different id does not close the block', () => {
    const t = 'a <pasted_content id="x">body</pasted_content id="y"> b'
    expect(cleanText(t)).toBe(t)
  })
  test('pasted-only prompt is not coached', () => {
    expect(coach('<pasted_content id="x">some english log line with many words in it</pasted_content id="x">')).toBe(false)
  })
})
