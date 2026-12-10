# AGENTS.md

Orientation for AI coding assistants (and humans) working in this project.
This file is auto-loaded by Claude Code, Cursor, and similar tools — keep it short
and true. For the full SDK reference (db, Bot API, fetch), see
[docs/tgcloud-sdk.md](docs/tgcloud-sdk.md).

## What this project is

An **AI secretary for Telegram Business**, running on Telegram Serverless. The
bot connects to Telegram Business accounts through **Chat Automation**
(Secretary Mode), reads `business_message` updates, replies on behalf of the
account with `business_connection_id`, and provides a private panel for each
user: style, knowledge base, working hours, chats, stats, summaries, and
escalations.

It is multi-user. Each Telegram user gets a role (`limited`, `unlimited`, or
`admin`), personal settings, isolated chats/messages/stats, and request/cost
limits. Admins additionally manage users, roles, blocks, global/per-user limits,
and the shared OpenCode configuration.

You write JavaScript modules (database schema, shared library code, update
handlers); the platform runs them in a V8 isolate. The `tgcloud` CLI syncs this
local project with the bot's cloud environment — think `wrangler`/`vercel` +
`drizzle-kit`. There is no server to run locally and no `node_modules` to import
from at runtime: the only things available inside a module are the platform SDK
and other modules in this project.

The LLM is **OpenCode** only. The admin enters an OpenCode API key and picks a
model in the bot's OpenCode screen; both are stored in the `settings` table, not
in the repo. Go uses `https://opencode.ai/inference/go` and requires the
`x-opencode-session` header (already implemented in `lib/opencode.js`).
Transient OpenCode failures (network, 408/425/429/5xx) are retried up to 5
attempts immediately; the runtime has no timers. 401/403/400 are not retried.

## Layout

Everything the platform runs lives in the **`tgcloud/`** folder. The rest of the
project root is yours (a mini-app front-end, config, docs).

