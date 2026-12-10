# english-coach 設計文件

> 狀態：設計中，尚未實作。儲存方式改用 SQLite（§6 D7，2026-12-10）。§6 的 D8、D9 還沒決定，但不影響 Phase 1 開工。

## 1. 目標

每次在 Claude Code 送出英文 prompt 時，在背景把原文交給 Antigravity CLI（`agy`）改寫成母語人士的自然說法。改寫結果顯示在 herdr desktop app 的右側面板，格式是「原文 → 改寫 → 中文說明」，讓使用者邊用邊學。之後也要能統計「我最常犯的錯誤」。

不能破壞的限制：
- **Claude Code 畫面上不畫任何東西**：herdr 是看 Claude 的畫面內容判斷 agent 狀態（working/idle/blocked），所以 Claude Code mod 不能用 `$.ui.status`、`$.ui.toast`、pane 或 band。唯一的例外是使用者自己輸入的 `/english`。
- **不能拖慢 Claude**：prompt 原封不動、立刻送出，改寫完全在背景執行。

## 2. 架構

```
┌──────────── Claude Code (在 herdr pane 裡) ────────────┐
│ claude-mod: prompt.submit hook                          │
│   ├─ return next(e)  ← prompt 原封不動，立刻送出          │
│   └─ $.clock.after(0, job) ← 背景 job                    │
│        └─ $.process.run(agy …)  或  $.model.complete     │
│             └─ $.process.run(sqlite3) INSERT 一筆         │
└─────────────────────────────────────────────────────────┘
                     │  ~/.local/share/english-coach/coach.db
                     ▼
┌──────────── herdr desktop app ──────────────────────────┐
│ herdr-mod: 右側面板 (mod.json place: right)               │
│   watchFolder(dir) → exec(sqlite3 -readonly -json) → render│
└─────────────────────────────────────────────────────────┘
```

兩邊只透過這個 SQLite 檔溝通，彼此不 import 對方的程式碼。這個檔案既是兩邊之間的資料通道，也是歷史紀錄和錯誤統計的來源，所以不只是除錯用的 log。

兩邊都沒有 SQLite 函式庫可用，所以都透過系統內建的 `/usr/bin/sqlite3`（macOS 上是 3.54）讀寫。

### Repo 結構（預計）

```
english-coach/
  .claude-plugin/marketplace.json   列出 claude-mod，供 /plugin install
  claude-mod/
    .claude-plugin/plugin.json      name: english-coach, userConfig
    hooks/hooks.json                { "modules": ["./register.ts"] }
    hooks/register.ts               hooks 進入點
    hooks/filter.ts                 判斷要不要處理（純函式）
    hooks/providers.ts              agy / haiku 兩種 provider
    hooks/db.ts                     SQL 組字串和跳脫（純函式）、呼叫 sqlite3
    hooks/*.test.ts                 claude plugin test
  herdr-mod/english-coach/
    main.js  mod.json  diff.js      面板
    db.js                           SQL 組字串和跳脫（和 claude-mod 的 db.ts 規則相同）
    RECIPE.md  preview.png          herdr.dev/mods 格式
  docs/design.md
  README.md                         繁體中文
```

## 3. 資料契約：`coach.db`

位置：`~/.local/share/english-coach/coach.db`，WAL 模式。

### 3.1 Schema

```sql
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS log (
  id   INTEGER PRIMARY KEY,
  data TEXT NOT NULL CHECK (json_valid(data))
);
PRAGMA user_version = 1;
```

- 只有一張表、兩個欄位：每一筆就是一個 JSON 物件，查詢時用 `data->>'cwd'` 這種寫法取值。這樣和原本的 JSONL 契約一樣，以後加欄位不用改 schema。
- `id` 自動遞增，就是時間順序；「最新的 N 筆」用 `ORDER BY id DESC LIMIT N`，走主鍵，不管資料多少都很快。
- 目前資料量（一年大約幾萬筆）不需要額外的索引。真的變慢時再對 `data->>'cwd'` 加 expression index。
- `user_version` 是 schema 版本，以後要改結構時用來判斷。

### 3.2 每一筆的 JSON

