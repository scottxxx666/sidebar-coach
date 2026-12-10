export type CoachCandidate = {
  command?: unknown
  isMeta?: boolean
  origin: { kind: string }
}

const MAX_CHARS = 2000
const MIN_WORDS = 4

/** Drops `[Image #N]` placeholders and whole `<pasted_content>` blocks (content included). */
export function cleanText(text: string): string {
  return text
    .replace(/<pasted_content id="([^"]*)">[\s\S]*?<\/pasted_content id="\1">/g, '')
    .replace(/\[Image #\d+\]/g, '')
    .trim()
}

export function shouldCoach(e: CoachCandidate, text: string): boolean {
  if (e.command) return false
  if (e.isMeta) return false
  if (e.origin.kind !== 'composer') return false
  if (text.length > MAX_CHARS) return false
  const words = text.match(/[A-Za-z]+(?:'[A-Za-z]+)?/g)?.length ?? 0
  if (words < MIN_WORDS) return false
  const nonLatin = text.match(/[^\P{L}A-Za-z]/gu)?.length ?? 0
  if (nonLatin >= words) return false
  return true
}