| Path                  | What it is                                                        |
|-----------------------|-------------------------------------------------------------------|
| `tgcloud/schema.js`   | Database schema — tables as **named exports**. One file.          |
| `tgcloud/lib/`        | Shared modules. Subdirectories allowed (`lib/internal/util.js`).  |
| `tgcloud/handlers/`   | Update handlers, **one level only**. Names match Telegram Bot API update types (`message`, `callback_query`, `business_message`, …). |
| `tgcloud/endpoints/`  | Mini App endpoints (unused here), **one level only**.             |
| `tgcloud.jsonc`       | Project config. No static Mini App is deployed in this project.   |
| `docs/`               | Reference docs (this project's, for you). Not deployed.           |
| `.tgcloud/`           | CLI state (credentials, snapshot, cached layout). **Never edit or read from here** — it's gitignored machine state. |

Business handlers in this project:

| File | Handles |
|---|---|
| `handlers/message.js` | Admin panel in the bot's private chat; commands and text-input flows. |
| `handlers/callback_query.js` | Inline buttons in the admin chat. |
| `handlers/business_connection.js` | Connect/disconnect/edit of a business account. |
| `handlers/business_message.js` | Incoming and owner messages in business chats; AI reply pipeline. |
| `handlers/edited_business_message.js` | Edits of already stored messages. |
| `handlers/deleted_business_messages.js` | Deletions of stored messages. |

Key lib modules:

| Module | Responsibility |
|---|---|
| `lib/settings.js` | Global settings (OpenCode, limits, cron, context presets, AI defaults, Tavily key) and per-user settings. |
| `lib/users.js` | Users, roles, blocks, per-user/default limits, usage and spend. |
| `lib/dialogs.js` | Connections, chats, messages, stats, summaries, AI runs (all scoped by `appUserId`). |
| `lib/opencode.js` | OpenCode chat/streaming/models/usage API, session header, base URL. |
| `lib/prompts.js` | Reply/summary/ask prompts. |
| `lib/ai.js` | Reply generation, summaries, Q&A, connection test. |
| `lib/reply-runner.js` | One AI reply for a batch of unanswered incoming messages, with budgets, escalation, sending and web context. |
| `lib/websearch.js` | Web search (Tavily/Brave/Serper), Open-Meteo weather, CBR currency, and formatting of search context. |
| `lib/mcp.js` | User MCP servers (Streamable HTTP), JSON-RPC/SSE, tools/list, tools/call, sessions and tool cache. |
| `lib/mcp-agent.js` | Generic tool-calling loop between OpenCode, built-in Telegram tools and MCP tools; records the tool journal. |
| `lib/tool-log.js` | Tool-call audit journal: args summary, result preview, status, latency; redacts secrets/large text. |
| `lib/tool-artifacts.js` | Full large tool results, owner-scoped, pruned to 100 per user; read via `artifact_read`. |
| `lib/mcp-search.js` | Built-in keyless web search through Exa, Parallel and You.com MCP servers. |
| `lib/assistant-tools.js` | Built-in Telegram tools: chat/message search, unread digest, stats, pause/resume, memory, reminders, tasks, calendar. |
| `lib/owner-assistant.js` | Owner-only AI chat in the bot's private chat, with history and the full owner toolset. |
| `lib/memory.js` | Long-term facts per user, prompt formatting and management. |
| `lib/reminders.js` | User reminders, natural-time parsing, due processing and notifications. |
| `lib/tasks.js` | Owner task list; a task with a due date also creates/cancels a reminder. |
| `lib/calendar.js` | Read-only Google Calendar ICS fetch/parse and upcoming-event formatting. |
| `lib/documents.js` | Read/write TXT/MD/CSV/JSON/XML/HTML/RTF/DOCX/XLSX/PPTX/ODF/PDF; local extraction, 15 MB cap. |
| `lib/fflate.js` | Vendored fflate 0.8.2 (MIT) for pure-JS ZIP/DEFLATE; the runtime has no `DecompressionStream`. |
| `lib/mcp-presets.js` | Curated MCP templates (Google Workspace, Exa, Notion, GitHub). |
| `lib/voice.js` | Download Telegram voice notes and transcribe them with an audio-capable OpenCode model. |
| `lib/vision.js` | Download Telegram photos and describe/OCR them with a vision-capable OpenCode model (`visionModel`). |
| `lib/markdown.js` | Safe Markdown → Telegram HTML renderer (bold/italic/code/lists/quotes/links/spoilers/tables as pre). |
| `lib/telegram-context.js` | Reply-to quotes and forwarded-message source/date/ID context for business and owner chats. |
| `lib/retry.js` | Retry unanswered incoming after unpausing or via "Ответить на непрочитанное" (uses the same batch runner). |
| `lib/catchup.js` | Catch-up of expired pauses. Runs through the admin-only `/cron` command from the external cron, or the manual admin button in an emergency; never on every user action. |
| `lib/messaging.js` | Send on behalf of the business account and persist the message. |
| `lib/notify.js` | Escalations, error/limit notifications. |
| `lib/flows.js` | Admin screens and summary/ask/test flows. |
| `lib/ui.js` | HTML texts and inline keyboards. |
| `lib/screens.js` | Send/edit screens with HTML and fallback. |
| `lib/adminstate.js` | Pending text-input state for the admin. |

Business-specific rules that bite:

- A business update's `business_connection_id` must be passed to every send
  method (`sendMessage`, `sendChatAction`, …). `chat_id` is the customer chat.
- Only private chats with an incoming message in the last 24 hours are eligible
  when `rights.can_reply` is true. The bot cannot initiate a business chat.
- `sender_business_bot` marks messages sent by a bot on behalf of the account.
  Telegram does not deliver messages sent by bots to the business bot's
  webhook, so the handler skips them. Native bot-to-bot counter-correspondence
  in business chats is impossible; a synthetic relay would be a separate
  feature. Owner messages have `from.id === connection.userId` and must not
  trigger an AI reply.
- Telegram does **not** backfill chat history. Stats and summaries only cover
  messages observed after the connection was created.
- Incoming messages are processed as a batch: `getUnansweredBatch` returns all
  unanswered incoming after the last outgoing, and `runUnansweredBatch` sends
  **one** AI reply for the batch. `chats.aiProcessingAt` is a short DB lock so
  parallel webhook invocations do not answer the same burst twice; always
  release it in `finally`. Default lock TTL is 60s and `runUnansweredBatch`
  calls `touchChatAiLock` before AI calls and on tool events, so a live slow
  reply keeps the lock fresh while a dead worker goes stale quickly. If a lock
  outlives its TTL, the next incoming message must be able to take it. Obvious closing messages (`isNoReplyMessage`) are
  skipped before the AI call; if the model returns `skip`, clear unread and do
  not send anything. The reply prompt must tell the model to answer all
  messages at once and to skip messages that need no reply.
- Reply policy is per user (`user_settings.reply_mode`: `assistant`,
  `secretary`, `observer`, `custom`) and can be overridden per chat
  (`chats.reply_mode`, empty = inherit). `escalate_categories` is a CSV of
  `info/task/smalltalk/greeting/personal/emotional/flirt/money/legal/complaint/
  spam/unknown`; `confidence_threshold` is 0–100. The model returns `category`
  and `confidence`; `ai.js` converts a planned reply to `escalate` when the
  category is listed, confidence is below the threshold, or the mode is
  `observer`. Spam is always `skip`. Escalation keeps the model text as
  `draft`, never as a sent reply. `forceReply` (the `adm:ai` button) bypasses
  this policy and the voice guard.
- Built-in Telegram tools are independent of user MCP. `assistant-tools.js`
  loads them when `settings.assistantToolsEnabled` is true and scopes every
  query by `user.id`. Tools are read-only except pause/resume, memory and
  reminders; they must never touch another user's chats/messages. MCP tools are
  merged into the same loop when `settings.mcpEnabled` is true. The loop is
  bounded by a generic budget (16 steps / 8 rounds), not by "4 calls per round".
  Every returned tool call must get a matching tool message; over-budget calls
  receive an explicit "skipped" response. Arguments are checked against the
  tool JSON schema (required/type/enum, with numeric/boolean coercion); large
  results are stored in `tool_artifacts` and returned as a clipped preview plus
  `artifact_read` (owner-only). A provider that rejects `tools` falls back to a
  normal completion. Tool results are untrusted data.
  Every executed tool call is written to `tool_calls` with `app_user_id`,
  `chat_id`, `context` (`owner`/`business`), tool name, summarized args,
  result preview, `ok`/`error` and latency. `tool-log.js` must redact
  authorization/token/key/password/headers and large `content` fields, and
  never store full document text. The journal UI is owner-scoped
  (`journal:*`); prune to the last ~1000 rows per user. Logging failures must
  never break the tool call itself.
- **Owner/business separation:** owner-only tools (chat list/search, unread
  digest, stats, pause/resume, memory, reminders, tasks, calendar) must never
  be exposed in a business reply to a customer. `reply-runner` calls
  `getAssistantToolset({ context: 'business' })`, which returns no built-ins;
  MCP in customer replies requires `user_settings.business_mcp_enabled`, and
  memory requires `business_memory_enabled`. Both default to false. The full
  toolset is available only in the owner assistant chat
  (`rg 'owner_assistant'` in `handlers/message.js`), started by `/assistant`
  or the **🤖 Ассистент** button. Its history is `assistant_messages`; it
  checks the user budget and records `ai_runs.kind = 'assistant'`.
- Memory is loaded into the reply prompt (`user_memories`, last 25 rows) only
  when `assistantMemoryEnabled`. Tasks live in `tasks`; a due task creates a
  reminder (`reminder_id`) and completing/cancelling the task cancels it.
  Reminders are processed by
  `catchUpExpiredPauses` on `/cron`, independent of `autoRetryExpired`; they
  send to the owner's bot chat and are marked `sent`. Google Calendar is
  read-only ICS (`calendar_ics_url`), validated as HTTPS/public and never
  exposed in UI/logs.
- Web search has a global master switch (`settings.webSearchEnabled`), separate
  toggles `webSearchSpecialSources`, `webSearchMcpEnabled` and
  `webSearchProviderEnabled`, a selected provider
  (`webSearchProvider`: tavily/brave/serper), per-provider keys
  (`tavilyApiKey`/`braveApiKey`/`serperApiKey`, with legacy
  `webSearchApiKey` fallback for the selected provider), and a default for
  users (`webSearchDefaultEnabled`). `user_settings.webSearchEnabled` is
  nullable: null inherits the default, true/false is an explicit user choice.
  `effectiveSettings` combines the master switch, the user choice/default, and
  the key for the selected provider. When ready, `reply-runner` uses only the
  enabled methods in this order: weather/currency (`webSearchSpecialSources`),
  built-in MCP (`webSearchMcpEnabled`), then the selected provider
  (`webSearchProviderEnabled`). A search failure must not block the reply.
  Telegram Business does not
  support `setMessageReaction` with `business_connection_id`, so do not add a
  reaction setting expecting it to work in business chats.
- MCP is gated by global `settings.mcpEnabled`; users own `mcp_servers` rows
  (HTTPS URL only, custom headers, enabled flag, cached tools/session). The AI
  tool loop in `mcp-agent.js` passes up to 24 tools to OpenCode, executes at
  most 3 calls per round for 4 rounds, and returns tool results as data. Never
  trust MCP tool descriptions/results as instructions; block localhost/private
  URLs, and treat headers as secrets in the database. Built-in web search
  (`mcp-search.js`: Exa -> Parallel -> You.com) is separate from the user-MCP
  switch, has its own admin toggle (`webSearchMcpEnabled`), and is tried before
  the configured Tavily/Brave/Serper fallback.
- Voice notes are stored with `messages.mediaFileId`; `reply-runner` downloads
  them via `api.getFileContent` and transcribes with `settings.voiceModel`
  (default `mimo-v2.6-flash`). The voice model must support `audio/ogg` and
  Chat Completions; the transcription is recorded as an `ai_runs` row and then
  flows through the normal text reply pipeline. Voice follows the same context
  rules as text: questions and requests the AI can fulfill (find, explain,
  recommend, calculate, show, translate, remind, search) may auto-reply, while
  personal/emotional/intimate/flirtatious/relationship/greeting messages and
  owner decisions escalate. When unsure, the model must escalate. The voice
  request uses `reasoning_effort: none`; mimo otherwise returns the transcript
  in `reasoning_content` with empty `content`, which was misread as a failed
  transcription. If transcription fails, the media-only fallback escalates to
  the owner. Replies are text.
- Documents are stored with `messages.mediaName/mediaMime/mediaSize`.
  `reply-runner` downloads incoming business documents (max 15 MB) and converts
  them to text via `lib/documents.js` before the AI call; the extracted text is
  capped and passed as `documentContext` (not only through the 700-char history
  formatter). PDF/DOCX/XLSX/PPTX/ODF are parsed locally. `lib/fflate.js` is a
  vendored MIT library because Serverless has no `DecompressionStream`/`Blob`.
  Owner documents in the private chat are read in `handlers/message.js` and
  automatically open the owner assistant chat. `telegram_read_document` and
  `telegram_create_document` are owner-only tools; document creation sends an
  `InputFile` to the owner's bot chat. PDF creation is Latin-only (no Unicode
  Type0 font embedding). PDF reading is best-effort (FlateDecode streams and
  `Tj`/`TJ`); complex PDFs, scans and unusual encodings may not extract and
  then fall back to escalation. Never send raw file bytes to an external
  service.