```json
{"ts":"2026-12-10T08:00:00.000Z","project":"sidebar-teacher","cwd":"/Users/…/sidebar-teacher","sessionId":"…","provider":"agy","ms":9737,"original":"…","rewritten":"…","notes":"…","corrections":[{"from":"it not work","to":"it's not working","type":"missing-auxiliary"}],"status":"ok"}
{"ts":"…","project":"…","cwd":"…","sessionId":"…","provider":"agy","ms":60000,"original":"…","status":"error","error":"timeout after 60000ms"}
```

| 欄位 | 說明 |
|---|---|
| `ts` | ISO8601，UTC |
| `project` | `basename($.session.cwd())` |
| `cwd` | 完整路徑，讓面板可以精準比對 focus 中的 pane（D4） |
| `sessionId` | `$.session.id()` |
| `provider` | `agy` 或 `haiku` |
| `ms` | 花了多久，方便觀察延遲 |
| `original` / `rewritten` / `notes` | `notes` 是 1–2 句繁體中文 |
| `corrections` | 每一處修改：`from`、`to`、`type`。用來統計常犯錯誤，`type` 的分類清單見 D8。原文已經很自然時是空陣列 |
| `status` | `ok` 或 `error`；`error` 時 `rewritten`、`notes`、`corrections` 可以沒有 |
| `error` | 錯誤訊息，長度截到 500 字以內 |

讀取的一方遇到不認識的欄位要忽略，缺少的選填欄位要能處理。

### 3.3 讀寫規則（兩邊共用）

- **寫入**：`sqlite3 <db>`，SQL 從 stdin 傳進去：
  ```
  .timeout 3000
  CREATE TABLE IF NOT EXISTS …;   -- 第一次寫入時順便建表
  INSERT INTO log(data) VALUES ('<跳脫後的 JSON>');
  ```
- **讀取**：`sqlite3 -readonly -json <db> "<SQL>"`，stdout 是 JSON 陣列。
- **跳脫**：SQL 字串常數裡只有 `'` 需要處理，改成 `''` 就好。值一律先用 `JSON.stringify` 轉成字串（它會把 NUL 這類控制字元轉成 `\u0000`），再跳脫成 `'…'`。
  - 不用 `readfile('/dev/stdin')`：實測對 pipe 會出錯（`out of memory`）。
  - 查詢條件裡用到的值（例如面板的 cwd）也用同一個跳脫函式。這個函式要寫單元測試。
- **同時寫入**：WAL 模式加上 `.timeout 3000`，多個 Claude session 同時寫不會出錯。

已實測（2026-12-10，sqlite3 3.54.0）：
- 含 `'`、`"`、`DROP TABLE`、中文、跳脫字元的資料都能原樣存入並讀回
- 查不到資料時，`-json` **什麼都不輸出**（不是 `[]`），讀取方要把空字串當成空陣列
- `-readonly` 可以讀 WAL 模式的資料庫
- 寫入時的 `PRAGMA journal_mode=WAL` 會在 stdout 印出 `wal`，不影響結果

## 4. Phase 0 結果（已完成）

agy 1.5.26 用 Node `spawn` 在非 TTY 環境測試，cwd 是空的暫存資料夾：

| 情境 | 結果 | 耗時 |
|---|---|---|
| `agy -p` 純文字，stdin 關閉 | ✅ | 6.5s |
| `--output-format json --json-schema … --mode plan --sandbox` | ✅ `structured_output` 直接是物件 | 13.6s |
| 同上，stdin 開著不關 | ✅ 沒卡住 | 26s |
| 再加 `--effort low` | ✅ 品質沒變差 | 9–10s |
| binary 路徑錯誤 | `ENOENT`，可以 catch | — |

和原始規格不同的地方：
- **agy 沒有 `--cwd`**：改用 `$.process.run` 的 `cwd` 指到空的暫存資料夾。
- **`--mode plan` 不能和 `--disable-slash-commands` 一起用**：agy 會警告 plan mode 不生效，所以只用 `--mode plan --sandbox`。
- **`--json-schema` 會強制輸出格式**：直接讀 `structured_output`，不用從文字裡抓 JSON。
- **每次呼叫都會在 agy 存一個 conversation**：見 §6 D6。

確定使用的指令：
```
agy -p <prompt> --output-format json --json-schema <schema>
    --mode plan --sandbox --effort low --print-timeout 60s
```

