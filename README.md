# AWS Cloud Engineer Agent

Browser-native AWS agent. It sees the logged-in AWS console tab, reads page state via Chrome DevTools Protocol, and lets an LLM interpret your request. No prompt keywords or regex intents are used.

## Cost policy

Everything in this repository is free to run:

- Chrome built-in DevTools Protocol / Extension APIs — free
- Node.js — free
- `ws` (MIT) — free
- AWS public documentation — free
- AWS Price List API — free
- Local log terminal — free

Deliberately excluded: AWS Cost Explorer API (AWS bills per request). The model provider is the only thing that may cost money, and it is your choice. Paid OpenCode Zen models are billed by OpenCode; free Zen models are free. The Go gateway is never used.

## Phase 5 — what works now

- Local backend with HTTP + WebSocket bridge
- Chrome MV3 extension that attaches to any AWS console tab
- Full visible-page state read: URL, region, account, service, headings, clickable elements with coordinates, active resource IDs
- Human-like mouse clicks by label/text
- AWS API network observation
- External log terminal with 5-minute refresh, direct answers, and action execution
- LLM prompt interpreter: the model decides answer vs action from your words, with no regex rules
- Region comes only from the extension's live console read; never from the prompt or a default
- 53 real UI action adapters across EC2, Lambda, S3, IAM, RDS, DynamoDB, CloudWatch, SQS, SNS, EventBridge, Secrets Manager, Route 53, ECS, and billing budgets
- Every adapter has guided decision metadata: after approval the executor walks the console wizard step by step and asks you at the exact step that needs a human choice, then resumes and finishes the workflow
- A generic `browser.sequence` adapter lets the model drive any AWS console wizard that has no dedicated adapter, using browser actions read from the live page; its navigation is pinned to the live region and it always requires approval
- Conversation memory keeps recent turns and the last AWS-visible outcome, so follow-ups like "now stop it" or "do the same in S3" keep the earlier context without treating remembered region as a region source
- Account overview component on the right of the logs shows masked account ID, live region, regions/services observed, current page, resource counts by type, and status summary; no AWS keys or billed API calls
- Required parameters are asked during the guided step instead of blocking the workflow; destructive and side-effectful actions still require explicit approval
- Guarded executor: logs every browser command, verifies after each action, stops on first failure
- Candidate-based element targeting so AWS console wording changes do not hard-break the agent
- Local AWS docs index with TF-IDF search, robots-respecting crawler, and nightly refresh
- AWS "What's New" RSS monitoring, injected into plans as recent-update context
- Live docs fallback: curated links are always present even if the index is offline
- Cost verification against public AWS Pricing Calculator price maps — free, no credentials, no billed API
- Plans now show a verified monthly range with itemized price lines and stated assumptions
- Budget cap checks use the user's stated budget and the verified cost, not the old heuristic
- Model-driven planning through **OpenCode Zen** direct inference (`https://opencode.ai/inference/openai/v1/chat/completions`), never the Go gateway
- In-app model picker: searchable, keyboard-navigable, grouped under the `opencode` section like OpenCode’s `/models`, with FREE/PAID/CURRENT badges; selection is saved to `config/local.json`
- Model can inspect browser state, AWS docs, recent updates, allowed actions, and live price quotes
- Model output is schema-validated; unknown/destructive actions are dropped before any plan is shown
- The model never executes anything directly; the local executor runs validated UI actions
- Low-risk changes inside the hard spend cap start automatically; destructive/expensive changes stay approval-gated
- A hard configured cap (`AGENT_SPEND_CAP_USD`, default `$5/month`) is the ceiling even if a prompt asks for a larger budget; there is no budget-override loophole
- Destructive, credential-creating, and broad-IAM steps require an exact typed confirmation in the terminal; the confirmation text is hidden from the model, so it cannot self-answer and a plain “yes” is never accepted
- Every workflow has a global **Stop workflow** button and question-card cancel action: cancellation stops all further browser commands immediately at the next guard point
- Mutating steps re-read the live console before acting; stale state, a different region, or leaving the AWS console blocks the change before any click is sent
- Clicks resolve only to visible, unambiguous elements; AWS forms are cleared before typing, and every built-in mutating adapter must assert visible proof of success
- If a UI step cannot find an unambiguous control, mutating actions automatically retry in the logged-in AWS CloudShell using host-built, validated AWS CLI commands and verify the result back in the console; the model never writes raw shell and the same spend/region/cancellation gates still apply
- The agent can run any AWS CLI service/operation through four generic actions (`aws.cli.read`, `aws.cli.create`, `aws.cli.config`, `aws.cli.destructive`): the model supplies structured service/operation/args, the host quotes and validates them, pins the live region, classifies risk, and blocks region/profile/credential shell flags
- Read-only questions that need exact AWS data use one CloudShell CLI query and answer from the returned output; no extra wizard clicks or guessed values
- CloudShell can be disabled with `cloudShell.enabled: false` in `config/local.json`
- An append-only, locally redacted audit trail records prompts, decisions, approvals, cancellations, and results in `data/audit.jsonl` (gitignored); API keys, secrets, values, and full account IDs are scrubbed
- Chat-style terminal: direct questions get direct answers from the live console; change requests execute
- AWS console reader traverses shadow DOM and same-origin iframes, so it can see real resource tables, statuses, region, and account ID
- Noisy console notification/telemetry API errors are filtered out; only meaningful AWS events are shown
- Internal model/docs/cost messages are hidden — the terminal shows only you, the agent, and AWS-visible events
- The active console region is pinned in the terminal header; state refreshes no longer spam the log with `AWS page:` and resource lines
- OpenCode free-tier planning uses the built-in read-only `plan` agent; session-level deny lists are never sent because they trigger a false `provider.free-limit`
- Responses containing OpenCode tool calls are rejected before they can influence a plan
- The agent never asks for the region; it only asks when a non-region detail is genuinely unsafe to guess