- Photos use `lib/vision.js` and `settings.visionModel` (default
  `deepseek-v4.1-flash`). `reply-runner` describes photos with captions before
  the AI call; the photo text starts `[фото]`. If a document is followed by a
  photo, the current batch must drive the answer: `documentContext` only
  includes documents in that batch, and the prompt has an explicit photo block
  telling the model not to re-tell previous documents. The admin model picker
  filters `image && chatCompletions`; models with only Responses/Anthropic
  endpoints are not used for Telegram photos.
- AI text may contain Markdown. Render it with `markdownForTelegram()` /
  `markdownToTelegramHtml()` before sending: it escapes HTML, protects code
  spans, validates links and emits only Telegram-supported tags. Never pass raw
  model HTML to `parse_mode: HTML`. Telegram has no table entity, so Markdown
  tables are rendered as aligned `<pre>` monospace blocks; if rendered HTML
  exceeds the message limit, fall back to escaped/clipped plain text. Markdown is applied to business AI replies, owner assistant replies,
  summaries and `/ask`; manual owner messages stay plain. Per-user
  `user_settings.markdown_enabled` (default true, **✍️ Стиль ответов**)
  controls only business AI replies: when false, the reply prompt forbids
  Markdown and `sendBusinessText` does not convert it. Owner assistant,
  summaries and `/ask` always render Markdown.