**未驗證**：
- 以上是用 Node spawn 測的。`$.process.run` 在 mod 裡的實際行為，要在 Phase 1 第一步實測。
- 以上測試的 schema 只有 `rewritten`、`notes`。加上 `corrections` 之後的速度和分類準確度還沒測（D8）。

## 5. Phase 1：Claude Code mod

以下 API 已對照本機 Claude Code 2.1.341 的 `claude-code.d.ts` 和 plugin-authoring `reference.md`。

### 5.1 `prompt.submit` hook

```ts
on('prompt.submit', ($, e, next) => {
  if (shouldCoach(e)) enqueue($, e.text)   // 只排程，不 await
  return next(e)                            // 原文不變
})
```

過濾條件（`filter.ts`，純函式，要寫單元測試）：
- `e.command` 有值：slash command，不處理
- `e.isMeta`：使用者看不到的 prompt，不處理
- `e.origin.kind !== 'composer'`：只處理使用者自己打的字。task-notification、peer、scheduled-trigger、plugin 送出的都不處理（`PromptOrigin` 型別裡有這些種類）
- 英文單字（`/[A-Za-z]+(?:'[A-Za-z]+)?/g`）少於 4 個：不處理
- 以中文為主：CJK 字元數 ≥ 英文單字數，就不處理
- 太長（超過 2,000 字元，通常是貼上的 log 或程式碼）：不處理

### 5.2 背景執行

`reference.md`〈Work that outlives a dispatch〉提到，hook 有自己的時間預算，`next.signal` 在 dispatch 結束時會 abort。要比 dispatch 活得久的工作，應該交給 `$.clock.after` / `every`。所以：

- 在 hook 裡只把工作放進 module 內的佇列，再用 `$.clock.after(0, drain)` 啟動。
- 佇列**一次只跑一個**，最多 5 筆，滿了就丟掉最舊的。避免連續快速輸入時同時開很多個 agy 程序。
- mod reload 時 module 變數會重置，佇列會遺失。可以接受，不另外處理。

### 5.3 Provider

用 `plugin.json` 的 `userConfig` 設定（使用者可以在 config 選單修改，改了會 reload）：

| 欄位 | 型別 | 預設 |
|---|---|---|
| `provider` | string，`options: ["agy","haiku"]` | `agy` |
| `agyPath` | string | `agy`（從 PATH 找；也可以填絕對路徑） |
| `timeoutSec` | number | `60` |

**agy**：
- `$.process.run([agyPath, '-p', prompt, …flags], { cwd: emptyDir, stdin: '', timeoutMs: timeoutSec*1000 + 5000 })`
  - `emptyDir`：`$.process.hookEnv()` 回傳的 `CLAUDE_PLUGIN_DATA` 底下的 `agy-cwd/`，用 `$.fs.write` 放一個 `.keep` 讓資料夾存在
  - `stdin: ''`：寫入空字串後關閉 stdin，避免 agy 等待輸入
  - **不用** `terminal: true`：那會把 Claude 的終端畫面交給 agy，正好違反 §1 的限制
  - **不用** `sandbox: true`：那是 Claude 的 sandbox，可能擋掉 agy 的網路連線。agy 的安全性由它自己的 `--sandbox --mode plan` 加上空的 cwd 保證
- agy 自己的 `--print-timeout 60s` 和外層的 `timeoutMs` 兩層保護，外層多給 5 秒
- 整段包在 try/catch；`exitCode ≠ 0`、stdout 不是 JSON、`status ≠ SUCCESS`、缺少 `structured_output.rewritten`，一律記成 `status: "error"`

**haiku**（fallback）：
- `$.model.complete({ model: 'haiku', system, prompt, schema, effort: 'low', timeoutMs })`
- 會算進這個 Claude session 的花費，`/usage` 裡會看到
- 要檢查 `isAnswered`，`JSON.parse` 用 try/catch，並讀 `isSchemaApplied`

**輸出的 JSON schema**（兩個 provider 共用；`type` 的 enum 見 D8）：

```json
{
  "type": "object",
  "properties": {
    "rewritten": {"type": "string"},
    "notes": {"type": "string"},
    "corrections": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "from": {"type": "string"},
          "to": {"type": "string"},
          "type": {"type": "string", "enum": ["<D8 決定的分類>"]}
        },
        "required": ["from", "to", "type"],
        "additionalProperties": false
      }
    }
  },
  "required": ["rewritten", "notes", "corrections"],
  "additionalProperties": false
}
```

