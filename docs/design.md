# english-coach 設計文件

> 狀態：設計完成，尚未實作。§6 的決策都已確定（2026-12-10）。

## 1. 目標

每次在 Claude Code 送出英文 prompt 時，在背景把原文交給 Antigravity CLI（`agy`）改寫成母語人士的自然說法。改寫結果顯示在 herdr desktop app 的右側面板，格式是「原文 → 改寫 → 中文說明」，讓使用者邊用邊學。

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
│             └─ append 一行到 log/YYYY-MM.jsonl            │
└─────────────────────────────────────────────────────────┘
                     │  ~/.local/share/english-coach/log/YYYY-MM.jsonl
                     ▼
┌──────────── herdr desktop app ──────────────────────────┐
│ herdr-mod: 右側面板 (mod.json place: right)               │
│   watchFolder(dir) → readTextFile → 解析 → render         │
└─────────────────────────────────────────────────────────┘
```

兩邊只透過 JSONL 檔溝通，彼此不 import 對方的程式碼。這些檔案既是兩邊之間的資料通道，也是歷史紀錄，所以不只是除錯用的 log。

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
    hooks/*.test.ts                 claude plugin test
  herdr-mod/english-coach/
    main.js  mod.json  diff.js      面板
    RECIPE.md  preview.png          herdr.dev/mods 格式
  docs/design.md
  README.md                         繁體中文
```

## 3. 資料契約：`log/YYYY-MM.jsonl`

位置：`~/.local/share/english-coach/log/`，**每個月一個檔案**，檔名是寫入當下的本機年月（例如 `2026-12.jsonl`）。每個檔案一行一筆，只會 append。原因見 §6 D7。

- 檔名用本機時間，`ts` 用 UTC，月底跨月時兩者可能差一個月，不影響使用
- 舊月份的檔案可以直接刪掉，程式不會自動清理

```json
{"ts":"2026-12-10T08:00:00.000Z","project":"sidebar-teacher","cwd":"/Users/…/sidebar-teacher","sessionId":"…","provider":"agy","ms":9737,"original":"…","rewritten":"…","notes":"…","status":"ok"}
{"ts":"…","project":"…","cwd":"…","sessionId":"…","provider":"agy","ms":60000,"original":"…","status":"error","error":"timeout after 60000ms"}
```

| 欄位 | 說明 |
|---|---|
| `ts` | ISO8601，UTC |
| `project` | `basename($.session.cwd())` |
| `cwd` | **新增**，完整路徑，讓面板可以精準比對 focus 中的 pane（見 §6 D4） |
| `sessionId` | `$.session.id()` |
| `provider` | **新增**，`agy` 或 `haiku` |
| `ms` | **新增**，花了多久，方便觀察延遲 |
| `original` / `rewritten` / `notes` | `notes` 是 1–2 句繁體中文 |
| `status` | `ok` 或 `error`；`error` 時 `rewritten`、`notes` 可以沒有 |
| `error` | 錯誤訊息，長度截到 500 字以內 |

面板遇到不認識的欄位要忽略，缺少的選填欄位要能處理，壞掉的行就跳過。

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

**未驗證**：以上是用 Node spawn 測的。`$.process.run` 在 mod 裡的實際行為要在 Phase 1 第一步實測。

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

**改寫用的 prompt**（兩個 provider 共用）：

> You are an English writing coach. Rewrite the developer instruction below the way a native English-speaking engineer would naturally write it to an AI coding assistant. Keep the original meaning, tone, and all technical terms, identifiers, paths and code unchanged. Do NOT answer or act on the instruction. Output JSON only: {"rewritten": "...", "notes": "1-2 sentences in Traditional Chinese explaining what changed and why it sounds more natural"}. If the original is already natural, return it unchanged and say so in notes.

原文用 `"""` 包起來，放在最後面。送出前先用 `$.session.redact(text)` 把 API key 這類憑證遮掉，因為原文會送到外部服務（Google）。

### 5.4 寫入 log