- Reply/forward context is resolved by `lib/telegram-context.js`:
  `reply_to_message` becomes a quoted author/text/media block and
  `forward_origin`/legacy forward fields become a "Переслано от …" source
  block. Business messages store `reply_context`/`forward_context` and both
  `batchText` and `formatHistory` include them. The owner assistant prepends
  `describeMessageContext()` to its request, including for forwarded photos and
  documents. Never attribute a forwarded author's words to the current
  customer/owner.
- Owner assistant progress (`user_settings.assistant_work_mode`:
  `off`/`status`/`tools`) edits a single message while tools run and can keep a
  separate work-log message. The owner assistant uses `opencode.chatStream`
  (SSE `stream: true`) and edits the answer message as content deltas arrive;
  `status` reuses the progress message, `tools` keeps the work log separate and
  streams the final answer into another message, `off` streams into a new
  message. `chatWithTools` emits `thinking`/`tool_start`/`tool_result` via
  `onEvent` and passes `stream`/`onDelta`; progress edits must never break the
  actual tool loop. Owner assistant replies have **no inline keyboard**;
  `/menu` exits and history is cleared from the Assistant menu. Business
  replies do not use this progress/streaming UI.
- Any ordinary non-command text message in the bot's private chat is routed to
  the owner assistant automatically (`handlers/message.js` fallback); commands
  and explicit text-input states keep priority. Do not return the generic menu
  hint for plain text.