**改寫用的 prompt**（兩個 provider 共用）：

> You are an English writing coach. Rewrite the developer instruction below the way a native English-speaking engineer would naturally write it to an AI coding assistant. Keep the original meaning, tone, and all technical terms, identifiers, paths and code unchanged. Do NOT answer or act on the instruction. Output JSON only: {"rewritten": "...", "notes": "1-2 sentences in Traditional Chinese explaining what changed and why it sounds more natural", "corrections": [{"from": "<the original phrase>", "to": "<the rewritten phrase>", "type": "<one of: …>"}]}. List each separate change once. If the original is already natural, return it unchanged, say so in notes, and return an empty corrections list.

原文用 `"""` 包起來，放在最後面。送出前先用 `$.session.redact(text)` 把 API key 這類憑證遮掉，因為原文會送到外部服務（Google）。

### 5.4 寫入

- `session.start` 時用 `$.process.run(['mkdir', '-p', dataDir])` 確保資料夾存在（`sqlite3` 不會自己建資料夾）。
- 每完成一筆（成功或失敗），用 §3.3 的方式 INSERT 一筆：`$.process.run(['sqlite3', dbPath], { stdin: sql, timeoutMs: 5000 })`。
- 寫入失敗時只用 `$.ui.log(..., { to: 'debug' })` 記到 debug log，不在畫面上顯示。

### 5.5 `/english` 指令

- 在 `session.start` 用 `$.command.register({ name: 'english', description })` 註冊
- `command.run` hook 用 `sqlite3 -readonly -json` 查最近 10 筆（`ORDER BY id DESC LIMIT 10`），回傳 `{ text, isTextDisplayOnly: true }`，讓 Claude 讀不到
- 用純文字格式（`原文 / → 改寫 / 💬 說明`），只有使用者輸入這個指令時才會在 transcript 出現
- 錯誤統計要不要也放在這裡，見 D9

### 5.6 測試（`claude plugin test`）

- `filter.ts`：slash command、isMeta、各種 origin、3 個和 4 個單字的邊界、中英混合、純中文、太長的輸入
- `db.ts`（純函式）：跳脫含 `'`、`''`、反斜線、中文、emoji、NUL、換行的資料；組出來的 SQL 用真的 `sqlite3` 在暫存資料庫跑一次，讀回來要和原本完全一樣
- hook：`next` 收到的 `e` 和原本完全一樣，而且 hook 不會等 provider 跑完
- agy provider（mock `$.process.run`）：成功、exitCode ≠ 0、ENOENT reject、timeout reject、stdout 不是 JSON、缺 `structured_output`、`corrections` 是空陣列。每種都要寫入一筆
- `/english`：資料庫不存在、查無資料（stdout 是空字串）、少於 10 筆
- `claude plugin validate` 和 `tsc -p` 都要通過

### 5.7 安裝

- 開發時：`claude --plugin-dir ./claude-mod`
- 發布：repo 根目錄放 `.claude-plugin/marketplace.json`，使用者執行 `/plugin install english-coach --marketplace <owner>/<repo>`。這部分寫進 README。

## 6. 決策紀錄

### D1. 怎麼寫入資料（被 D7 取代）

原本決定用 `sh -c 'cat >> file'` 以 O_APPEND 寫入 JSONL，因為 `$.fs` 沒有 append 功能，官方文件也沒有寫 log 檔的建議做法，也找不到社群範例。2026-12-10 改用 SQLite（D7）後就不需要了。

### D2. 背景執行的方式

- **A. `$.clock.after(0, …)` 加上一次跑一個的佇列**（§5.2）
- **B. hook 裡直接 `void (async () => …)()`**，不 await

**決定：A。**

查證（2026-12-10）：官方 api 文件〈Run work in the background〉寫的是 *"Work that outlives one event… runs on a timer"*；本機型別也寫明，`$.clock.after` 的 callback 會在 dispatch 結束後才執行。官方範例是從 `session.start` 啟動計時器，我們是從 `prompt.submit` 裡呼叫 `$.clock.after(0, …)`，API 支援這種用法，只是官方沒有示範。B 在官方的 `turn.complete` 範例裡出現過，但文件沒有說 hook 返回後這個 promise 還會不會繼續跑。一次跑一個的佇列是我們自己加的。

