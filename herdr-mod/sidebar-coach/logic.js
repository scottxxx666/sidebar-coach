/**
 * Project root of a pane cwd (design.md D4): the first folder under `codeRoot`,
 * otherwise the cwd itself. Null when there is no cwd.
 */
export function projectRoot(cwd, codeRoot) {
  if (!cwd) return null;
  const strip = (p) => (p.length > 1 ? p.replace(/\/+$/, "") || "/" : p);
  const path = strip(cwd);
  const base = strip(codeRoot);
  const prefix = base + "/";
  if (path.startsWith(prefix)) {
    const name = path.slice(prefix.length).split("/")[0];
    if (name) return prefix + name;
  }
  return path;
}

/**
 * True when a watchFolder wake-up was only the `-shm` file, which our own
 * read-only queries touch (design.md §4.2 #5). An empty list (a cancelled
 * watch) is not "only shm"; the caller ignores it separately.
 */
export function onlyShmChanged(paths) {
  return paths.length > 0 && paths.every((p) => p.endsWith("-shm"));
}

export function relativeTime(ts, now) {
  const then = Date.parse(ts);
  if (Number.isNaN(then)) return "";
  const sec = Math.floor((now - then) / 1000);
  if (sec < 60) return "剛剛";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分鐘前`;
  const hour = Math.floor(min / 60);
  if (hour < 24) return `${hour} 小時前`;
  return `${Math.floor(hour / 24)} 天前`;
}