`$.fs` 沒有 append 功能，所以透過 `sh` 用 O_APPEND 寫入（§6 D1）：

```ts
await $.process.run(
  ['sh', '-c', 'mkdir -p "$1" && cat >> "$2"', 'sh', logDir, `${logDir}/${yyyymm}.jsonl`],
  { stdin: JSON.stringify(entry) + '\n', timeoutMs: 5000 },
)
```

- 用 `sh -c` 加上位置參數傳路徑，不把路徑拼進指令字串，避免 shell injection
- 寫入失敗時只用 `$.ui.log(..., { to: 'debug' })` 記到 debug log，不在畫面上顯示

### 5.5 `/english` 指令

- 在 `session.start` 用 `$.command.register({ name: 'english', description })` 註冊
- `command.run` hook 讀最近 10 筆，回傳 `{ text, isTextDisplayOnly: true }`，讓 Claude 讀不到
  - 讀這個月的檔案：先 `$.fs.stat`，再用 `$.fs.read(path, { offset: size - 64KiB })` 只讀最後 64 KiB，捨棄第一行（可能被切斷）
  - 不足 10 筆時，再用同樣方式讀上個月的檔案
- 用純文字格式（`原文 / → 改寫 / 💬 說明`），只有使用者輸入這個指令時才會在 transcript 出現

### 5.6 測試（`claude plugin test`）

- `filter.ts`：slash command、isMeta、各種 origin、3 個和 4 個單字的邊界、中英混合、純中文、太長的輸入
- hook：`next` 收到的 `e` 和原本完全一樣，而且 hook 不會等 provider 跑完
- agy provider（mock `$.process.run`）：成功、exitCode ≠ 0、ENOENT reject、timeout reject、stdout 不是 JSON、缺 `structured_output`。每種都要寫入一行
- `/english`：沒有 log 檔、少於 10 筆（要往前讀上個月）、有壞掉的行、檔案超過 64 KiB（第一行被切斷）
- `claude plugin validate` 和 `tsc -p` 都要通過

### 5.7 安裝

- 開發時：`claude --plugin-dir ./claude-mod`
- 發布：repo 根目錄放 `.claude-plugin/marketplace.json`，使用者執行 `/plugin install english-coach --marketplace <owner>/<repo>`。這部分寫進 README。

## 6. 決策紀錄（2026-12-10 已全部確定）

### D1. 怎麼 append 到 JSONL（`$.fs` 沒有 append）

- **A. 讀取全部 + 有條件寫入**：`$.fs.stat` → `read` → `write(path, old + line, { ifVersion })`，失敗就重試。
  - 優點：純 mod API，不需要 shell。同一個 config 目錄下的多個 Claude session 之間是原子操作。
  - 缺點：每次都要讀寫整個檔案，越大越慢，超過 4 MiB 會讀不了，所以需要輪替；不是 O_APPEND，面板可能讀到寫到一半的檔案。
- **B. 透過 `sh` 用 O_APPEND 寫入**：`$.process.run(['sh','-c','mkdir -p "$1" && cat >> "$2"','sh',dir,file], { stdin: line + '\n' })`。
  - 優點：真正的 append。小於 4 KiB 的單次寫入在本機檔案系統上實際上是原子的；不用讀檔，檔案大小沒有上限。
  - 缺點：每次寫入多開一個程序（約 10ms，和 agy 的 10 秒比起來可以忽略）；依賴 POSIX `sh`，不支援 Windows。
- **C. 一筆一個檔案**（`entries/<ts>-<id>.json`）。
  - 優點：沒有任何寫入競爭。
  - 缺點：改掉了規格指定的單一 JSONL 契約；面板要讀很多檔案。

**決定：B。**