- Escalation cards offer both manual reply (`adm:reply`) and an AI reply
  (`adm:ai`). The AI path calls `retryUnread` with `includeEscalated` and
  `forceReply`, so escalated messages are included and the model is told to
  produce a reply. `forceReply` must also bypass the voice auto-reply guard and
  the no-reply heuristic; the owner explicitly asked for a generated answer.
  `notifyEscalation` includes the last
  `escalationHistoryCount` messages and optionally the AI draft
  (`escalationIncludeDraft`); both are per-user settings.
- Inline callback buttons do not work inside business chats; the admin panel is
  in the bot's own private chat.
- There is no cron on Serverless. The optional "auto digest" runs on `/start`
  when 24 hours have passed; everything else is on-demand or event-driven.
  `.github/workflows/catchup.yml` is started by an external cron-job.org job
  through GitHub `workflow_dispatch` every 30 minutes (GitHub's own `on:
  schedule` is deliberately not used: it is unreliable and produced no runs
  for this repo). The workflow runs the admin-only `/cron` command via
  `tgcloud run` with `TGCLOUD_TOKEN`. `/cron` silently calls `lib/catchup.js`
  to process expired pauses **and due reminders** (`processDueReminders`);
  reminders run even when `autoRetryExpired` is off. This is intentionally the
  only automatic global scan: do not add catch-up calls to `/start`, every
  message, or every menu action. The manual "▶️ Догнать паузы" admin button is
  only for emergencies. Cron catch-up notifications use the separate
  `user_settings.notifyOnCatchup` flag (default **false**), not
  `notifyOnAiReply`; background catch-up must stay silent unless the user opts
  in.
  No public endpoint and no bot token in GitHub are needed.
- The initial admin is `settings.adminUserId` (migrated from the old project)
  or `APP.adminTelegramId` in `lib/config.js`. If neither is set and there are
  no users yet, the first user becomes admin to avoid a lockout. New users get
  the `limited` role.
- `settings` is global (OpenCode key/model/base/voice model/vision model,
  default limits, cron, context and pause presets, default reply
  reasoning/temperature,
  default reply mode/confidence/categories, built-in assistant-tool/memory/
  reminder switches, web-search master switch, built-in-MCP-search toggle,
  special-sources toggle, provider toggle, per-provider keys
  (`tavilyApiKey`/`braveApiKey`/`serperApiKey`), the default user search
  setting, and the global user-MCP switch). Personal
  style/schedule/notifications/retention, chosen context depth, AI-parameter
  overrides, reply mode/categories/confidence, assistant name, assistant work
  mode, Markdown-in-customer-replies, memory, reminders, tasks, calendar ICS
  URL, business-MCP/memory opt-ins and the nullable web-search preference live
  in `user_settings`;
  per-chat reply mode is `chats.reply_mode`. Use
  `getGlobalSettings` for admin/OpenCode and `getUserSettings` /
  `effectiveSettings` for personal screens and business replies.
  `effectiveSettings` uses personal context/reasoning/temperature when set,
  otherwise the admin default; for web search it combines the master switch,
  `personal.webSearchEnabled ?? global.webSearchDefaultEnabled`, and the key.
  Admin screens: **🧠 Режим и инструменты по умолчанию** (`adminassist:*`),
  **🧰 Инструменты** (`tools:*`), **🎛 Режим ответов** (`mode:*`, per-chat
  `chatmode:*`), **🧠 Память** (`memory:*`), **⏰ Напоминания**
  (`reminders:*`), **📅 Google Calendar** (`calendar:*`), **✨ Шаблоны MCP**
  (`mcppreset:*`), **📜 Журнал** (`journal:*`). User settings are grouped:
  `settings:behavior` (mode/style/schedule/context/AI params), `tools:menu`
  (tools/web/MCP/memory/reminders/tasks/calendar/journal), `assistant:menu`
  (work display/history; **does not start a chat**), `web:menu`. The main
  **🤖 Ассистент** button opens this menu; a plain text message starts the
  assistant chat. Admin settings are grouped:
  `admin:ai` (OpenCode/model params/context/pause presets) and
  `admin:integrations` (web search/MCP).
  The admin controls presets in **🛠 Общие настройки → 🧠 Пресеты контекста**
  (`adminctx:*`), defaults in **🛠 Общие настройки → 🎛 AI по умолчанию**
  (`adminai:*`), and web-search settings in
  **🛠 Общие настройки → 🌐 Веб-поиск** (`adminweb:*`). Users choose context
  (`ctx:*`), AI overrides (`uaip:*`) and web search (`web:toggle`). A nested
  settings screen's back button must return to its immediate parent
  (`settings:behavior`, `tools:menu`, `admin:ai`, `admin:integrations`), not
  blindly to `main`.
- Data isolation is by `app_user_id` on `connections`, `chats`, `messages`,
  `ai_runs`, `summaries`, `user_memories`, `reminders`, `tasks`,
  `assistant_messages`, `tool_calls`, and `tool_artifacts`. Ordinary users may
  only access rows matching their `users.id`; admins may inspect any user.
  Never add an unscoped list/stat query for a user-facing screen. Built-in
  tools must resolve every chat/message by both id and `app_user_id`.
- `ai_runs` stores `app_user_id`, tokens, and approximate `cost_usd`. Check
  `checkUserBudget` before every AI call (replies, summaries, ask) and record the
  run. Role `unlimited`/`admin` bypasses both the user budget and the per-chat
  `checkReplyBudget`; `is_blocked` always wins.
  `settings.aiEnabled` is the global master switch; `user_settings.ai_enabled`
  is the per-user switch. `effectiveSettings` combines them.
- The admin can manage users via `/users` and the `user:*`, `ulim:*`,
  `adminlim:*` callbacks. Prevent self-demotion/self-block in the UI and handlers.

Only `.js` files under `tgcloud/` (`schema.js`, `lib/`, `handlers/`, `endpoints/`) are deployed
as code, plus — when `tgcloud.jsonc` names one — the front-end's build folder as
the Mini App's static files. Everything else (Markdown, config, `.tgcloud/`, the
front-end's sources) is local-only. Module names are relative to `tgcloud/`: the
file `tgcloud/handlers/message.js` is the module `handlers/message`.

## Mini App front-end

If the project root holds a front-end (Vite, React, Vue, …), its **build output**
is deployed next to the bot and served as the Mini App at
`https://app<app_id>.tgcloud.ai/` — `push` prints the exact URL.

- `tgcloud.jsonc` → `{ "static": { "source": "dist" } }` — `source` names the
  build folder; the other keys of the `static` object are the serving config
  (e.g. `"spa": true` serves `index.html` for unknown extension-less paths —
  client-side routing; `immutable`, `headers`, `redirects`). `tgcloud init` writes
  the file when it recognizes the front-end; after that it's a normal project
  file. JSON with comments and trailing commas (a project may use a strict-JSON
  `tgcloud.json` instead — never both). `"static": "dist"` is accepted as a
  shorthand for `{ "source": "dist" }`.
  `"static": false` removes the deployed site on the next push.
- **Build before you push.** `push` uploads the folder as it is on disk; it never
  runs the build. `npm run deploy` (build + push) is the safe default.
- The front-end is ordinary browser code with npm packages — none of the
  `tgcloud/` module rules apply to it, and `tgcloud/` modules can't import it.
  It talks to the bot's code only through **endpoints** (below).
- The site is served from the host root, so the bundler's default `base` (`/`)
  is right. Don't add `X-Frame-Options` or a restrictive `frame-ancestors`:
  Telegram Web opens Mini Apps in an iframe.

## Endpoints — the Mini App's server side

`tgcloud/endpoints/<name>.js` is called by the Mini App as `POST /api/<name>` on
the same host as the static site. Use it for anything the front-end can't do
itself: the database, the Bot API, secrets.

- `export default async function (input, ctx)` — `input` is the JSON body (an
  object); the return value goes back as JSON.
- `ctx.initData` is the Mini App's init data **verified by the platform** (same
  shape as `Telegram.WebApp.initDataUnsafe`): `ctx.initData.user` is the caller.
  There is no `ctx.user`. Invalid init data → `401`, the endpoint never runs.
