export type UsageLimit = { kind: string; percentUsed: number; resetsAt?: string }

/** The file the panel reads: only the three fields it needs, stamped with the reading time. */
export function buildUsageJson(rateLimits: readonly UsageLimit[], ts: string): string {
  return JSON.stringify({
    ts,
    rateLimits: rateLimits.map((r) => ({
      kind: r.kind,
      percentUsed: r.percentUsed,
      ...(r.resetsAt === undefined ? {} : { resetsAt: r.resetsAt }),
    })),
  })
}
