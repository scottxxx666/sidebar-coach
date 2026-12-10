import { test } from "node:test";
import assert from "node:assert/strict";
import { onlyShmChanged, projectRoot, relativeTime } from "./logic.js";

const CODE = "/Users/me/code";

test("projectRoot: project folder, subfolder, deep subfolder", () => {
  assert.equal(projectRoot(`${CODE}/x`, CODE), `${CODE}/x`);
  assert.equal(projectRoot(`${CODE}/x/sub`, CODE), `${CODE}/x`);
  assert.equal(projectRoot(`${CODE}/x/sub/deeper/`, CODE), `${CODE}/x`);
});

test("projectRoot: ~/code itself and outside it use the cwd", () => {
  assert.equal(projectRoot(CODE, CODE), CODE);
  assert.equal(projectRoot(`${CODE}/`, CODE), CODE);
  assert.equal(projectRoot("/Users/me/other/y", CODE), "/Users/me/other/y");
});

test("projectRoot: a sibling sharing the code prefix is outside", () => {
  assert.equal(projectRoot(`${CODE}-old/x`, CODE), `${CODE}-old/x`);
});

test("projectRoot: /a/foo vs /a/foobar are different roots", () => {
  assert.equal(projectRoot("/a/foo", CODE), "/a/foo");
  assert.equal(projectRoot("/a/foobar", CODE), "/a/foobar");
  assert.equal(projectRoot("/a/foobar", "/a/foo"), "/a/foobar");
  assert.equal(projectRoot("/a/foo/b/c", "/a"), "/a/foo");
});

test("projectRoot: null or empty cwd", () => {
  assert.equal(projectRoot(null, CODE), null);
  assert.equal(projectRoot("", CODE), null);
});

test("onlyShmChanged", () => {
  const d = "/h/.local/share/sidebar-coach";
  assert.equal(onlyShmChanged([`${d}/coach.db-shm`]), true);
  assert.equal(onlyShmChanged([`${d}/coach.db-shm`, `${d}/coach.db-wal`]), false);
  assert.equal(onlyShmChanged([`${d}/coach.db-wal`]), false);
  assert.equal(onlyShmChanged([`${d}/coach.db`]), false);
  assert.equal(onlyShmChanged([d]), false);
  assert.equal(onlyShmChanged([]), false);
});

test("relativeTime boundaries", () => {
  const now = Date.parse("2026-12-11T12:00:00.000Z");
  const ago = (ms) => relativeTime(new Date(now - ms).toISOString(), now);
  const S = 1000;
  const M = 60 * S;
  const H = 60 * M;
  const D = 24 * H;
  assert.equal(ago(0), "剛剛");
  assert.equal(ago(59 * S), "剛剛");
  assert.equal(ago(60 * S), "1 分鐘前");
  assert.equal(ago(3 * M), "3 分鐘前");
  assert.equal(ago(59 * M + 59 * S), "59 分鐘前");
  assert.equal(ago(H), "1 小時前");
  assert.equal(ago(23 * H + 59 * M), "23 小時前");
  assert.equal(ago(D), "1 天前");
  assert.equal(ago(10 * D), "10 天前");
  assert.equal(ago(-5 * M), "剛剛");
  assert.equal(relativeTime("nonsense", now), "");
  assert.equal(relativeTime(undefined, now), "");
});
