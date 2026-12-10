import { test } from "node:test";
import assert from "node:assert/strict";
import { diffChunks, diffWords } from "./diff.js";

const joined = (tokens) => tokens.map((t) => t.text).join("");
const changed = (tokens) => tokens.filter((t) => t.changed).map((t) => t.text);

test("identical strings: nothing changed", () => {
  const out = diffWords("fix the bug", "fix the bug");
  assert.deepEqual(changed(out), []);
  assert.equal(joined(out), "fix the bug");
});

test("insertion", () => {
  const out = diffWords("fix bug", "fix the bug");
  assert.deepEqual(changed(out), ["the"]);
  assert.equal(joined(out), "fix the bug");
});

test("replacement", () => {
  const out = diffWords("it not work", "it doesn't work");
  assert.deepEqual(changed(out), ["doesn't"]);
});

test("case-only change is not flagged", () => {
  const out = diffWords("it not work", "It doesn't work");
  assert.deepEqual(changed(out), ["doesn't"]);
  assert.equal(joined(out), "It doesn't work");
  assert.deepEqual(changed(diffWords("API", "api")), []);
});

test("deletion only: nothing in the rewrite is flagged", () => {
  const out = diffWords("please fix the the bug", "please fix the bug");
  assert.deepEqual(changed(out), []);
  assert.equal(joined(out), "please fix the bug");
});

test("punctuation change", () => {
  const out = diffWords("fix it", "Fix it.");
  assert.deepEqual(changed(out), ["."]);
  assert.equal(joined(out), "Fix it.");
});

test("whitespace and newlines are preserved and never flagged", () => {
  const text = "a  b\n\tc";
  const out = diffWords("x", text);
  assert.equal(joined(out), text);
  assert.deepEqual(changed(out), ["a", "b", "c"]);
});

test("Chinese and emoji survive", () => {
  const text = "修正 bug 🚀";
  assert.equal(joined(diffWords("bug", text)), text);
});

test("empty input", () => {
  assert.deepEqual(diffWords("", ""), []);
  assert.deepEqual(diffWords("abc", ""), []);
  const out = diffWords("", "new text");
  assert.deepEqual(changed(out), ["new", "text"]);
  assert.equal(joined(out), "new text");
  assert.deepEqual(diffWords(undefined, undefined), []);
});

const words = (chunks) => chunks.map((c) => c.map((t) => t.text).join(""));

test("diffChunks: groups tokens into words, punctuation stays attached", () => {
  const out = diffChunks("fix bug", "Fix the bug, please.");
  assert.deepEqual(words(out), ["Fix", "the", "bug,", "please."]);
  assert.deepEqual(out[2].map((t) => t.changed), [false, true]);
});

test("diffChunks: leading, trailing and repeated whitespace make no empty chunks", () => {
  const out = diffChunks("a b", "  a \n\t b  ");
  assert.deepEqual(words(out), ["a", "b"]);
  assert.ok(out.every((c) => c.length > 0));
});

test("diffChunks: empty or whitespace-only rewrite gives no chunks", () => {
  assert.deepEqual(diffChunks("a", ""), []);
  assert.deepEqual(diffChunks("a", "   "), []);
});