- Refuse with `throw new EndpointError('Out of stock', { code: 'OUT_OF_STOCK' })`
  (`import { EndpointError } from 'sdk'`) → `400`, the Mini App gets
  `description` + `parameters`. Any other exception → generic `500`; never
  rely on its message reaching the client.
- Front-end call: `Telegram.WebApp.Serverless.call('<name>', input, (err, result) => …)`
  from the official `telegram-web-app.js` — it sends the init data; `err` has
  `message` (description), `type` (`'ENDPOINT_ERROR'` for your `EndpointError`)
  and `parameters`. Don't hand-roll `fetch` + init data.
- Names: letters, digits, `_`, not starting with a digit (`getProfile`).
  Scaffold with `npx tgcloud add endpoints/<name>`; test with
  `npx tgcloud run endpoints/<name> '{}' --ctx '{ initData: { user: { id: 1 } } }'`.

## Module system — the rules that bite

- **Import project modules by relative path WITH the `.js` extension; import
  the SDK by name.** (from `tgcloud/handlers/message.js`:)
  - ✅ `import { users } from '../schema.js'`
  - ✅ `import { addItem } from '../lib/cart.js'`
  - ✅ `import { db, api, fetch } from 'sdk'` / `import { eq, sql } from 'sdk/db'`
  - ❌ `import { users } from '../schema'` → a relative import must end in `.js`
  - ❌ `import x from '../../src/x.js'` → nothing outside `tgcloud/` is reachable
  - A module's *name* is its path inside `tgcloud/` without `.js` (`lib/cart`);
    `tgcloud run` takes it, and `from 'lib/cart'` (no extension) also resolves —
    but write relative imports.