### D3. agy 呼叫用 `run` 還是 `spawn`

- **A. `$.process.run`**：等程序結束後一次拿到全部 stdout，有內建 `timeoutMs`。
- **B. `$.process.spawn`**：可以串流輸出，但我們只要最後的 JSON，用不到。

**決定：A。**

### D4. 面板怎麼比對「目前 focus 的專案」

- **A. 只比對資料夾名稱**（照原始規格）：不同路徑下同名的資料夾會混在一起；在子資料夾開 `claude` 時也比對不到。
- **B. 多存 `cwd`，比對路徑前綴**：focus 的 pane cwd 落在 `cwd` 底下（或相反）就算符合。

**決定：B。** 用 SQL 篩選：`WHERE instr(<focus cwd>, data->>'cwd') = 1 OR instr(data->>'cwd', <focus cwd>) = 1`（值用 §3.3 的方式跳脫）。

### D5. herdr mod 怎麼從 repo 安裝到 `~/.config/herdr-app/mods/`

- **A. symlink**：`ln -s <repo>/herdr-mod/english-coach ~/.config/herdr-app/mods/english-coach`。改了就生效，但 **herdr 是否跟隨 symlink、是否監看 symlink 目標的變動，都還沒驗證**。
- **B. `scripts/install-herdr-mod.sh` 複製檔案**：一定可以用，但每次改完都要重新跑一次。

**決定：先試 A**，Phase 2 第一步就驗證；不行就改用 B。

### D6. agy 的 conversation 越存越多

**決定：先不處理**（YAGNI），README 註明可以手動執行 `agy conversations clean`。

### D7. 兩邊之間用什麼溝通

問題：herdr 的 `readTextFile` 最多只能讀 1 MiB，`fs/promises.readFile` 只能整個檔案讀（`herdr.d.ts`、`gpui-kit.d.ts`）。一筆約 600 bytes，一天約 60 筆，一個月的檔案就會超過 1 MiB。另外，之後要做「最常犯的錯誤」統計。

查證，有沒有內部訊息管道（2026-12-10）：**沒有能帶資料的**。外部可以用 `herdr-app do <mod>.<command>` 對 mod 下指令，但 mod 的 `nextCommand()` 只收到一個字串（`herdr.d.ts:542`）；`setShared` 只能在 herdr 裡面用；herdr mod 只能當網路 client（`net.connect`、WebSocket），不能開 server。

- **A. 單一 JSONL 檔**，寫入用 `cat >>`，面板用 `exec("tail", ["-n","200", file])` 讀：最簡單，但要統計就得把全部歷史讀進 JavaScript，又會遇到 1 MiB 的限制。
- **B. 每個月一個 JSONL 檔**：一天約 60 筆就會超過 1 MiB，到頭來還是要靠 `tail`，等於 A 再多加跨月的處理。
- **C. SQLite**（`coach.db`，兩邊都透過 `sqlite3` 指令讀寫）：可以用 `LIMIT` 和 `WHERE` 在 SQL 裡篩選；多人同時寫入不會出問題；錯誤統計用 `json_each` 一句查詢就能做；代價是兩邊每次讀寫都多開一個程序，而且跳脫要寫對。

**決定：C。** 細節見 §3。

統計查詢已實測（用自己編的測試資料）：

```sql
SELECT c.value->>'type' AS kind, count(*) AS n,
       group_concat(c.value->>'from', ' / ') AS examples
FROM log, json_each(log.data, '$.corrections') AS c
GROUP BY kind ORDER BY n DESC;
```

**要注意**：`json_each` 自己有一個叫 `type` 的欄位，別名不能取 `type`，不然 `GROUP BY` 會把所有結果歸成同一類（實測踩過）。

### D8. 錯誤分類清單（`corrections[].type` 的 enum）——**還沒決定**

一定要限定在固定清單裡，不然 agy 每次取的名稱都不一樣，就沒辦法統計。草案（還要確認）：

