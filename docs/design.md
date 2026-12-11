# sidebar-coach 設計文件

> 狀態：設計中，尚未實作。Phase 0（實作前的驗證，§4.2）已在 2026-12-10 完成；Phase 1 的程式和自動測試在 2026-12-11 完成，§9 #1 已在真的 session 裡驗收（`/english` 看得到改寫結果）；#3（`agyPath` 錯誤）只有 mock 測試，沒有實際試。Phase 2 在 2026-12-11 完成並在 herdr 裡實測：§9 #1 通過（送出後 7.9 秒面板自動出現改寫），切換到其他專案的 pane 時列表會跟著換；面板需要複製出自己的 layout 才放得進去（§7）。§9 #2、#3 還沒在 app 裡試。Phase 3 在 2026-12-11 完成程式和自動測試（`scripts/review.ts`）：先用 50 句測試句實測分類（§4.2 #8），照結果改了分類清單（D8）；§9 #4（在真的 `coach.db` 上跑）還沒做，資料還太少。儲存方式改用 SQLite（§6 D7），錯誤分類改到回顧時才做（D8），即時改寫的 model 定為 `gemini-4-hydrogen-low`（D10），回顧用獨立 script（D9）、每句存一筆分類結果（D11），以上都在 2026-12-10 決定。

## 1. 目標

每次在 Claude Code 送出英文 prompt 時，在背景把原文交給 Antigravity CLI（`agy`）改寫成母語人士的自然說法。改寫結果顯示在 herdr desktop app 的右側面板，格式是「原文 → 改寫 → 中文說明」，讓使用者邊用邊學。之後也要能回顧累積的紀錄，整理出「我最常犯的錯誤」（Phase 3）。

真正的目標是英文變好。錯誤率這類數字只是參考，回顧報告的重點是「我常犯什麼錯、正確要怎麼寫」。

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
                     │  ~/.local/share/sidebar-coach/coach.db（另有 usage.json，D13）
                     ▼