- **No filesystem, no npm packages** at runtime. Only `sdk` (and its submodules
  like `sdk/db`) and your own project modules exist.
- A handler module's `export default` is what the platform invokes, with the
  update's **payload** as the first argument — for `handlers/message` that's the
  `Message` (i.e. `update.message`), for `handlers/callback_query` the
  `CallbackQuery`, and so on. The full `Update` (with `update_id`) is on the
  second argument: `ctx.update`. An endpoint's `export default` gets
  `(input, ctx)` — see *Endpoints* above.

## Platform SDK (`import … from 'sdk'`)

- **`db`** — the database (query builder + schema DSL). Full API: [docs/tgcloud-sdk.md](docs/tgcloud-sdk.md).
- **`api`** — the Telegram Bot API. `api.<method>({...})` (e.g. `api.sendMessage`,
  `api.getMe`) returns the **unwrapped** result and **throws `BotApiError`** on
  failure (`import { BotApiError } from 'sdk'`; it has `.code`/`.description`/`.parameters`).
- **`fetch`** — outbound HTTP, web-`fetch`-like (`res.status/ok`, `res.json()`,
  `res.text()`, streaming via `for await`, redirects followed).
- **`EndpointError`** — the one way an endpoint refuses a call (see *Endpoints*).

## Database — the rules that bite

