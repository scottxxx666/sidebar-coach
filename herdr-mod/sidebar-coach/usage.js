/** Parses usage.json (written by the claude-mod plugin) into a list of limits. Never throws. */
export function parseUsage(text) {
  if (typeof text !== "string") return [];
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const list = data?.rateLimits;
  if (!Array.isArray(list)) return [];
  return list
    .filter((r) => r && typeof r.kind === "string" && typeof r.percentUsed === "number" && Number.isFinite(r.percentUsed))
    .map((r) => ({ kind: r.kind, percentUsed: r.percentUsed, resetsAt: typeof r.resetsAt === "string" ? r.resetsAt : undefined }));
}

const LABELS = { five_hour: "5h", seven_day: "週" };
const WEEKDAYS = "日一二三四五六";

const pad = (n) => String(n).padStart(2, "0");

/** Local clock time of `date`: `HH:MM` on the same calendar day as `now`, else `週X HH:MM`. */
export function formatReset(date, now) {
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  return sameDay ? hm : `週${WEEKDAYS[date.getDay()]} ${hm}`;
}

/** Colour by what is left: yellow at 60% remaining, red at 20% remaining. */
function levelOf(percent) {
  if (percent >= 80) return "high";
  if (percent >= 40) return "warn";
  return "ok";
}

const WEEK_MS = 7 * 24 * 3600 * 1000;

/**
 * Straight-line projection for the weekly window (design.md D14): "剛重置" below 1% used,
 * `約<time> 用完` when the current rate runs out before the reset, else "照目前速度不會用完".
 * null when it cannot be worked out (no reset time, already at 100%, window not started).
 */
export function forecast(percentUsed, resets, now) {
  if (percentUsed < 1) return "剛重置";
  if (percentUsed >= 100) return null;
  const elapsed = now.getTime() - (resets - WEEK_MS);
  if (elapsed <= 0) return null;
  const runOut = now.getTime() + ((100 - percentUsed) * elapsed) / percentUsed;
  return runOut < resets ? `約${formatReset(new Date(runOut), now)} 用完` : "照目前速度不會用完";
}

/** Rows for the footer: five_hour, seven_day, then every other kind as received. */
export function usageRows(list, now) {
  const rank = (k) => (k === "five_hour" ? 0 : k === "seven_day" ? 1 : 2);
  const sorted = list.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r.kind) - rank(b.r.kind) || a.i - b.i);
  return sorted.map(({ r }) => {
    const label = LABELS[r.kind] ?? r.kind;
    const resets = r.resetsAt === undefined ? NaN : Date.parse(r.resetsAt);
    const valid = !Number.isNaN(resets);
    const stale = valid && resets <= now.getTime();
    if (stale) return { label, percent: 0, reset: "已重置", forecast: null, stale: true, level: "ok" };
    const percent = Math.round(r.percentUsed);
    const reset = valid ? `${formatReset(new Date(resets), now)} 重置` : null;
    const fc = valid && r.kind === "seven_day" ? forecast(r.percentUsed, resets, now) : null;
    return { label, percent, reset, forecast: fc, stale: false, level: levelOf(percent) };
  });
}
