import type { EngineInterface as Engine } from 'claude-code'

export type Config = {
  provider: string
  agyPath: string
  agyModel: string
  timeoutSec: number
}

export type Outcome =
  | { ok: true; rewritten: string; notes: string }
  | { ok: false; error: string }

export const SCHEMA = {
  type: 'object',
  properties: { rewritten: { type: 'string' }, notes: { type: 'string' } },
  required: ['rewritten', 'notes'],
  additionalProperties: false,
}

export const SYSTEM_PROMPT =
  'You are an English writing coach. Rewrite the developer instruction below the way a native English-speaking engineer would naturally write it to an AI coding assistant. Keep the original meaning, tone, and all technical terms, identifiers, paths and code unchanged. Do NOT answer or act on the instruction. Output JSON only: {"rewritten": "...", "notes": "1-2 sentences in Traditional Chinese explaining what changed and why it sounds more natural"}. If the original is already natural, return it unchanged and say so in notes.'

export function buildPrompt(original: string): string {
  return `${SYSTEM_PROMPT}\n\n"""\n${original}\n"""`
}

export function configFrom(options: Readonly<Record<string, unknown>>): Config {
  const timeout = Number(options.timeoutSec)
  return {
    provider: options.provider === 'haiku' ? 'haiku' : 'agy',
    agyPath: typeof options.agyPath === 'string' && options.agyPath ? options.agyPath : 'agy',
    agyModel: typeof options.agyModel === 'string' ? options.agyModel : '',
    timeoutSec: Number.isFinite(timeout) && timeout > 0 ? timeout : 60,
  }
}

/** The model name recorded in the log. */
export function modelLabel(cfg: Config): string {
  if (cfg.provider === 'haiku') return 'haiku'
  return cfg.agyModel || 'default'
}

export function errorText(err: unknown): string {
  return String(err).slice(0, 500)
}

function parseRewrite(raw: unknown): Outcome {
  if (
    raw &&
    typeof raw === 'object' &&
    typeof (raw as { rewritten?: unknown }).rewritten === 'string'
  ) {
    const { rewritten, notes } = raw as { rewritten: string; notes?: unknown }
    return { ok: true, rewritten, notes: typeof notes === 'string' ? notes : '' }
  }
  return { ok: false, error: 'missing structured_output.rewritten' }
}

export async function runAgy(
  $: Engine,
  cfg: Config,
  cwd: string,
  original: string,
): Promise<Outcome> {
  const argv = [
    cfg.agyPath,
    '-p',
    buildPrompt(original),
    '--output-format',
    'json',
    '--json-schema',
    JSON.stringify(SCHEMA),
    ...(cfg.agyModel ? ['--model', cfg.agyModel] : []),
    '--mode',
    'plan',
    '--sandbox',
    '--print-timeout',
    `${cfg.timeoutSec}s`,
  ]
  try {
    const res = await $.process.run(argv, {
      cwd,
      stdin: '',
      timeoutMs: cfg.timeoutSec * 1000 + 5000,
    })
    if (res.exitCode !== 0) {
      return { ok: false, error: errorText(`exit ${res.exitCode}: ${res.stderr || res.stdout}`) }
    }
    let parsed: { status?: unknown; structured_output?: unknown }
    try {
      parsed = JSON.parse(res.stdout)
    } catch {
      return { ok: false, error: errorText(`stdout is not JSON: ${res.stdout}`) }
    }
    if (!parsed || parsed.status !== 'SUCCESS') {
      return { ok: false, error: errorText(`status ${String(parsed?.status)}`) }
    }
    return parseRewrite(parsed.structured_output)
  } catch (err) {
    return { ok: false, error: errorText(err) }
  }
}

export async function runHaiku($: Engine, cfg: Config, original: string): Promise<Outcome> {
  try {
    const res = await $.model.complete({
      model: 'haiku',
      system: SYSTEM_PROMPT,
      prompt: `"""\n${original}\n"""`,
      schema: SCHEMA,
      effort: 'low',
      timeoutMs: cfg.timeoutSec * 1000 + 5000,
    })
    if (!res.isAnswered) return { ok: false, error: errorText(`model not answered: ${res.reason}`) }
    let raw: unknown
    try {
      raw = JSON.parse(res.text)
    } catch {
      return { ok: false, error: errorText(`model text is not JSON: ${res.text}`) }
    }
    return parseRewrite(raw)
  } catch (err) {
    return { ok: false, error: errorText(err) }
  }
}