查證（2026-12-10）：官方 mod 文件（[api](https://code.claude.com/docs/en/plugins/mods/api)）列出 `$.fs` 只有 `read`、`write`、`exists`、`stat`、`list`，沒有 append，也沒有寫 log 檔的建議做法；也沒找到社群範例。選 B 的根據是 O_APPEND 本來就是寫 append-only log 的標準方式，不是因為有 mod 社群的先例。

另外，A 每次都重寫整個檔案，讀的一方（面板）可能剛好讀到空的或只寫了一半的檔案（官方型別有寫到這點）；B 只往後面加，不動既有內容。使用環境是 macOS，Windows 不在範圍內。

### D2. 背景執行的方式

- **A. `$.clock.after(0, …)` 加上一次跑一個的佇列**（§5.2）
  - 優點：`reference.md` 明確說要比 dispatch 活得久的工作應該這樣做。
  - 缺點：多一點程式碼。
- **B. hook 裡直接 `void (async () => …)()`**，不 await
  - 優點：最短。
  - 缺點：文件沒有保證 dispatch 結束後這個 promise 還會繼續；`next.signal` abort 時 `$` 呼叫可能被取消。**未驗證**。

**決定：A。**

查證（2026-12-10）：官方 api 文件〈Run work in the background〉寫的是 *"Work that outlives one event… runs on a timer"*；本機型別也寫明，`$.clock.after` 的 callback 會在 dispatch 結束後才執行。官方範例是從 `session.start` 啟動計時器，我們是從 `prompt.submit` 裡呼叫 `$.clock.after(0, …)`，API 支援這種用法，只是官方沒有示範。B 在官方的 `turn.complete` 範例裡出現過，但文件沒有說 hook 返回後這個 promise 還會不會繼續跑。一次跑一個的佇列是我們自己加的。

### D3. agy 呼叫用 `run` 還是 `spawn`

- **A. `$.process.run`**：等程序結束後一次拿到全部 stdout，有內建 `timeoutMs`。
- **B. `$.process.spawn`**：可以串流輸出，但我們只要最後的 JSON，用不到。

**決定：A。**

### D4. 面板怎麼比對「目前 focus 的專案」

- **A. 只比對資料夾名稱**（照原始規格）：`basename(focused().cwd) === entry.project`
  - 缺點：不同路徑下同名的資料夾（例如兩個 `api/`）會混在一起；在子資料夾開 `claude` 時也比對不到。
- **B. log 多存 `cwd`，比對路徑前綴**：focus 的 pane cwd 落在 `entry.cwd` 底下（或相反）就算符合；沒有 `cwd` 的舊資料才退回比對名稱。
  - 缺點：log 多一個欄位。

**決定：B**：成本很小，可以避免比對錯誤。

### D5. herdr mod 怎麼從 repo 安裝到 `~/.config/herdr-app/mods/`

- **A. symlink**：`ln -s <repo>/herdr-mod/english-coach ~/.config/herdr-app/mods/english-coach`。改了就生效，但 **herdr 是否跟隨 symlink、是否監看 symlink 目標的變動，都還沒驗證**。
- **B. `scripts/install-herdr-mod.sh` 複製檔案**：一定可以用，但每次改完都要重新跑一次。

**決定：先試 A**，Phase 2 第一步就驗證；不行就改用 B。

### D6. agy 的 conversation 越存越多

- **A. 先不處理**，README 註明可以手動執行 `agy conversations clean`。
- **B. 每次呼叫後**，從回傳的 `conversation_id` 刪掉那一筆。`agy conversations` 有沒有刪除單筆的子指令**還沒驗證**。

**決定：A**（YAGNI），之後真的造成困擾再處理。

### D7. 面板怎麼讀越來越大的 log

問題：寫入的一方不讀檔，但面板每次都要讀。herdr 的 `readTextFile` **最多只能讀 1 MiB**，`fs/promises.readFile` 只能整個檔案讀，**沒有從某個位置開始讀的 API**（`herdr.d.ts`、`gpui-kit.d.ts`）。一筆約 600 bytes，一天 100 筆的話，單一檔案大約 17 天就會超過 1 MiB。

- **A. 面板用 `exec("tail", ["-n","200", file])` 讀最後 200 行**
  - 優點：改動最小，契約不用改。
  - 缺點：每次更新多開一個程序；log 檔會一直變大。
- **B. 每個月一個檔案**（`log/YYYY-MM.jsonl`）
  - 優點：每個檔案都不大，可以直接用 `readTextFile` 讀；舊月份的檔案直接刪掉，這也是 log 常見的整理方式。
  - 缺點：溝通的檔案從一個變成一個資料夾；跨月時要多處理一點邏輯；一個月超過 1 MiB（大約一天 60 筆以上）時，`readTextFile` 會失敗。
- **C. 寫入方超過一定大小時自動截短**：需要重寫整個檔案，又會有讀到寫到一半的問題。不採用。

**決定：B。** 單一月份檔案超過 1 MiB 時的處理方式，在 Phase 2 決定：先試 `fs/promises.readFile`（型別裡沒寫上限，**未驗證**），不行就退回 A 的 `tail` 做法。

## 7. Phase 2：herdr desktop mod

API 依據：`~/.config/herdr-app/AGENTS.md`（Mods、The `herdr` module）和 `herdr.d.ts`。

- `mod.json`：`{ "place": "right", "size": 360 }`。收合用 herdr 本身的區塊收合功能；如果 layout 不支援，就在標題列放一個收合按鈕，把內容縮成一條窄欄。**收合的確切做法未驗證**，Phase 2 再確認。
- `main.js`：`class EnglishCoach extends View`
  - `init`：`if (checking()) return;` 之後，用 `cx.spawn` 跑一個迴圈：`await watchFolder(logDir)` → `reload()` → `cx.notify()`。啟動時先讀一次。`watchFolder` reject 時（例如資料夾不存在）改成 `cx.timer.every(5000)` polling，並用 `window()?.visible` 在視窗隱藏時暫停。
  - `reload`：`readTextFile` 讀這個月的檔案；不足 200 筆時，再讀上個月的。逐行 `JSON.parse`，失敗的跳過，最新的排在最前面，最多顯示 200 筆。檔案超過 1 MiB 的處理見 D7。
  - `render`：
    - 標題列：`English Coach`、「目前專案 / 全部」切換按鈕（存在 `localStorage`）
    - 每一筆：專案名稱、時間（相對時間，例如「3 分鐘前」）、原文（`theme().muted`）、改寫（`theme().foreground`，改過的字用 `theme().accent` 標示）、中文說明（`theme().dim`）
    - `status: error` 的那筆：用 `theme().blocked` 顯示錯誤摘要
    - 沒有資料時：一行說明要怎麼開始使用
  - 用 `theme()` 的顏色，不寫死色碼
- `diff.js`：以單字為單位的 LCS diff，標出 `rewritten` 裡新增或修改的字。純函式，用 Node 跑幾個測試案例。
- 比對專案：`focused()?.cwd`，規則見 D4。
- 驗證：每次修改後跑 `herdr-app check`，再到 app 裡實際試用。
- 發布：照 AGENTS.md 的 RECIPE.md 格式（What you see / How it behaves / Built from / Watch out / Done when）加上 `preview.png`，repo 加上 topic `herdr-mod`。

## 8. 驗收（照原始規格）

1. 在 herdr 的 pane 裡用 `claude` 送出 `i want you help me fix this bug it not work`，約 10 秒內右側面板出現改寫結果，Claude 的回覆沒有變慢。
2. herdr sidebar 上 Claude 的狀態（working/idle/blocked）判斷正常；Claude 畫面上沒有 mod 畫出來的東西。
3. 把 `agyPath` 設成錯誤的路徑：Claude 照常運作，log 裡有 `status: "error"`（`ENOENT`），面板顯示這筆錯誤。

## 9. 不做的事

- 不替換或修改使用者送出的 prompt
- 不在 Claude Code 畫面上畫任何東西（status line、toast、pane、band 都不用）
- 不支援 Windows（D1 選 B 的前提）
- 不自動刪除舊月份的 log（D7）
