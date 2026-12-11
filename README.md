# sidebar-coach

在 Claude Code 送出英文 prompt 時，背景把原文交給 Antigravity CLI（`agy`）改寫成母語人士的說法，並把「原文 → 改寫 → 中文說明」存進本機 SQLite（`~/.local/share/sidebar-coach/coach.db`），讓你邊用邊學。prompt 本身原封不動、立刻送出，Claude Code 畫面上不會多出任何東西。設計細節見 [docs/design.md](docs/design.md)。

目前完成 Phase 1（Claude Code mod）和 Phase 2（herdr 右側面板）。需要 `/usr/bin/sqlite3` 和 `agy`（或改用 `haiku`）。

## 開發

```
claude --plugin-dir ./claude-mod
```

第一次載入時 Claude Code 會把型別檔寫到 `claude-mod/.claude-plugin/types/`（已被 git 忽略），`typecheck` 需要它。

```
npm test            # node --test：sql.ts、scripts/review.ts、herdr-mod 的純函式（搭配真的 sqlite3）
npm run test:mod    # claude plugin test claude-mod
npm run typecheck   # tsc -p claude-mod
claude plugin validate claude-mod
```

## 安裝

從本機 repo 安裝（之後每個 Claude Code session 都會載入，不用再加 `--plugin-dir`）：

```
claude plugin marketplace add ~/code/sidebar-coach
claude plugin install sidebar-coach@sidebar-coach
```

`claude plugin list` 顯示它直接從 `~/code/sidebar-coach/claude-mod` 讀取。已經開著的 session 要重開才會載入。裝好之後不要再加 `--plugin-dir`，以免載入兩次。設定用 `/plugin configure sidebar-coach@sidebar-coach`，沒設定時用預設值。

從 GitHub 安裝：

```
/plugin install sidebar-coach --marketplace <owner>/sidebar-coach
```

### herdr 面板

herdr 不會跟著 symlink 重新載入（design.md D5），所以改完 `herdr-mod/` 要重新複製：

```
./scripts/install-herdr-mod.sh
herdr-app check ~/.config/herdr-app/mods/sidebar-coach
```

herdr 內建的 `main` layout 是唯讀的，不會自動放進新的面板。第一次安裝時先複製一份自己的 layout：

```
herdr-app do layout.clone '{"name":"main","as":"my-main"}'
```

要讓面板像 Files、Changes 一樣變成右上角的分頁（design.md D12）：

1. 複製右上角的分頁列：`herdr-app do mod.clone '{"name":"sheet-tabs","as":"my-sheet-tabs"}'`
2. 在 `~/.config/herdr-app/mods/my-sheet-tabs/` 套用 `herdr-mod/sheet-tabs-coach.patch`（`patch -p1` 不適用，檔名不同，用 `patch main.js < …/sheet-tabs-coach.patch`）
3. 編輯 `~/.config/herdr-app/layouts/my-main.json`：
   - `tabs` block 的 `"mod"` 改成 `my-sheet-tabs`
   - 刪掉 herdr 自動放在最右邊的 `"mod": "sidebar-coach"` block
   - 在 `panel-body` 的 `children` 加上 `{"id": "coach", "type": "block", "content": {"mod": "sidebar-coach"}}`
4. `herdr-app check ~/.config/herdr-app/mods/my-sheet-tabs`

`my-main` 和 `my-sheet-tabs` 不會跟著 herdr 更新。herdr 改版後如果分頁列不對，重新複製再套一次 patch。

## 設定（userConfig）

| 欄位 | 預設 | 說明 |
|---|---|---|
| `provider` | `agy` | `agy` 或 `haiku`（haiku 會算進這個 session 的花費） |
| `agyPath` | `agy` | agy 的名稱（從 PATH 找）或絕對路徑 |
| `agyModel` | `gemini-4-hydrogen-low` | 傳給 `agy --model`；留空就不傳，改用 agy 自己的設定 |
| `timeoutSec` | `60` | agy 的逾時秒數 |

## 使用

- 直接用 Claude Code。每筆改寫都會寫進 `coach.db`。
- `/english`：列出最近 10 筆（只顯示給你，Claude 讀不到）。
- 回顧常犯的錯誤：`node scripts/review.ts [--days 7] [--model gemini-4-neon-high]`。會分析最近 `2 × --days` 天還沒分析過的句子（每 50 句約 4–5 分鐘，用 Gemini 配額），報告印出來，也存到 `~/.local/share/sidebar-coach/reports/<日期>.md`。

## Claude 用量

面板最下方會顯示 Claude 的 5 小時、每週用量（以及其他限額，例如 `spend_limit`）。數字來自 `~/.local/share/sidebar-coach/usage.json`，plugin 在每個 turn 結束後更新。

- 只有訂閱方案才有用量資料；沒有資料時，這一區整個不顯示。
- 數字只在有 Claude Code session 執行時才會更新。
- 過了重置時間的視窗顯示 0%／已重置，直到下次更新。
- 週那一列會用目前的使用速度推算何時用完（「約週三 14:00 用完」或「照目前速度不會用完」）；用不到 1% 時顯示「剛重置」。
- 這個功能改了 `herdr-mod/`，要用 `./scripts/install-herdr-mod.sh` 重新複製。

## 注意

每次呼叫 agy 都會在 agy 留下一個 conversation，累積多了可以手動清理：

```
agy conversations clean
```
