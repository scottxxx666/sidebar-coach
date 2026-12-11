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

function levelOf(percent) {
  if (percent >= 95) return "high";
  if (percent >= 80) return "warn";
  return "ok";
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
    if (stale) return { label, percent: 0, reset: "已重置", stale: true, level: "ok" };
    const percent = Math.round(r.percentUsed);
    const reset = valid ? `${formatReset(new Date(resets), now)} 重置` : null;
    return { label, percent, reset, stale: false, level: levelOf(percent) };
  });
}
