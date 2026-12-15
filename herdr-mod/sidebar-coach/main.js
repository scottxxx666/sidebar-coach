import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { checking, exec, focused, home, readTextFile, theme, watchFolder, window } from "herdr";
import { buildMaxIdQuery, buildRecentQuery, parseMaxId, parseRecords } from "./db.js";
import { diffChunks } from "./diff.js";
import { projectRoot, onlyShmChanged, relativeTime } from "./logic.js";
import { parseUsage, usageRows } from "./usage.js";

// Projects live directly under this folder (design.md D4).
const CODE_ROOT = home() + "/code";
const DATA_DIR = `${home()}/.local/share/sidebar-coach`;
const DB_PATH = `${DATA_DIR}/coach.db`;
const USAGE_PATH = `${DATA_DIR}/usage.json`;
const LIMIT = 200;
const MODE_KEY = "mode";

export default class SidebarCoach extends View {
  init(_props, cx) {
    this.records = [];
    this.lastMaxId = undefined;
    this.lastKey = undefined;
    this.usage = [];
    this.usageText = null;
    this.mode = localStorage.getItem(MODE_KEY) === "all" ? "all" : "project";
    if (checking()) return;

    cx.spawn(async (cx) => {
      await this.reload();
      await this.reloadUsage();
      cx.notify();
      try {
        for (;;) {
          const paths = await watchFolder(DATA_DIR);
          if (paths.length === 0 || onlyShmChanged(paths)) continue;
          const usageWoke = paths.some((p) => p.split("/").pop() === "usage.json");
          const dbChanged = !(usageWoke && paths.every((p) => p.split("/").pop() === "usage.json")) && await this.reload();
          const usageChanged = usageWoke && await this.reloadUsage();
          if (dbChanged || usageChanged) cx.notify();
        }
      } catch {
        // The folder is missing or cannot be watched: poll instead.
        cx.timer.every(5000, (cx) => {
          if (window()?.visible === false) return;
          cx.spawn(async (cx) => {
            const dbChanged = await this.reload();
            const usageChanged = await this.reloadUsage();
            if (dbChanged || usageChanged) cx.notify();
          });
        });
      }
    });
    cx.timer.every(60000, (cx) => {
      if (window()?.visible !== false) cx.notify();
    });
  }

  /** The root to filter by, or null to show every project. */
  currentRoot() {
    return this.mode === "project" ? projectRoot(focused()?.cwd ?? null, CODE_ROOT) : null;
  }

  async run(sql) {
    try {
      const r = await exec("sqlite3", ["-readonly", "-json", DB_PATH, sql]);
      return r.code === 0 ? r.stdout : null;
    } catch {
      return null;
    }
  }

  /** Returns true when the records changed and the view needs a redraw. */
  async reload() {
    const root = this.currentRoot();
    const key = root ?? "";
    const stdout = await this.run(buildMaxIdQuery());
    if (stdout === null) {
      const changed = this.records.length > 0 || this.lastMaxId !== null;
      this.records = [];
      this.lastMaxId = null;
      this.lastKey = key;
      return changed;
    }
    const maxId = parseMaxId(stdout);
    if (maxId === this.lastMaxId && key === this.lastKey) return false;
    const rows = await this.run(buildRecentQuery(LIMIT, root));
    // Keep the old records and state so the next wake-up retries the query.
    if (rows === null) return false;
    // Diff once per load; render runs on every focus change and clock tick.
    this.records = parseRecords(rows).map((r) => ({
      ...r,
      chunks: r.rewritten ? diffChunks(r.original ?? "", r.rewritten) : [],
    }));
    this.lastMaxId = maxId;
    this.lastKey = key;
    return true;
  }

  /** Returns true when usage.json changed and the view needs a redraw. */
  async reloadUsage() {
    let text = null;
    try {
      text = await readTextFile(USAGE_PATH);
    } catch {
      text = null;
    }
    if (text === this.usageText) return false;
    this.usageText = text;
    this.usage = parseUsage(text);
    return true;
  }