┌──────────── herdr desktop app ──────────────────────────┐
│ herdr-mod: 右側面板 (mod.json place: right)               │
│   watchFolder(dir) → exec(sqlite3 -readonly -json) → render│
└─────────────────────────────────────────────────────────┘
```

兩邊只透過這個 SQLite 檔溝通，彼此不 import 對方的程式碼。這個檔案既是兩邊之間的資料通道，也是回顧分析的資料來源，所以不只是除錯用的 log。

兩邊都沒有 SQLite 函式庫可用，所以都透過系統內建的 `/usr/bin/sqlite3`（macOS 上是 3.54）讀寫。

### Repo 結構（預計）

```
sidebar-coach/
  .claude-plugin/marketplace.json   列出 claude-mod，供 /plugin install
  claude-mod/
    .claude-plugin/plugin.json      name: sidebar-coach, userConfig
    hooks/hooks.json                { "modules": ["./register.ts"] }
    hooks/register.ts               hooks 進入點
    hooks/filter.ts                 判斷要不要處理（純函式）
    hooks/providers.ts              agy / haiku 兩種 provider
    hooks/sql.ts                    SQL 組字串和跳脫（純函式，不用 `$`，review.ts 也 import 它）
    hooks/db.ts                     用 `$.process.run` 呼叫 sqlite3；`writeUsage` 寫 usage.json（D13）
    hooks/usage.ts                  組 usage.json 的內容（純函式）
    hooks/*.test.ts                 claude plugin test
  herdr-mod/sidebar-coach/
    main.js  mod.json  diff.js      面板
    usage.js                        解析 usage.json、算出用量列和週用完預估（純函式，D13、D14）
    db.js                           SQL 組字串和跳脫（和 claude-mod 的 sql.ts 規則相同）
    *.test.js                       node --test（diff.js、db.js、usage.js）
    RECIPE.md  preview.png          herdr.dev/mods 格式
  scripts/
    install-herdr-mod.sh            把 herdr-mod 複製到 ~/.config/herdr-app/mods/（D5）
    review.ts                       回顧分析（Phase 3），用 node 直接執行
    review.test.ts                  node --test
  package.json  tsconfig.json       tsc -p 用
  docs/design.md
  README.md                         繁體中文
```

## 3. 資料契約：`coach.db`

位置：`~/.local/share/sidebar-coach/coach.db`，WAL 模式。

### 3.1 Schema

```sql
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS log (
  id   INTEGER PRIMARY KEY,
  data TEXT NOT NULL CHECK (json_valid(data))
);
```

- 只有一張表、兩個欄位：每一筆就是一個 JSON 物件，查詢時用 `data->>'cwd'` 這種寫法取值。這樣和原本的 JSONL 契約一樣，以後加欄位不用改 schema。
- `id` 自動遞增，就是時間順序；「最新的 N 筆」用 `ORDER BY id DESC LIMIT N`，走主鍵，不管資料多少都很快。
- 目前資料量（一年大約幾萬筆）不需要額外的索引。真的變慢時再對 `data->>'cwd'` 加 expression index。
- `user_version` 是 schema 版本：只有 `log` 時是預設的 0，Phase 1、2 **不設定**它。Phase 3 加 `review_item` 表時由 `review.ts` 設成 1，見 §8.2。這樣每次寫入時順便建表也不會把版本改回去。Phase 1、2 只讀寫 `log`，不受影響。

### 3.2 每一筆的 JSON

```json
{"ts":"2026-12-10T08:00:00.000Z","project":"sidebar-coach","cwd":"/Users/…/sidebar-coach","sessionId":"…","provider":"agy","model":"gemini-4-hydrogen-low","ms":7415,"original":"…","rewritten":"…","notes":"…","status":"ok"}
{"ts":"…","project":"…","cwd":"…","sessionId":"…","provider":"agy","model":"gemini-4-hydrogen-low","ms":60000,"original":"…","status":"error","error":"timeout after 60000ms"}
```

| 欄位 | 說明 |
|---|---|
| `ts` | ISO8601，UTC |
| `project` | `basename($.session.cwd())` |
| `cwd` | 完整路徑，讓面板可以精準比對 focus 中的 pane（D4） |
| `sessionId` | `$.session.id()` |
| `provider` | `agy` 或 `haiku` |
| `model` | 實際傳給 provider 的 model 名稱。換 model 之後，可以比較前後的速度和品質 |
| `ms` | 花了多久，方便觀察延遲 |
| `original` / `rewritten` / `notes` | `notes` 是 1–2 句繁體中文 |
| `status` | `ok` 或 `error`；`error` 時 `rewritten`、`notes` 可以沒有 |
| `error` | 錯誤訊息，長度截到 500 字以內 |

讀取的一方遇到不認識的欄位要忽略，缺少的選填欄位要能處理。

即時改寫時**不分類錯誤**。錯誤分類在回顧時才根據 `original` 和 `rewritten` 做（D8），所以這裡不存分類結果。

### 3.3 讀寫規則（兩邊共用）

- **寫入**：`sqlite3 <db>`，SQL 從 stdin 傳進去：
  ```
  .timeout 3000
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS log (…);   -- 第一次寫入時順便建表；不碰 user_version
  INSERT INTO log(data) VALUES ('<跳脫後的 JSON>');
  ```
- **讀取**：`sqlite3 -readonly -json <db> "<SQL>"`，stdout 是 JSON 陣列。
- **跳脫**：SQL 字串常數裡只有 `'` 需要處理，改成 `''` 就好。
  - 寫入的那筆資料：整個物件先用 `JSON.stringify` 轉成字串（它會把換行、NUL 這類控制字元轉成 `\n`、`\u0000`，所以 SQL 一定只有一行，不會被 sqlite3 當成 `.` 開頭的指令），再跳脫成 `'…'`。
  - 查詢條件的值（例如面板的 cwd）：**不**經過 `JSON.stringify`（否則會多出 `"`，永遠比對不到），直接跳脫成 `'…'`。
  - 不用 `readfile('/dev/stdin')`：實測對 pipe 會出錯（`out of memory`）。
  - 兩種情況共用同一個跳脫函式，要寫單元測試。
- **同時寫入**：WAL 模式加上 `.timeout 3000`，多個 Claude session 同時寫不會出錯。

已實測（2026-12-10，sqlite3 3.54.0）：
- 含 `'`、`"`、`DROP TABLE`、中文、跳脫字元的資料都能原樣存入並讀回
- 查不到資料時，`-json` **什麼都不輸出**（不是 `[]`），讀取方要把空字串當成空陣列
- `-readonly` 可以讀 WAL 模式的資料庫
- 寫入時的 `PRAGMA journal_mode=WAL` 會在 stdout 印出 `wal`，不影響結果

## 4. Phase 0：實作前的驗證

設計裡標成「未驗證」的地方，在開始寫 Phase 1 之前先全部實測（只有 §4.2 #8 例外）。實測用丟棄式的 spike 程式，放在 repo 外面，不 commit。結果寫回這一節，再照結果修改相關章節。

### 4.1 agy 實測（已完成）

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

確定使用的指令（model 的選擇見 D10）：
```
agy -p <prompt> --output-format json --json-schema <schema>
    --model gemini-4-hydrogen-low --mode plan --sandbox --print-timeout <timeoutSec>s
```

- 不加 `--effort`：model 名稱的 `-low` 後綴已經指定了推理深度，兩個都加時哪一個有效，agy 沒有說明。
- 拿掉 `--mode plan` 只快了約 0.6 秒，所以保留 plan，讓 agy 維持唯讀。

以上是用 Node spawn 測的。`$.process.run` 在 mod 裡的實際行為見 §4.2 #1。

### 4.2 待驗證項目（已完成）

| # | 項目 | 怎麼測 | 影響的章節 | 結果 |
|---|---|---|---|---|
| 1 | `$.process.run` 在 mod 裡跑 agy：`stdin: ''` 會不會關閉 stdin、`cwd` 有沒有生效、`timeoutMs` 到了會不會 reject、binary 不存在時是不是 ENOENT reject | 最小的 Claude Code mod，在 `prompt.submit` 呼叫 agy | §5.3 | ✅ 全部符合：`cwd` 生效；`stdin: ''` 會關閉 stdin（`cat` 1ms 就結束）；超過 `timeoutMs` 會 reject，訊息是 `…aborted: still running after Nms`，子程序也被結束（之後 `pgrep` 找不到 agy）；binary 不存在時 reject，訊息含 `ENOENT`。reject 的是 `HooksError`，沒有 `code` 欄位，要用 `String(err)` 記錄。agy 實際跑了 13.6 秒 |
| 2 | `e.text` 裡貼上圖片、長文字的佔位格式 | 同一個 mod，把 `e.text` 原樣記到 debug log；實際貼一張圖和一段長文字 | §5.1 `cleanText` | ✅ 圖片是 `[Image #N]`。貼上的文字**不是**佔位字串，而是整段展開，前後包著 `<pasted_content id="…">` 和 `</pasted_content id="…">`（同一個 id，測試時貼了約 1,400 字）。Claude Code 自己的通知是 `isMeta: true`、`origin.kind: "task-notification"`，原本的過濾條件就會擋掉 |
| 3 | 從 `prompt.submit` 呼叫 `$.clock.after(0, …)` 啟動的工作，在 dispatch 結束後會繼續跑完，`next(e)` 不會等它 | 同一個 mod，記下 hook 返回和 agy 結束的時間 | §5.2、D2 | ✅ hook 在 0ms 返回、`next(e)` 1ms 就 resolve；背景工作 12ms 後開始，跑了 18 秒全部完成，期間 Claude 照常回應 |
| 4 | herdr 會不會跟著 symlink 載入 mod，改了 symlink 目標的檔案會不會重新載入 | 最小的 herdr mod，用 symlink 裝進 `~/.config/herdr-app/mods/` | D5 | ⚠️ 會載入（`mod.open` 開得起來），但**改了 symlink 目標的檔案不會重新載入**；同樣的修改在真的資料夾裡 2 秒內就重新載入。D5 改用 B |
| 5 | `sqlite3 -readonly` 讀取會不會改到 `coach.db-shm`，讓 `watchFolder` 自己觸發自己 | 同一個 herdr mod 監看資料夾，再用 `sqlite3` 手動 INSERT | §7 | ❌ **會**：沒有任何 INSERT，幾秒內就被喚醒 35 次，變動的都是 `coach.db-shm`。`max(id)` 的檢查本身也是一次讀取，擋不住。改成忽略只有 `-shm` 變動的喚醒（§7）：實測閒置時停在 2 次，3 次 INSERT 剛好喚醒 3 次 |
| 6 | 右側面板怎麼收合：herdr 本身有沒有支援，還是要自己做收合按鈕 | 同一個 herdr mod | §7 | ✅ herdr 本身支援：`layout.toggle {id}` 可以收合、展開 layout 裡的區塊（實測右側 Files/Changes 那一欄）。新的 mod 資料夾在 app 執行中**不會**自動放進 layout，面板會被放在哪裡要重開 herdr 才能確認，留到 Phase 2 |
| 7 | Node 24 能不能直接執行 `.ts`，並 import 另一個 `.ts`（寫 `.ts` 副檔名） | 兩個暫時的 `.ts` 檔，用 `node` 執行 | §8.1 | ✅ Node 24.9 可以，`import type` 也可以；`enum` 會報錯，和預期一樣 |
| 8 | `gemini-4-neon-high` 跑 50 句要多久、用掉多少配額 | 用 §8.4 的分類 prompt 跑一批 | §8.3、D8 | ✅ Phase 3 第一步做（2026-12-11）：50 句自己編的測試句，先用即時改寫的 prompt 和 hydrogen-low 改寫，再分類。一批 50 句要 **267–285 秒**，50 句全部回傳、`id` 和 type 都沒有超出範圍；輸出約 4 萬 tokens，其中 97% 是 thinking。配額（`agy usage` 前後相減，只是概略值）：一批約用掉 Gemini 每週上限的 0.6%、5 小時上限的 2.4%，一週約 400 句（8 批）約 5% 和 19%。第一版清單裡 `capitalization-punctuation` 50 句有 44 句，幾乎都是句首和 `i` 小寫，會蓋掉其他錯誤；`other` 有 16 句，大多是少了或多了 `to`、單複數。改清單後（D8）`other` 降到 6 句。測試句和改寫結果用完就刪掉，agy 的 conversation 也用 id 個別刪掉 |

#1–#3 是在使用者送出的 prompt 裡實測（#2 需要實際貼圖和貼上文字）；#4–#6 在執行中的 herdr app 裡實測。

## 5. Phase 1：Claude Code mod

以下 API 已對照本機 Claude Code 2.1.341 的 `claude-code.d.ts` 和 plugin-authoring `reference.md`。

### 5.1 `prompt.submit` hook

```ts
on('prompt.submit', ($, e, next) => {
  const text = cleanText(e.text)
  if (shouldCoach(e, text)) enqueue($, text) // 只排程，不 await
  return next(e)                            // 原文不變
})
```

先清掉佔位字串（`cleanText`，在 `filter.ts`）：貼上圖片時，`e.text` 裡是 `[Image #N]`；貼上文字時，整段內容會展開並包在 `<pasted_content id="…">…</pasted_content id="…">` 裡（§4.2 #2）。`cleanText` 拿掉 `[Image #N]`，並把整個 `<pasted_content>` 區塊（含內容）拿掉：貼上的通常是 log、文件或別人寫的文字，不是使用者自己寫的英文。拿掉之後再算字數，送給 agy 和存進資料庫的也是清掉後的文字，避免改寫或回顧把它們當成自己的英文錯誤。圖片本身不會送給 agy。

過濾條件（`filter.ts`，純函式，要寫單元測試）：
- `e.command` 有值：slash command，不處理
- `e.isMeta`：使用者看不到的 prompt，不處理
- `e.origin.kind !== 'composer'`：只處理使用者自己打的字。task-notification、peer、scheduled-trigger、plugin 送出的都不處理（`PromptOrigin` 型別裡有這些種類）
- 英文單字（`/[A-Za-z]+(?:'[A-Za-z]+)?/g`）少於 4 個：不處理
- 以非英文為主：A–Z 以外的字母（`/[^\P{L}A-Za-z]/gu`，包含中文、日文假名、韓文）數量 ≥ 英文單字數，就不處理。用 A–Z 字母寫的其他語言（西班牙文、法文等）不會被擋下，目前只用中英文，所以接受這個限制
- 太長（超過 2,000 字元，通常是貼上的 log 或程式碼）：不處理

### 5.2 背景執行

`reference.md`〈Work that outlives a dispatch〉提到，hook 有自己的時間預算，`next.signal` 在 dispatch 結束時會 abort。要比 dispatch 活得久的工作，應該交給 `$.clock.after` / `every`。所以：

- 在 hook 裡只把工作放進 module 內的佇列，再用 `$.clock.after(0, drain)` 啟動。
- 佇列**一次只跑一個**，最多 5 筆，滿了就丟掉最舊的。避免連續快速輸入時同時開很多個 agy 程序。
  - 用 module 內的 `running` 旗標：`drain` 開始時已經在跑就直接 return，跑完（含失敗）才清掉旗標。否則連續兩次 `$.clock.after(0, drain)` 會同時跑兩個。
  - 丟掉的那筆用 `$.ui.log(..., { to: 'debug' })` 記一行，不寫進資料庫。
- mod reload 時 module 變數會重置，佇列會遺失。可以接受，不另外處理。

### 5.3 Provider

用 `plugin.json` 的 `userConfig` 設定（使用者可以在 config 選單修改，改了會 reload）：

| 欄位 | 型別 | 預設 |
|---|---|---|
| `provider` | string，`options: ["agy","haiku"]` | `agy` |
| `agyPath` | string | `agy`（從 PATH 找；也可以填絕對路徑） |
| `agyModel` | string | `gemini-4-hydrogen-low`（D10）。留空就不傳 `--model`，改用 agy 自己的設定 |
| `timeoutSec` | number | `60` |

**agy**：
- `$.process.run([agyPath, '-p', prompt, …flags], { cwd: emptyDir, stdin: '', timeoutMs: timeoutSec*1000 + 5000 })`
  - `emptyDir`：`$.process.hookEnv()` 回傳的 `CLAUDE_PLUGIN_DATA` 底下的 `agy-cwd/`，用 `$.fs.write` 放一個 `.keep` 讓資料夾存在（實測 `$.fs.write` 會自動建立上層資料夾；路徑是 `~/.claude/plugins/data/<plugin>-<來源>/`）
  - `stdin: ''`：寫入空字串後關閉 stdin，避免 agy 等待輸入
  - **不用** `terminal: true`：那會把 Claude 的終端畫面交給 agy，正好違反 §1 的限制
  - **不用** `sandbox: true`：那是 Claude 的 sandbox，可能擋掉 agy 的網路連線。agy 的安全性由它自己的 `--sandbox --mode plan` 加上空的 cwd 保證
- agy 自己的 `--print-timeout ${timeoutSec}s` 和外層的 `timeoutMs` 兩層保護，兩者都從 `timeoutSec` 算，外層多給 5 秒
- 整段包在 try/catch；`exitCode ≠ 0`、stdout 不是 JSON、`status ≠ SUCCESS`、缺少 `structured_output.rewritten`，一律記成 `status: "error"`。`$.process.run` reject 的是 `HooksError`，沒有 `code`，`error` 欄位用 `String(err)`（§4.2 #1）

**haiku**（fallback）：
- `$.model.complete({ model: 'haiku', system, prompt, schema, effort: 'low', timeoutMs })`
- 會算進這個 Claude session 的花費，`/usage` 裡會看到
- 要檢查 `isAnswered`，`JSON.parse` 用 try/catch，並讀 `isSchemaApplied`

**輸出的 JSON schema**（兩個 provider 共用）：

```json
{
  "type": "object",
  "properties": {"rewritten": {"type": "string"}, "notes": {"type": "string"}},
  "required": ["rewritten", "notes"],
  "additionalProperties": false
}
```

**改寫用的 prompt**（兩個 provider 共用）：

> You are an English writing coach. Rewrite the developer instruction below the way a native English-speaking engineer would naturally write it to an AI coding assistant. Keep the original meaning, tone, and all technical terms, identifiers, paths and code unchanged. Do NOT answer or act on the instruction. Output JSON only: {"rewritten": "...", "notes": "1-2 sentences in Traditional Chinese explaining what changed and why it sounds more natural"}. If the original is already natural, return it unchanged and say so in notes.

原文用 `"""` 包起來，放在最後面。在 enqueue 時就先用 `$.session.redact(text)` 把 API key 這類憑證遮掉，因為原文會送到外部服務（Google）。之後送給 provider 和寫進資料庫的 `original` 都是遮掉後的版本，所以 Phase 3 再送一次也不會外洩。

### 5.4 寫入

- `session.start` 時用 `$.process.run(['mkdir', '-p', dataDir])` 確保資料夾存在（`sqlite3` 不會自己建資料夾）。
- 每完成一筆（成功或失敗），用 §3.3 的方式 INSERT 一筆：`$.process.run(['sqlite3', dbPath], { stdin: sql, timeoutMs: 5000 })`。
- 寫入失敗時只用 `$.ui.log(..., { to: 'debug' })` 記到 debug log，不在畫面上顯示。

### 5.5 `/english` 指令

- 在 `session.start` 用 `$.command.register({ name: 'english', description })` 註冊
- `command.run` hook 用 `sqlite3 -readonly -json` 查最近 10 筆（`ORDER BY id DESC LIMIT 10`），回傳 `{ text, isTextDisplayOnly: true }`，讓 Claude 讀不到
- 用純文字格式（`原文 / → 改寫 / 💬 說明`），只有使用者輸入這個指令時才會在 transcript 出現
- 回顧分析要不要也放在這裡，見 D9

### 5.6 測試（`claude plugin test`）

- `filter.ts`：slash command、isMeta、各種 origin、3 個和 4 個單字的邊界、中英混合、純中文、日文、韓文、太長的輸入；`cleanText`：只有圖片（清掉後少於 4 個字）、圖片加英文句子（句子照常處理、佔位字串被拿掉）、多個佔位字串、長得像但不是佔位字串的 `[Image]` 文字；`<pasted_content>` 區塊加自己寫的英文句子（只留句子）、兩個不同 id 的區塊、區塊內容裡含換行和 `<` 字元、只有開頭標籤沒有結尾（不要吃掉後面的文字）
- `sql.ts`（純函式）：跳脫含 `'`、`''`、反斜線、中文、emoji、NUL、換行的資料；組出來的 SQL 用真的 `sqlite3` 在暫存資料庫跑一次，讀回來要和原本完全一樣。查詢條件的值不經過 `JSON.stringify`。herdr 的 `db.js` 用同一組案例另外寫 `node --test`
- D4 的專案篩選 SQL：同一路徑、子資料夾、名稱前綴相同但不同資料夾（`/a/foo` 對 `/a/foobar`，不能符合）
- hook：`next` 收到的 `e` 和原本完全一樣，而且 hook 不會等 provider 跑完
- agy provider（mock `$.process.run`）：成功、exitCode ≠ 0、ENOENT reject、timeout reject、stdout 不是 JSON、缺 `structured_output`。每種都要寫入一筆；`agyModel` 有值時要傳 `--model`，留空時不傳
- `/english`：資料庫不存在、查無資料（stdout 是空字串）、少於 10 筆
- `claude plugin validate` 和 `tsc -p` 都要通過
- `claude plugin test` 的環境不能執行外部程序，所以用真的 `sqlite3` 跑的測試（`sql.ts` 的寫入讀回、D4 的篩選 SQL）放在 repo 根目錄的 `test/`，用 `npm test`（`node --test`）執行

### 5.7 安裝

- 開發時：`claude --plugin-dir ./claude-mod`
- 發布：repo 根目錄放 `.claude-plugin/marketplace.json`，使用者執行 `/plugin install sidebar-coach --marketplace <owner>/sidebar-coach`。這部分寫進 README。

## 6. 決策紀錄

### D1. 怎麼寫入資料（被 D7 取代）

原本決定用 `sh -c 'cat >> file'` 以 O_APPEND 寫入 JSONL，因為 `$.fs` 沒有 append 功能，官方文件也沒有寫 log 檔的建議做法，也找不到社群範例。2026-12-10 改用 SQLite（D7）後就不需要了。

### D2. 背景執行的方式

- **A. `$.clock.after(0, …)` 加上一次跑一個的佇列**（§5.2）
- **B. hook 裡直接 `void (async () => …)()`**，不 await

**決定：A。**

查證（2026-12-10）：官方 api 文件〈Run work in the background〉寫的是 *"Work that outlives one event… runs on a timer"*；本機型別也寫明，`$.clock.after` 的 callback 會在 dispatch 結束後才執行。官方範例是從 `session.start` 啟動計時器，我們是從 `prompt.submit` 裡呼叫 `$.clock.after(0, …)`，API 支援這種用法，只是官方沒有示範，Phase 0 實測沒問題（§4.2 #3）。B 在官方的 `turn.complete` 範例裡出現過，但文件沒有說 hook 返回後這個 promise 還會不會繼續跑。一次跑一個的佇列是我們自己加的。

### D3. agy 呼叫用 `run` 還是 `spawn`

- **A. `$.process.run`**：等程序結束後一次拿到全部 stdout，有內建 `timeoutMs`。
- **B. `$.process.spawn`**：可以串流輸出，但我們只要最後的 JSON，用不到。

**決定：A。**

### D4. 面板怎麼比對「目前 focus 的專案」

- **A. 只比對資料夾名稱**（照原始規格）：不同路徑下同名的資料夾會混在一起；在子資料夾開 `claude` 時也比對不到。
- **B. 多存 `cwd`，以專案根目錄比對**：專案都放在 `~/code/` 底下，所以「專案」就是 `~/code/` 下的第一層資料夾。

**決定：B**（2026-12-10 改成只認第一層）。面板先從 focus 的 pane cwd 算出專案根目錄 `<root>`：
- 在 `~/code/<name>/…` 底下：`<root>` 是 `~/code/<name>`。所以在子資料夾或專案根目錄開的 pane 都看得到同一個專案的紀錄。
- 不在 `~/code/` 底下（包括 `~/code` 本身）：`<root>` 就是 pane 的 cwd，只顯示完全相同或底下的紀錄。
- `~/code` 寫成 `main.js` 開頭的常數，不放進設定。

篩選紀錄的 SQL 在路徑後面補 `/`，避免 `/a/foo` 符合 `/a/foobar`（值用 §3.3 的方式跳脫）：
```sql
WHERE instr(data->>'cwd' || '/', <root> || '/') = 1
```

### D5. herdr mod 怎麼從 repo 安裝到 `~/.config/herdr-app/mods/`

- **A. symlink**：`ln -s <repo>/herdr-mod/sidebar-coach ~/.config/herdr-app/mods/sidebar-coach`。改了就生效，但 **herdr 是否跟隨 symlink、是否監看 symlink 目標的變動，都還沒驗證**。
- **B. `scripts/install-herdr-mod.sh` 複製檔案**：一定可以用，但每次改完都要重新跑一次。

原本決定先試 A。Phase 0 實測（§4.2 #4）：herdr 會跟著 symlink 載入，但改了目標檔案不會重新載入。

**決定：B**（2026-12-10）。複製進 `mods/` 時檔案有寫入，herdr 會重新載入，所以改完跑一次 script 就會生效。

### D6. agy 的 conversation 越存越多

**決定：先不處理**（YAGNI），README 註明可以手動執行 `agy conversations clean`。

### D7. 兩邊之間用什麼溝通

問題：herdr 的 `readTextFile` 最多只能讀 1 MiB，`fs/promises.readFile` 只能整個檔案讀（`herdr.d.ts`、`gpui-kit.d.ts`）。一筆約 600 bytes，一天約 60 筆，一個月的檔案就會超過 1 MiB。另外，之後要能回顧所有紀錄，整理常犯的錯誤。

查證，有沒有內部訊息管道（2026-12-10）：**沒有能帶資料的**。外部可以用 `herdr-app do <mod>.<command>` 對 mod 下指令，但 mod 的 `nextCommand()` 只收到一個字串（`herdr.d.ts:542`）；`setShared` 只能在 herdr 裡面用；herdr mod 只能當網路 client（`net.connect`、WebSocket），不能開 server。

- **A. 單一 JSONL 檔**，寫入用 `cat >>`，面板用 `exec("tail", ["-n","200", file])` 讀：最簡單，但要回顧某段時間的紀錄，就得把全部歷史讀進 JavaScript，又會遇到 1 MiB 的限制。
- **B. 每個月一個 JSONL 檔**：一天約 60 筆，一個月的檔案就會超過 1 MiB，到頭來還是要靠 `tail`，等於 A 再多加跨月的處理。
- **C. SQLite**（`coach.db`，兩邊都透過 `sqlite3` 指令讀寫）：可以用 `LIMIT` 和 `WHERE` 在 SQL 裡篩選；多人同時寫入不會出問題；回顧時可以用 SQL 直接取出某段時間、某個專案的紀錄；代價是兩邊每次讀寫都多開一個程序，而且跳脫要寫對。

**決定：C。** 細節見 §3。

### D8. 錯誤分類在什麼時候做

- **A. 即時分類**：每句改寫時順便請 agy 回傳 `corrections: [{from, to, type}]`，`type` 限定在固定清單裡。
- **B. 回顧時才分析**：即時只改寫；回顧時把一段時間內的「原文 → 改寫」一次交給 model，分類、統計，並歸納出規律。

**決定：B。** 原文和改寫都存下來了，事後隨時都能分析，沒有理由在即時那條路上多花時間。

A 的實測結果（2026-12-10，15 句自己編的測試句，預設 model）：
- 速度：中位數從 9.1 秒變成 11.0 秒，最慢的到 19.7 秒。
- `from` 和 `to` 都能在原文和改寫裡原樣找到（40/40）。
- 分類的界線不穩定：
  - `word-choice` 什麼都往裡丟，被用得最多。
  - `tone` 的意思不固定，連 `I am` → `I'm` 這種縮寫也算進去。
  - 一句裡同類的錯會重複計算（例如一句算了 3 次冠詞）。
  - 大小寫錯誤如果剛好在一段大改裡，會被算成別的類。

B 可以避開這些問題：
- 同一批句子一起看，分類比較一致，也能歸納出「常省略助動詞」這類規律。
- 分類清單可以隨時改，舊資料重新分析一次就好。
- 次數少，可以用比較強的 model（D10）。

代價：
- 面板標出改過的字，只能靠 `diff.js` 逐字比對。
- 每次回顧都要等一次比較長的呼叫。

**回顧時用的分類清單**（2026-12-11 照 §4.2 #8 的實測結果定案，`taxonomy` 版本 1）：

| type | 中文 | 定義 |
|---|---|---|
| `subject-verb-agreement` | 主詞動詞一致 | 例如 the test fail → fails |
| `missing-auxiliary` | 缺少助動詞 | 例如 it not work、this function not return |
| `verb-form` | 動詞形式 | 時態和主動詞一致以外的動詞形式錯誤：少了或多了 to（want add、should to use）、-ing 和原形（tried restart）、把名詞當動詞（backup the database） |
| `singular-plural` | 單複數 | 名詞單複數錯誤，例如 unit test → tests、there is many items |
| `verb-tense` | 時態 | 例如 yesterday 配上現在式 |
| `article` | 冠詞 | 缺少、多餘或用錯 a/an/the |
| `preposition` | 介系詞 | 例如 explain me、add … in |
| `word-choice` | 用字 | 只算單字或短詞的替換；整句重寫不算 |
| `word-order` | 語序 | 包含問句沒有倒裝；整句重寫也算這類 |
| `run-on-sentence` | 連寫句 | 用逗號連接兩個獨立子句 |
| `tone` | 語氣 | 只算禮貌程度和直接程度；縮寫不算 |
| `other` | 其他 | 以上都不是 |

統計時以「句」為單位：同一句出現 3 個冠詞錯誤只算 1 次，意思是「有幾句犯了這類錯」。

**大小寫和標點不分類**（2026-12-11）：草案原本有 `capitalization-punctuation`，實測時 50 句有 44 句被歸到這類，幾乎都是句首或 `i` 小寫，對 prompt 來說不是要學的東西，而且會一直排在報告第一名。拿掉這類，分類 prompt 也要求完全忽略大小寫和標點。`verb-form`、`singular-plural` 是同一次實測後加的，原本都被歸到 `other`。

### D9. 回顧分析從哪裡觸發、結果顯示在哪裡

回顧一次要把一週約 400 句交給比較強的 model，可能要跑幾十秒。

- **A. 獨立 script**（`scripts/review.ts`），手動執行，結果寫回 SQLite，報告存成 Markdown 檔
- **B. `/english review`**：hook 用 `$.clock.after` 在背景跑，結果非同步顯示。但 `command.run` hook 的時間預算撐不撐得住**未驗證**，也會和即時改寫搶同一個佇列
- **C. 面板的「常犯錯誤」分頁**，按按鈕後由 herdr mod 用 `exec` 呼叫 agy。但 `exec` 能不能跑 60 秒以上**未驗證**，而且邏輯放在 herdr 的 JS 裡比較難測試

**決定：A**（2026-12-10）。兩個未驗證的風險都避開了。之後想改成 B 或 C 觸發，也只是換個地方呼叫同一支 script。之後再用 launchd 排程每週自動跑一次（見 §8.6）。

### D10. agy 用哪個 model

**決定：**
- 即時改寫：`gemini-4-hydrogen-low`，可以用 `userConfig.agyModel` 修改。
- 回顧分析：預設 `gemini-4-neon-high`。這個選擇來自 Gemini 的建議，還沒實測。

查證（2026-12-10，agy 1.5.26）：
- `agy models` 列出 Gemini 4 Neon、Carbon、Hydrogen 各自的 low 到 xhigh 版本，還有 Orchestrator、Claude Opus 5.5、Claude Sonnet 5.5。
- agy 設定檔寫的 `Gemini 3.8 Flash (Medium)` **不在**這份清單裡，而 JSON 輸出也沒有 model 欄位，所以不加 `--model` 時實際用了哪個 model 查不到。這是一定要固定 model 的原因。
- `agy usage --json` 顯示 Gemini 和 Claude 各有一個配額池，兩邊都有 5 小時和每週上限。回顧如果改用 `claude-sonnet-5-5-medium`，就會用 Claude 的池，不佔 Gemini 的配額。

同一句跑 3 次的速度：

| 組合 | agy 自己回報的時間 | thinking tokens |
|---|---|---|
| 不加 `--model`，加 `--effort low` | 6.7–7.4s | 440–490 |
| `gemini-4-hydrogen-low` | 6.0–6.2s | 181–398 |
| `gemini-4-neon-low` | 7.1–9.5s | 448–603 |

不加 `--model` 時的 thinking tokens 和 neon-low 很接近，所以預設**可能是 Neon**（推測，未驗證）。

品質比較：15 句測試句，不加 `--model` 和用 hydrogen-low 各跑一次。
- hydrogen-low 的中位數從 9.1 秒降到 7.4 秒，15 句全部成功。
- 11 句改寫結果相同或幾乎相同。
- hydrogen-low 有 2 句意思略微偏掉（#4 留下 `already … yesterday`、#11 從「根據設定檔決定」變成「用設定檔指定的」）。
- 不加 `--model` 時有 1 句刪掉了原文的內容（#1 少了 `when I run it`）。
- 中文說明的品質差不多。
- 結論：差距在這種小樣本的誤差範圍內，選比較快的 hydrogen-low。

### D11. 回顧結果存到多細

- **A. 每句一筆**（`review_item`）：記下每句犯了哪幾類錯，趨勢用 SQL 算
- **B. 每次回顧一筆**：只存統計數字和歸納出來的規律

**決定：A**（2026-12-10）。任何時間區間都能重算；改了分類清單之後，只要重新分析舊版本的那幾句。數字只是參考（§1），但留著每句的分類，報告才能舉出「你自己寫過的句子」當例子，這對學習最有用。

### D12. 面板放在哪裡

- **A. 和 Files、Changes 一樣當右上角的分頁**：複製 `sheet-tabs` 加一個按鈕，面板放進 `panel-body` stack
- **B. 獨立一欄，右上角加按鈕收合**：一樣要複製 `sheet-tabs`，但可以和 Files 同時看
- **C. 獨立一欄，用命令選單收合**：不用複製 `sheet-tabs`

**決定：A**（2026-12-11）。原本先做了 C，使用者想要和 Files、Changes 一樣的分頁。代價：和 Files、Changes 輪流顯示；`my-main` 和 `my-sheet-tabs` 都是自己的複本，不會跟著 herdr 更新，herdr 改版後可能要重新複製再套一次 patch。

### D13. Claude 用量顯示

面板最下方顯示 Claude 的 5 小時、每週用量（`session.measure` 的 `rateLimits`）。

- **A. claude-mod 寫 `usage.json`，面板讀檔顯示**：`session.measure` 的 `rateLimits` 有變動時，先寫暫存檔再 rename 成 `~/.local/share/sidebar-coach/usage.json`（暫存檔名帶 session id，同時多個 session 不會互相覆蓋）
- **B. 存進 `coach.db` 的 `usage` 表**：可以留歷史
- **C. herdr 用登入 token 直接呼叫 Anthropic 的 OAuth usage endpoint**：不需要 Claude Code 在跑

**決定：A**（2026-12-11）。用量是每個帳號一份，不是每個 session 一份，所以每次直接覆蓋、最後寫的人贏，不留歷史。拒絕 B：不需要歷史，還要多一張表和 `user_version` 的 schema 處理。拒絕 C：那個 endpoint 沒有公開文件、要自己處理登入憑證，而且隨時可能改。代價：只有 Claude Code 在跑時數字才會更新；過了重置時間的視窗，面板直接顯示 0%／已重置。

### D14. 每週用量的用完時間預估

`rateLimits` 只有 `kind`、`percentUsed`、`resetsAt`，沒有速率，所以面板自己算：週視窗從 `resetsAt − 7 天` 開始，用「已用 % ÷ 已過時間」直線推算何時到 100%。

- **A. 直線推算用完時間**：週那一列顯示「約週三 14:00 用完」或「照目前速度不會用完」
- **B. 在進度條上標出時間進度**：只看得出超前或落後，要自己算時間
- **C. A + B**：面板寬度不夠

**決定：A**（2026-12-11），只用在週（5h 視窗太短，不需要）；已用不到 1% 時顯示「剛重置」，不預估。代價：視窗剛開始時預估會跳動（`percentUsed` 每變動一整點才更新）；假設之後用量速度不變，包含晚上沒在用的時間。

## 7. Phase 2：herdr desktop mod

API 依據：`~/.config/herdr-app/AGENTS.md`（Mods、The `herdr` module）和 `herdr.d.ts`。

- `mod.json`：`{ "place": "right", "size": 360 }`。
- **面板放進 layout**（2026-12-11 實測）：herdr 內建的 layout（`main`）是唯讀的，每次啟動都會被換掉，**不會**自動放進新的 mod，重開 herdr 也一樣。要先 `herdr-app do layout.clone '{"name":"main","as":"my-main"}'` 複製成自己的 layout，herdr 才會照 `place: right` 把面板放在整個視窗最右邊（360px）。
- **做成右上角的分頁**（D12）：和 Files、Changes 放在同一個 `panel-body` stack 裡，block id 是 `coach`。右上角的按鈕寫死在 herdr 內建的 `sheet-tabs` 裡，只認 `files`、`changes`，所以要 `mod.clone` 成 `my-sheet-tabs`，套用 `herdr-mod/sheet-tabs-coach.patch` 加上 Coach 按鈕（圖示是 mod 裡的 `coach.svg`），再把 `my-main` 的 `tabs` block 改用 `my-sheet-tabs`。
- `main.js`：`class SidebarCoach extends View`
  - `init`：`if (checking()) return;` 之後，用 `cx.spawn` 跑一個迴圈：`await watchFolder(dataDir)` → `reload()` → `cx.notify()`。啟動時先讀一次。寫入時 `coach.db-wal` 會變動，所以監看整個資料夾就能收到通知。
    - 防止自己觸發自己：`-readonly` 讀取也會寫 `coach.db-shm`，讓 `watchFolder` 再次觸發，變成無限迴圈（已實測，§4.2 #5）。所以 `watchFolder` 回傳的路徑**全部**以 `-shm` 結尾時，直接忽略、繼續等下一次；有其他檔案（`coach.db-wal`、`coach.db`，或回傳資料夾本身）變動才讀取。這段判斷是純函式，和 `diff.js` 一起用 Node 測試。
    - 讀取之前再跑 `SELECT max(id) FROM log`，和上次一樣就不查、不重畫，省掉不必要的重畫。`log` 只會 INSERT，所以 `max(id)` 沒變就代表沒有新資料；手動 `DELETE`（§10）偵測不到，可以接受。
    - SQLite 官方的做法是 `PRAGMA data_version`，但它只能在**同一個連線**裡前後比較；面板每次都開一個新的 `sqlite3` 程序，所以用不了。`watchFolder` reject 時（例如資料夾不存在）改成 `cx.timer.every(5000)` polling，並用 `window()?.visible` 在視窗隱藏時暫停。
  - `reload`：`exec("sqlite3", ["-readonly", "-json", db, sql])`，回傳的是 `{ code, stdout, stderr }`，要讀 `.stdout`（實測）。最多取 200 筆，最新的在最前面。「目前專案」模式在 SQL 裡篩選（D4）。stdout 是空字串時當作沒有資料；資料庫還不存在時顯示空狀態。
  - `render`：
    - 標題列：`Sidebar Coach`、「目前專案 / 全部」切換按鈕（存在 `localStorage`）
    - 每一筆：專案名稱、時間（相對時間，例如「3 分鐘前」）、原文（`theme().muted`）、改寫（`theme().foreground`，改過的字用 `theme().accent` 標示）、中文說明（`theme().dim`）
    - `status: error` 的那筆：用 `theme().blocked` 顯示錯誤摘要
    - 沒有資料時：一行說明要怎麼開始使用
  - 用 `theme()` 的顏色，不寫死色碼
- 標出改過的字：`diff.js` 以單字為單位做 LCS diff，找出 `rewritten` 裡新加或改過的字。這是純函式，用 Node 跑幾個測試案例。
- 比對專案：從 `focused()?.cwd` 算出專案根目錄，規則見 D4。這段是純函式，和 `diff.js` 一起用 Node 測試：`~/code/x`、`~/code/x/sub`、`~/code` 本身、`~/code` 以外、`/a/foo` 對 `/a/foobar`。
- 驗證：每次修改後跑 `herdr-app check`，再到 app 裡實際試用。
- 發布：照 AGENTS.md 的 RECIPE.md 格式（What you see / How it behaves / Built from / Watch out / Done when）加上 `preview.png`，repo 加上 topic `herdr-mod`。RECIPE 要寫明這個 mod 會執行 `sqlite3`、會讀 `~/.local/share/sidebar-coach/`。

## 8. Phase 3：回顧分析

照 D8、D9、D11 的決定：用獨立 script 讀 `log`，把每句分類後存進 `review_item`，再產生一份繁體中文報告。Phase 1、2 的程式都不用改。

### 8.1 執行方式

```
node scripts/review.ts [--days 7] [--model gemini-4-neon-high] [--agy agy] [--db <path>]
```

- Node 24 可以直接執行 `.ts`（type stripping），不用另外 build。跳脫函式直接 import `claude-mod/hooks/sql.ts` 的那一個（`db.ts` 用到 `$`，Node 裡沒有，所以拆開），所以 `sql.ts` 只能用可以直接拿掉的 TS 語法（不能用 `enum`、`namespace`），import 也要寫 `.ts` 副檔名。已實測（§4.2 #7）。
- 讀寫 SQLite 的方式和 §3.3 一樣，都透過 `sqlite3` 指令。
- 報告印到 stdout，同時存到資料庫旁邊的 `reports/<YYYY-MM-DD>.md`（預設是 `~/.local/share/sidebar-coach/reports/`）。`--db` 是給測試用的，指到暫存資料庫。
- **時區**：`ts` 照樣存 UTC。`--days N` 的區間是 `[現在 − N 天, 現在)`，上一期是 `[現在 − 2N 天, 現在 − N 天)`。檔名和報告標題的日期都用本機時區（UTC+8）。

### 8.2 Schema 變更

```sql
CREATE TABLE IF NOT EXISTS review_item (
  log_id INTEGER PRIMARY KEY REFERENCES log(id),
  data   TEXT NOT NULL CHECK (json_valid(data))
);
PRAGMA user_version = 1;
```

`data` 的內容：

```json
{"types":["article","missing-auxiliary"],"taxonomy":1,"model":"gemini-4-neon-high","ts":"2026-12-17T08:00:00.000Z"}
```

| 欄位 | 說明 |
|---|---|
| `types` | 這句犯了哪幾類錯，值來自 D8 的分類清單，不重複。空陣列代表沒有錯 |
| `taxonomy` | 分類清單的版本。清單改了就加 1，舊版本的句子會被重新分析 |
| `model` | 分析時用的 model |
| `ts` | 分析的時間 |

寫入用 `INSERT OR REPLACE`，重跑時會直接覆蓋。

### 8.3 流程

1. **找出要分析的句子**：`log` 裡 `status = 'ok'` 的那些，條件是在 `review_item` 裡還沒有資料，或資料的 `taxonomy` 比目前版本舊。只看最近 `2 × --days` 天（本期加上上一期，§8.3 第 4 步要比較兩期），更早的不分析，避免第一次執行就把歷史全部送給 neon-high、用光配額。想分析更早的紀錄就把 `--days` 調大。
2. **不用 model 的情況**：`rewritten` 和 `original` 完全一樣時，直接存 `types: []`、`model: "none"`，不呼叫 agy。
3. **分批分類**：每批 50 句，送出 `[{id, original, rewritten}]`，agy 回傳 `[{id, types}]`。
   - 回傳裡不屬於這一批的 `id` 直接忽略。
   - 不在分類清單裡的 type 改成 `other`。
   - 有句子沒被回傳時，這句不寫入，下次執行再分析。
   - 整批失敗（exitCode ≠ 0、timeout、回傳不是 JSON）時，把錯誤印到 stderr，繼續下一批。
4. **統計**：用 SQL 算出最近 `--days` 天、各類錯誤各有幾句，也算出前一段同樣長度的期間，用來比較。單位是「句」（D8）。分母只算這段期間內已經有 `review_item` 的句子；還沒分析成功的不算進去，報告註明有幾句未分析。
5. **寫報告**：取前 3 類錯誤，每類附上最多 5 句自己寫過的「原文 → 改寫」，交給 agy 寫出說明和練習重點（§8.4）。agy 失敗時只輸出統計數字，報告最後註明「說明產生失敗」。

agy 的指令和 §4 相同，只是 `--model` 改用 `--model` 參數的值（預設 `gemini-4-neon-high`，D10），`--print-timeout 600s`。每批 50 句，一批接一批跑。實測一批要 267–285 秒（§4.2 #8），timeout 大約設成兩倍。一週約 400 句時，第一次執行（14 天）可能要跑一個多小時，之後只分析新的句子。

### 8.4 Prompt 和 schema

**分類**：

> You are an English writing teacher. For each item, compare `original` (written by a non-native developer) with `rewritten` (a native rewrite). List which error types the original contains, using only these types: <D8 的清單，含英文定義>. Count each type at most once per item. Ignore changes that are purely stylistic and not errors. Ignore capitalization and punctuation entirely. Output JSON only.

```json
{"type":"object","properties":{"items":{"type":"array","items":{"type":"object","properties":{"id":{"type":"integer"},"types":{"type":"array","items":{"type":"string"}}},"required":["id","types"],"additionalProperties":false}}},"required":["items"],"additionalProperties":false}
```

**報告**：

> You are an English writing teacher for a Taiwanese software engineer. For each error type below, using the learner's own sentences as examples, write in Traditional Chinese: a one-sentence rule, the most common wrong pattern in these examples, and a short tip to remember it. Finally pick ONE type as next week's focus and explain why. Output JSON only.

```json
{"type":"object","properties":{"sections":{"type":"array","items":{"type":"object","properties":{"type":{"type":"string"},"rule":{"type":"string"},"pattern":{"type":"string"},"tip":{"type":"string"}},"required":["type","rule","pattern","tip"],"additionalProperties":false}},"focus":{"type":"object","properties":{"type":{"type":"string"},"why":{"type":"string"}},"required":["type","why"],"additionalProperties":false}},"required":["sections","focus"],"additionalProperties":false}
```

### 8.5 報告格式

依照 §1，學習內容放前面，數字放最後，只當參考：

```markdown
# Sidebar Coach 回顧 2026-12-10 ～ 2026-12-17

## 下週練習重點：缺少助動詞
<why>

## 1. 缺少助動詞（12 句）
規則：<rule>
你常這樣寫：<pattern>
- it not work → it doesn't work
- …
記法：<tip>

## 2. …

---
參考：分析 380 句，其中 41% 有錯（上期 47%）
```

組 Markdown 的是純函式（輸入統計結果和 agy 回傳的物件，輸出字串），方便測試。

### 8.6 之後再做：自動排程

用 launchd（`~/Library/LaunchAgents/*.plist`，`StartCalendarInterval`）每週跑一次。等手動跑過幾次、prompt 調好之後再加。到時候要注意：launchd 的 PATH 很少，`node`、`agy` 都要寫絕對路徑。

### 8.7 測試（`node --test scripts/`）

- 找出要分析的句子：沒分析過的、`taxonomy` 舊版本的、`status = error` 的（要排除）、已經是最新版本的（要排除）、超過 `2 × --days` 天的（要排除）
- 時區：本機時間跨日、跨 UTC 日期時，句子落在正確的那一期
- agy 回傳的處理：`id` 不屬於這一批、type 不在清單裡、重複的 type、有句子沒被回傳、回傳不是 JSON
- `original` 和 `rewritten` 相同時不呼叫 agy
- 統計：一句犯 3 次冠詞只算 1 句；本期和上期的邊界；還沒分析的句子不算進分母
- 報告：沒有錯誤、少於 3 類、報告產生失敗時只有數字
- 端對端：暫存資料庫 + 假的 agy（一個印出固定 JSON 的 shell script，用 `--agy` 指定），跑兩次，第二次不會再呼叫分類

## 9. 驗收（照原始規格）

1. 在 herdr 的 pane 裡用 `claude` 送出 `i want you help me fix this bug it not work`，約 10 秒內右側面板出現改寫結果（實測的中位數約 7.4 秒），Claude 的回覆沒有變慢。
2. herdr sidebar 上 Claude 的狀態（working/idle/blocked）判斷正常；Claude 畫面上沒有 mod 畫出來的東西。
3. 把 `agyPath` 設成錯誤的路徑：Claude 照常運作，資料庫裡有 `status: "error"`（`ENOENT`）的那一筆，面板顯示這筆錯誤。
4. （Phase 3）在真實的 `coach.db` 執行 `node scripts/review.ts`：`review_item` 補上最近 14 天所有成功的句子（更早的不動），報告的例子都是自己寫過的句子；馬上再跑一次，不會再呼叫分類。

## 10. 不做的事

- 不替換或修改使用者送出的 prompt
- 不在 Claude Code 畫面上畫任何東西（status line、toast、pane、band 都不用）
- 不支援 Windows（依賴 `/usr/bin/sqlite3` 和 POSIX 路徑）
- 不自動刪除舊資料；需要時手動 `DELETE`
- Phase 1、2 不做回顧分析（D8、D9）；回顧在 Phase 3 用獨立 script 做
- Phase 3 先不自動排程（§8.6），也不在面板或 `/english` 顯示報告，報告就是一個 Markdown 檔
- 不做練習題或間隔複習：報告只講規則和自己的例子，先看這樣夠不夠