## Run

```bash
npm install
npm start
```

Free-tier planning needs **OpenCode V2** installed and logged in on the same machine (`opencode --version` must print `2.x`). The agent auto-starts the V2 local service if it is not running. No Console API key is required for free models. V1/legacy CLI installs are not compatible because they have no `opencode service` commands. Upgrade with:

```powershell
npm uninstall -g opencode @opencode/cli
npm install -g @opencode/cli
opencode --version
```

Model-driven planning (OpenCode Zen):

- Default model: `opencode/big-pickle`. The catalog is fetched live from `https://opencode.ai/zen/v1/models` and cached for one hour.
- Direct inference uses `https://opencode.ai/inference/openai/v1/chat/completions` with `Authorization: Bearer <zen-key>`. The `/inference/go` path is blocked in code.
- The agent reads the Zen key connected in OpenCode (`opencode` provider settings). You can also set `$env:OPENCODE_API_KEY = "oc_sk_..."` or `$env:OPENCODE_ZEN_API_KEY`. The literal `"public"` is treated as no key.
- Without a key, free-tier models use the official local OpenCode client. If OpenCode is installed but its background service has not started, the agent runs `opencode service start` automatically and reads `~/.local/state/opencode/service.json`. That is not the Go gateway.
- Open the terminal and click **Model: …** in the header. Type to search, use ↑/↓ and Enter, and see FREE/PAID/CURRENT badges — the same flow as OpenCode’s `/models`. The choice persists in `config/local.json`.
- If a model is unavailable or quota-limited, the agent tries other free Zen models, then the official OpenCode client. If all are unavailable, it says so plainly and changes nothing — it does not fall back to regex prompt guessing.
- Override for one run with `$env:AGENT_MODEL = "opencode/deepseek-v4.1-flash-free"`.

### OpenRouter (works on any machine)

If OpenCode V2 is not available, use OpenRouter instead. No OpenRouter model IDs are hardcoded in this repository — the picker fetches the full catalog live from `https://openrouter.ai/api/v1/models`.