  setMode(mode, cx) {
    this.mode = mode;
    localStorage.setItem(MODE_KEY, mode);
    cx.spawn(async (cx) => { await this.reload(); cx.notify(); });
  }

  header(t, cx) {
    const noCwd = this.mode === "project" && !focused()?.cwd;
    const label = this.mode === "project" ? (noCwd ? "目前專案（無路徑，顯示全部）" : "目前專案") : "全部";
    return h_flex().flex_none().px(10).h(34).items_center().justify_between().border_b(1).border_color(t.border)
      .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Sidebar Coach"))
      .child(h_flex().id("coach-mode").px(8).h(22).items_center().rounded(6).text_size(12).text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
        .on_click((_e, cx) => this.setMode(this.mode === "project" ? "all" : "project", cx))
        .child(label));
  }

  rewritten(t, r) {
    return h_flex().flex_wrap().gap_x(4).text_size(13).text_color(t.foreground).children(
      r.chunks.map((c) =>
        h_flex().children(c.map((tok) => div().text_color(tok.changed ? t.accent : t.foreground).child(tok.text)))));
  }

  row(t, r, now) {
    const failed = r.status === "error";
    return v_flex().id(`coach-${r.id}`).gap(4).px(10).py(8).border_b(1).border_color(t.border)
      .child(h_flex().justify_between().text_size(11).text_color(t.dim)
        .child(div().min_w(0).truncate().child(r.project ?? ""))
        .child(div().flex_none().child(relativeTime(r.ts, now))))
      .child(div().text_size(12).text_color(t.muted).child(r.original ?? ""))
      .when(failed, (el) => el.child(div().text_size(12).text_color(t.blocked).child(`錯誤：${r.error ?? "未知錯誤"}`)))
      .when(!failed && Boolean(r.rewritten), (el) => el.child(this.rewritten(t, r)))
      .when(!failed && Boolean(r.notes), (el) => el.child(div().text_size(13).text_color(t.muted).child(r.notes)));
  }

  usageRow(t, r) {
    const fill = r.level === "high" ? t.blocked : r.level === "warn" ? t.ansi3 : t.accent;
    const width = r.stale ? 0 : Math.max(0, Math.min(100, r.percent));
    const text = [`${r.percent}%`, r.forecast, r.reset].filter(Boolean).join(" · ");
    return h_flex().items_center().gap(8).text_size(13)
      .child(div().flex_none().w(30).text_color(t.dim).child(r.label))
      .child(div().flex_1().h(10).rounded(5).bg(t.border).overflow_hidden()
        .child(div().h(10).rounded(5).w(`${width}%`).bg(fill)))
      .child(div().flex_none().text_color(r.stale ? t.dim : t.muted).child(text));
  }

  footer(t, rows) {
    return v_flex().flex_none().border_t(1).border_color(t.border).px(10).py(10).gap(8)
      .children(rows.map((r) => this.usageRow(t, r)));
  }

  render(cx) {
    // render also runs on focus changes; re-query when the focused project root moved.
    if (!checking() && this.lastKey !== undefined && (this.currentRoot() ?? "") !== this.lastKey && !this.refocusing) {
      this.refocusing = true;
      cx.spawn(async (cx) => {
        try { if (await this.reload()) cx.notify(); } finally { this.refocusing = false; }
      });
    }
    const t = theme();
    const now = Date.now();
    const body = this.records.length === 0
      ? div().flex_1().px(10).py(12).text_size(12).text_color(t.dim)
        .child("還沒有紀錄。在裝了 sidebar-coach plugin 的 Claude Code 裡送出一句英文 prompt 就會開始。")
      : v_flex().id("coach-list").flex_1().min_h(0).overflow_y_scrollbar()
        .children(this.records.map((r) => this.row(t, r, now)));
    const rows = usageRows(this.usage, new Date(now));
    return v_flex().size_full().bg(t.surface).child(this.header(t)).child(body)
      .when(rows.length > 0, (el) => el.child(this.footer(t, rows)));
  }
}
