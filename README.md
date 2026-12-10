# sidebar-coach

在 Claude Code 送出英文 prompt 時，背景把原文交給 Antigravity CLI（`agy`）改寫成母語人士的說法，並把「原文 → 改寫 → 中文說明」存進本機 SQLite（`~/.local/share/sidebar-coach/coach.db`），讓你邊用邊學。prompt 本身原封不動、立刻送出，Claude Code 畫面上不會多出任何東西。設計細節見 [docs/design.md](docs/design.md)。

目前完成 Phase 1（Claude Code mod）和 Phase 2（herdr 右側面板）。需要 `/usr/bin/sqlite3` 和 `agy`（或改用 `haiku`）。

## 開發

```
claude --plugin-dir ./claude-mod
```

第一次載入時 Claude Code 會把型別檔寫到 `claude-mod/.claude-plugin/types/`（已被 git 忽略），`typecheck` 需要它。

```
npm test            # node --test：sql.ts、herdr-mod 的純函式（搭配真的 sqlite3）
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

herdr 會把面板放在視窗最右邊，block id 是隨機的。把 `~/.config/herdr-app/layouts/my-main.json` 裡 `"mod": "sidebar-coach"` 那個 block 的 `id` 改成 `coach`，之後就能在命令選單用「Toggle Sidebar Coach」收合、展開。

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

## 注意

每次呼叫 agy 都會在 agy 留下一個 conversation，累積多了可以手動清理：

```
agy conversations clean
```