1. Open <http://127.0.0.1:8787/terminal> and click **Models…** in the header.
2. Set **Provider** to **OpenRouter**.
3. Paste your OpenRouter key into the **OpenRouter API key** field and click **Save key**. The key is stored only in the gitignored `config/local.json` (or use `$env:OPENROUTER_API_KEY = "sk-or-..."`) and is never returned to the browser.
4. Search/select any model from the API catalog. The UI shows name, dynamic provider group, context size, and FREE/PAID/CURRENT badges.
5. Chat requests go to `https://openrouter.ai/api/v1/chat/completions` with the bare API model ID; OpenCode Zen and the Go gateway are not contacted.

The OpenRouter catalog is cached for one hour. If switching providers without choosing a model, the agent picks a tool-capable free model from the live catalog — nothing is guessed or hardcoded. OpenRouter usage is billed by OpenRouter; all local infrastructure remains free.

A working LLM is required for prompt interpretation. When the connected provider is quota-limited, connect a Zen key or switch to another allowed provider before asking the agent to act.

Open <http://127.0.0.1:8787/terminal> for the log terminal. To pop it open automatically:

```bash
node server/index.js --terminal
```

Load the extension:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\open-extensions.ps1
```

That opens `chrome://extensions` and copies the `extension` folder path. Then:

1. Enable **Developer mode**
2. Click **Load unpacked** and paste the copied path
3. Keep your logged-in AWS console tab open — the extension scans **all** tabs and attaches automatically
4. Optional: click the extension → **Scan all tabs for AWS**

Check detection:

```bash
curl http://127.0.0.1:8787/health
curl http://127.0.0.1:8787/api/browser/status
```

`browserConnected` must be `true` and `browserTabUrl` should show your AWS console URL. If it is `false`, the extension is not loaded in that Chrome profile (or the backend was restarted after the extension connected — it will reconnect within 30 seconds).

## Verify

```powershell
$env:AGENT_TEST_DECISIONS = Get-Content 'tests/fixtures/decisions.json' -Raw
$env:AGENT_PORT = '8788'
$env:AGENT_SPEND_CAP_USD = '10'
node server/index.js

# In another shell:
$env:AGENT_TEST_BASE = 'http://127.0.0.1:8788'
node tests/smoke.js
node tests/guided-smoke.js
```

```bash
npm test
```

`npm test` runs the deterministic offline suite, including hard-cap, typed-confirmation, stale-state, cancellation, audit-redaction, and assertion checks. `node tests/opencode-live.js` remains a separate opt-in live-model probe.

Lists available action adapters:

```bash
curl http://127.0.0.1:8787/api/actions
```

Docs API:

```bash
curl "http://127.0.0.1:8787/api/docs/search?q=lambda"
curl http://127.0.0.1:8787/api/docs/updates
curl -X POST http://127.0.0.1:8787/api/docs/refresh
```

Cost API:

```bash
curl "http://127.0.0.1:8787/api/cost?id=PLAN_ID"
```

## API

- `POST /api/task` — `{ "prompt": "..." }` → returns answer, plan, or a paused question
- `POST /api/approve` — `{ "id": "...", "approved": true, "answers": "..." }`
- `POST /api/answer` — `{ "planId": "...", "answers": { "instanceType": "t3.small" } }` → resumes a paused guided step
- `POST /api/cancel` — `{ "planId": "..." }` → stops a workflow before the next browser command
- `GET /api/audit?n=50` — recent redacted local audit events
- `GET /api/account/overview` — passive account facts from the logged-in console
- `GET /api/models` — model catalog for the active provider (Zen or OpenRouter)
- `POST /api/model/config` — `{ "provider": "openrouter", "apiKey": "sk-or-..." }`; never returns the key
- `POST /api/model/select` — `{ "provider": "openrouter", "model": "<API model ID>" }`
- `GET /api/model/status` — active provider, gateway, and whether a key is configured
- `GET /api/state` — latest browser state
- `GET /api/logs` — simplified log lines