| type | 中文 |
|---|---|
| `subject-verb-agreement` | 主詞動詞一致 |
| `missing-auxiliary` | 缺少助動詞（例如 it not work） |
| `verb-tense` | 時態 |
| `article` | 冠詞 |
| `preposition` | 介系詞 |
| `word-choice` | 用字 |
| `word-order` | 語序 |
| `capitalization-punctuation` | 大小寫和標點 |
| `run-on-sentence` | 連寫句 |
| `tone` | 語氣（太直接、太生硬） |
| `other` | 其他 |

決定之前，要先用 agy 跑一批真實的 prompt，確認兩件事：加上 `corrections` 後會慢多少、分類準不準。

### D9. 錯誤統計要顯示在哪裡——**還沒決定**

選項：面板加一個「常犯錯誤」分頁、`/english stats`、兩邊都做。Phase 1、Phase 2 都先只把 `corrections` 存起來，顯示的部分之後再做。

## 7. Phase 2：herdr desktop mod

API 依據：`~/.config/herdr-app/AGENTS.md`（Mods、The `herdr` module）和 `herdr.d.ts`。

- `mod.json`：`{ "place": "right", "size": 360 }`。收合用 herdr 本身的區塊收合功能；如果 layout 不支援，就在標題列放一個收合按鈕，把內容縮成一條窄欄。**收合的確切做法未驗證**，Phase 2 再確認。
- `main.js`：`class EnglishCoach extends View`
  - `init`：`if (checking()) return;` 之後，用 `cx.spawn` 跑一個迴圈：`await watchFolder(dataDir)` → `reload()` → `cx.notify()`。啟動時先讀一次。寫入時 `coach.db-wal` 會變動，所以監看整個資料夾就能收到通知。`watchFolder` reject 時（例如資料夾不存在）改成 `cx.timer.every(5000)` polling，並用 `window()?.visible` 在視窗隱藏時暫停。
  - `reload`：`exec("sqlite3", ["-readonly", "-json", db, sql])`，最多取 200 筆，最新的在最前面。「目前專案」模式在 SQL 裡篩選（D4）。stdout 是空字串時當作沒有資料；資料庫還不存在時顯示空狀態。
  - `render`：
    - 標題列：`English Coach`、「目前專案 / 全部」切換按鈕（存在 `localStorage`）
    - 每一筆：專案名稱、時間（相對時間，例如「3 分鐘前」）、原文（`theme().muted`）、改寫（`theme().foreground`，改過的字用 `theme().accent` 標示）、中文說明（`theme().dim`）
    - `status: error` 的那筆：用 `theme().blocked` 顯示錯誤摘要
    - 沒有資料時：一行說明要怎麼開始使用
  - 用 `theme()` 的顏色，不寫死色碼
- 標出改過的字：優先用 `corrections[].to` 在 `rewritten` 裡找到對應的位置；找不到時，退回 `diff.js` 以單字為單位的 LCS diff。兩者都是純函式，用 Node 跑幾個測試案例。
- 比對專案：`focused()?.cwd`，規則見 D4。
- 驗證：每次修改後跑 `herdr-app check`，再到 app 裡實際試用。
- 發布：照 AGENTS.md 的 RECIPE.md 格式（What you see / How it behaves / Built from / Watch out / Done when）加上 `preview.png`，repo 加上 topic `herdr-mod`。RECIPE 要寫明這個 mod 會執行 `sqlite3`、會讀 `~/.local/share/english-coach/`。

## 8. 驗收（照原始規格）

1. 在 herdr 的 pane 裡用 `claude` 送出 `i want you help me fix this bug it not work`，約 10 秒內右側面板出現改寫結果，Claude 的回覆沒有變慢。
2. herdr sidebar 上 Claude 的狀態（working/idle/blocked）判斷正常；Claude 畫面上沒有 mod 畫出來的東西。
3. 把 `agyPath` 設成錯誤的路徑：Claude 照常運作，資料庫裡有 `status: "error"`（`ENOENT`）的那一筆，面板顯示這筆錯誤。

## 9. 不做的事

- 不替換或修改使用者送出的 prompt
- 不在 Claude Code 畫面上畫任何東西（status line、toast、pane、band 都不用）
- 不支援 Windows（依賴 `/usr/bin/sqlite3` 和 POSIX 路徑）
- 不自動刪除舊資料；需要時手動 `DELETE`
- Phase 1、2 不做錯誤統計的顯示（D9）
