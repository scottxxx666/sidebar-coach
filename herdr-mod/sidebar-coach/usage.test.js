import { test } from "node:test";
import assert from "node:assert/strict";
import { forecast, formatReset, parseUsage, usageRows } from "./usage.js";

const NOW = new Date(2026, 11, 11, 14, 0); // Friday, local time
const iso = (...a) => new Date(...a).toISOString();
const lim = (kind, percentUsed, resetsAt) => ({ kind, percentUsed, resetsAt });

test("usageRows: five_hour, seven_day first, then others in received order", () => {
  const rows = usageRows([lim("spend_limit", 5), lim("zzz", 1), lim("seven_day", 2), lim("five_hour", 3)], NOW);
  assert.deepEqual(rows.map((r) => r.label), ["5h", "週", "spend_limit", "zzz"]);
});

test("usageRows: empty list", () => {
  assert.deepEqual(usageRows([], NOW), []);
});

test("usageRows: stale window shows 0 and 已重置", () => {
  const [r] = usageRows([lim("five_hour", 90, iso(2026, 11, 11, 13, 0))], NOW);
  assert.deepEqual(r, { label: "5h", percent: 0, reset: "已重置", forecast: null, stale: true, level: "ok" });
});

test("usageRows: resetsAt exactly now counts as stale; one ms later does not", () => {
  const [a] = usageRows([lim("five_hour", 50, NOW.toISOString())], NOW);
  assert.equal(a.stale, true);
  const [b] = usageRows([lim("five_hour", 50, new Date(NOW.getTime() + 1).toISOString())], NOW);
  assert.equal(b.stale, false);
});

test("usageRows: same-day reset shows HH:MM only", () => {
  const [r] = usageRows([lim("five_hour", 40.4, iso(2026, 11, 11, 18, 5))], NOW);
  assert.equal(r.reset, "18:05 重置");
  assert.equal(r.percent, 40);
});

test("usageRows: other-day reset shows the weekday (2026-12-13 is Sunday, 12-14 Monday)", () => {
  assert.equal(usageRows([lim("seven_day", 1, iso(2026, 11, 13, 9, 0))], NOW)[0].reset, "週日 09:00 重置");
  assert.equal(usageRows([lim("seven_day", 1, iso(2026, 11, 14, 23, 59))], NOW)[0].reset, "週一 23:59 重置");
  // just past local midnight is already another day
  assert.equal(usageRows([lim("five_hour", 1, iso(2026, 11, 12, 0, 5))], NOW)[0].reset, "週六 00:05 重置");
});

test("formatReset: weekdays map 日一二三四五六", () => {
  const names = [];
  for (let d = 13; d < 20; d++) names.push(formatReset(new Date(2026, 11, d, 8, 0), NOW).slice(0, 2));
  assert.deepEqual(names, ["週日", "週一", "週二", "週三", "週四", "週五", "週六"]);
});

test("usageRows: missing or invalid resetsAt gives a null reset and is not stale", () => {
  const rows = usageRows([lim("five_hour", 10), lim("seven_day", 10, "not a date")], NOW);
  assert.deepEqual(rows.map((r) => [r.reset, r.stale]), [[null, false], [null, false]]);
});

test("usageRows: level boundaries", () => {
  const level = (p) => usageRows([lim("five_hour", p)], NOW)[0].level;
  assert.equal(level(79), "ok");
  assert.equal(level(80), "warn");
  assert.equal(level(94), "warn");
  assert.equal(level(95), "high");
});

test("usageRows: percent over 100 keeps the number; rounding feeds the level", () => {
  const [r] = usageRows([lim("spend_limit", 123.4)], NOW);
  assert.equal(r.percent, 123);
  assert.equal(r.level, "high");
  assert.equal(usageRows([lim("five_hour", 94.6)], NOW)[0].level, "high");
});

test("parseUsage: null, bad JSON, non-array and missing rateLimits give []", () => {
  assert.deepEqual(parseUsage(null), []);
  assert.deepEqual(parseUsage("{nope"), []);
  assert.deepEqual(parseUsage("null"), []);
  assert.deepEqual(parseUsage('{"rateLimits":{}}'), []);
  assert.deepEqual(parseUsage('{"ts":"x"}'), []);
  assert.deepEqual(parseUsage('{"rateLimits":[]}'), []);
});

test("parseUsage: drops entries without a string kind or numeric percentUsed", () => {
  const text = JSON.stringify({
    rateLimits: [
      { kind: "five_hour", percentUsed: 12, resetsAt: "2026-12-11T10:00:00Z" },
      { kind: 5, percentUsed: 1 },
      { kind: "seven_day", percentUsed: "9" },
      { kind: "x" },
      null,
      { kind: "spend_limit", percentUsed: 130 },
    ],
  });
  assert.deepEqual(parseUsage(text), [
    { kind: "five_hour", percentUsed: 12, resetsAt: "2026-12-11T10:00:00Z" },
    { kind: "spend_limit", percentUsed: 130, resetsAt: undefined },
  ]);
});

// Weekly window ending Mon 2026-12-14 14:00 started Mon 12-07 14:00; NOW is 4 days in.
const WEEK_END = new Date(2026, 11, 14, 14, 0).getTime();

test("forecast: under 1% used shows 剛重置", () => {
  assert.equal(forecast(0, WEEK_END, NOW), "剛重置");
  assert.equal(forecast(0.9, WEEK_END, NOW), "剛重置");
});

test("forecast: run-out before reset gives the projected time", () => {
  // 80% in 4 days -> 20% more takes 1 day -> Sat 14:00
  assert.equal(forecast(80, WEEK_END, NOW), "約週六 14:00 用完");
  // same-day run-out shows HH:MM only: 96% in 4 days -> 4% more takes 4h
  assert.equal(forecast(96, WEEK_END, NOW), "約18:00 用完");
});

test("forecast: run-out at or after reset says it will not run out", () => {
  assert.equal(forecast(6, WEEK_END, NOW), "照目前速度不會用完");
  // 4/7 of the week used in 4 days runs out exactly at the reset
  assert.equal(forecast(400 / 7, WEEK_END, NOW), "照目前速度不會用完");
});

test("forecast: at or past 100%, or a reset more than a week away, gives null", () => {
  assert.equal(forecast(100, WEEK_END, NOW), null);
  assert.equal(forecast(130, WEEK_END, NOW), null);
  assert.equal(forecast(10, NOW.getTime() + 8 * 24 * 3600 * 1000, NOW), null);
});

test("usageRows: forecast only on seven_day, and only with a valid resetsAt", () => {
  const rows = usageRows([
    lim("five_hour", 80, iso(2026, 11, 11, 18, 0)),
    lim("seven_day", 80, new Date(WEEK_END).toISOString()),
    lim("spend_limit", 50, new Date(WEEK_END).toISOString()),
  ], NOW);
  assert.deepEqual(rows.map((r) => r.forecast), [null, "約週六 14:00 用完", null]);
  assert.equal(usageRows([lim("seven_day", 80)], NOW)[0].forecast, null);
  assert.equal(usageRows([lim("seven_day", 80, "bad")], NOW)[0].forecast, null);
});

test("usageRows: forecast uses the unrounded percent", () => {
  // 0.6 rounds to 1 for display but is still under 1% used
  assert.equal(usageRows([lim("seven_day", 0.6, new Date(WEEK_END).toISOString())], NOW)[0].forecast, "剛重置");
});
