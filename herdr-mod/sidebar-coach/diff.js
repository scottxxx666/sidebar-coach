const TOKEN = /\s+|[\p{L}\p{N}_]+(?:['’][\p{L}\p{N}_]+)*|[^\s]/gu;

/**
 * Word-level LCS diff. Returns the tokens of `rewritten` (words, punctuation and
 * whitespace) with `changed: true` for the ones not in the shared subsequence with
 * `original`. Words are compared case-insensitively, so a capitalization-only fix
 * is not flagged. Joining the token texts gives `rewritten` back exactly.
 */
export function diffWords(original, rewritten) {
  const isSpace = (s) => /^\s/.test(s);
  const a = (original ?? "").match(TOKEN)?.filter((t) => !isSpace(t)).map((t) => t.toLowerCase()) ?? [];
  const tokens = (rewritten ?? "").match(TOKEN) ?? [];
  const b = tokens.filter((t) => !isSpace(t)).map((t) => t.toLowerCase());

  // lcs[i][j]: LCS length of a[i..] and b[j..]
  const lcs = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const kept = new Array(b.length).fill(false);
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      kept[j] = true;
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) i++;
    else j++;
  }

  let w = 0;
  return tokens.map((text) => (isSpace(text) ? { text, changed: false } : { text, changed: !kept[w++] }));
}

/**
 * `diffWords` grouped into words for layout: each chunk is the run of tokens
 * between whitespace (a word plus any punctuation attached to it). Whitespace
 * tokens are dropped and no chunk is empty.
 */
export function diffChunks(original, rewritten) {
  const chunks = [[]];
  for (const tok of diffWords(original, rewritten)) {
    if (/^\s/.test(tok.text)) chunks.push([]);
    else chunks[chunks.length - 1].push(tok);
  }
  return chunks.filter((c) => c.length > 0);
}