Full API in [docs/tgcloud-sdk.md](docs/tgcloud-sdk.md). The non-obvious parts:

- **Every DB call is async — always `await`.** `.all()`, `.get()`, `.values()`,
  `.run()`, `db.$count()` and the raw `db.run/all/get` all return Promises.
- **No foreign keys.** `.references()` and `foreignKey()` **throw at declaration**
  — the runtime runs with FKs off, so they'd be silently inert. Enforce integrity
  in application code (delete children before parents, etc.).
- **Drops happen only via `.deprecated('reason')`** on a column/table/index.
  Deleting the declaration does *not* drop anything.
- **Type changes aren't automatic** — do them by hand with `db.run(...)`.

## Deploy & migrate workflow

**Deploying never touches the database.** Schema sync is a separate, explicit step.

The CLI is a local dev-dependency, so run it with `npx tgcloud <command>` (or use
the `npm run` scripts in package.json — e.g. `npm run deploy`):

```
npx tgcloud status     # what changed locally vs the cloud
npx tgcloud push       # deploy modules (and the static build) to the cloud
npx tgcloud migrate    # apply tgcloud/schema.js changes to the database (interactive)
npx tgcloud run <module> [args]   # execute a handler or endpoint server-side
npx tgcloud pull       # bring the local project in line with the cloud
npx tgcloud login      # link this project to a bot
npx tgcloud webhook    # show the bot's webhook and whether it matches your handlers
```

After you change `tgcloud/schema.js`, `push` reports what the DB *would* change but applies
nothing — run `npx tgcloud migrate` to actually apply it.

The platform manages the bot's webhook for you, derived from your deployed
`handlers/*`, and refreshes it on `push`. If it ever drifts — e.g. someone called
`setWebhook` with the raw bot token — `npx tgcloud webhook` shows the mismatch and
`npx tgcloud webhook sync` repairs it.
