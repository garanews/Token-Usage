# Token Usage Tracker

Token Usage Tracker is a private, local-first VS Code-compatible extension for understanding and controlling token usage across:

- Codex CLI
- Claude Code CLI
- OpenCode CLI
- Ollama and other OpenAI-compatible local engines through the optional local usage proxy (shown as **Local LLM**)
- Antigravity CLI
- Antigravity IDE

It imports persisted local histories into a local SQLite index, then presents summaries, calendar trends, budgets, period comparisons, contributors, unusually heavy turns, import health, and per-turn details in one dashboard. The extension keeps usage data local unless you turn on [central history](#central-history-optional), which sends it to your own PostgreSQL server. The optional Ollama proxy forwards requests to the Ollama servers you configure.

## Ollama proxy (fork feature)

Ollama does not provide a local history of token counts for calls made by arbitrary scripts. Run the included Python 3.10+ proxy on the computer running those scripts; it forwards the API response unchanged and writes one local JSONL record per completed generation. No Python packages are required.

```powershell
python scripts/ollama-proxy.py --upstream workstation=http://192.168.1.20:11434 --upstream colab=https://your-colab-tunnel.example --default workstation
```

On Windows, copy `scripts\start-ollama-proxy.cmd.example` to `scripts\start-ollama-proxy.cmd`, replace `YOUR-WORKSTATION` with your workstation's address, and run it. The local launcher is ignored by Git so your network address stays local. When a Colab tunnel is available, restart the proxy with `scripts\start-ollama-proxy.cmd --upstream colab=https://your-current-tunnel.example` and select it per request with `X-Ollama-Upstream: colab`.

The proxy listens on `127.0.0.1:11435` by default. Change your script's Ollama base URL to `http://127.0.0.1:11435`. For a Colab call, send `X-Ollama-Upstream: colab`; otherwise the default upstream is used. Optional `X-Ollama-Client` and `X-Ollama-Project` headers label the call in the local log. For example, with Python `requests`:

```python
import requests

response = requests.post(
    "http://127.0.0.1:11435/api/chat",
    headers={"X-Ollama-Upstream": "workstation", "X-Ollama-Client": "analysis.py"},
    json={"model": "qwen:7b", "messages": [{"role": "user", "content": "Hi"}], "stream": False},
)
response.raise_for_status()
```

The proxy handles native `/api/chat` and `/api/generate` responses and OpenAI-compatible `/v1/chat/completions` and `/v1/completions`, including streaming. For OpenAI-compatible streaming it requests the final usage chunk from Ollama. Other API paths are forwarded but do not produce usage records. The proxy logs only completed successful calls with reported usage; interrupted calls and upstream errors are not counted. Direct calls to Ollama that bypass the proxy cannot be counted.

Records are saved under `~/.ollama-usage/sessions/YYYY-MM-DD.jsonl` by default. In VS Code settings, enable `tokenUsage.sources.ollama.enabled` and run **Token Usage: Refresh Now**. Set `tokenUsage.paths.ollama` if you start the proxy with a custom `--log-root`. The dashboard groups exact input/output counts by model and shows the upstream name next to each turn. The dashboard calls this source **Local LLM**, because the proxy also works with engines other than Ollama; setting names, the log folder, and `X-Ollama-*` headers keep the original name.

When an OpenAI-compatible upstream reports `usage.prompt_tokens_details.cached_tokens`, the proxy also saves it as `cached_input_count` and the dashboard shows it under **Cached input**. It is part of the request input, so totals do not change; newly processed input is request input minus cached input. Upstreams that do not report it, and records saved before 0.8.11, stay unavailable.

Prompt capture is optional. Start the proxy with `--log-prompts` (or add it to your local `start-ollama-proxy.cmd`) to save the last user message for chat calls and the prompt text for generate/completion calls. Text from system messages, images, and responses is not saved. Existing count-only records cannot be reconstructed. Prompt text is stored in the proxy's local JSONL files; `tokenUsage.promptRetention` controls the extension's imported index separately and does not erase those files. Remove `--log-prompts` to stop saving future prompts.

If an imported session has no project (or the wrong one), set `tokenUsage.projectOverrides` in VS Code settings. Use a key in the form `source:session-id`, for example `"antigravity:session-uuid": "/path/to/project"`, then run **Token Usage: Refresh Now**. Overrides are applied during import and do not modify the source application's database.

To start the proxy when you sign in to Windows, run this once. It needs no administrator rights, adds upstreams to those in your `start-ollama-proxy.cmd`, and is undone with `-Remove`:

```powershell
powershell -ExecutionPolicy Bypass -Command ".\scripts\install-proxy-autostart.ps1 -Upstream 'gpu=http://YOUR-WORKSTATION:8085','local=http://127.0.0.1:11434'"
```

Clients choose an upstream with the `X-Ollama-Upstream` header; without it, the launcher's default is used.

## Central history (optional)

The extension runs where your code runs. In a Remote SSH window it runs on the remote host and sees that host's histories, so counts are normally separate per machine. With central history on, each machine appends to one PostgreSQL database and every dashboard shows the combined turns.

1. As a PostgreSQL administrator, create a database and run [`sql/central-history.sql`](sql/central-history.sql) in it, then set a password with `\password token_usage_plugin`. The script is safe to rerun and extends an existing `token_usage.turn_counts` table without losing rows.
2. Install the extension on every machine. For Remote SSH, install it in the remote window too.
3. In your user settings, set `tokenUsage.central.enabled`, `tokenUsage.central.host`, and `tokenUsage.central.port`. Turn on `tokenUsage.backgroundRefresh.enabled` to collect without pressing Refresh.
4. Run **Token Usage: Set Central Database Password**. The password is kept in VS Code secret storage, never in settings.

A machine that cannot reach the database directly, such as a public server, can use an SSH tunnel instead of exposing PostgreSQL. Add `RemoteForward 127.0.0.1:5433 DATABASE-HOST:5432` to its entry in your SSH config, then set host `127.0.0.1` and port `5433` in that machine's Remote settings.

| Table or view | Contents |
| --- | --- |
| `turn_counts` | One row per turn: machine, model, project, prompt and response (subject to `tokenUsage.promptRetention`), and token metrics |
| `usage_events` | One row per model call with every usage field the tool reported |
| `raw_files`, `raw_lines` | Collection progress and, with `tokenUsage.central.archiveTranscripts`, every original JSONL line |
| `turn_metrics`, `daily_usage` | Ready-made views for statistics, including usage without cache |

- Central rows are only added or updated. Deleting local history or tracker data does not remove them, and the extension's database user cannot delete.
- Archived transcripts contain prompts, responses, code, and command output, which can include secrets. Protect the database and its backups accordingly.
- The connection is not encrypted by the extension. Use a trusted network or an SSH tunnel.
- Antigravity SQLite databases and OpenCode data are stored as turns, not as original files. Gemini CLI transcripts are archived but have no token counts to show.
- The dashboard first shows what is already in the database, then reads this machine's histories in the background and sends only new or changed turns.
- Collection happens while VS Code is open on a machine and catches up at the next refresh (`tokenUsage.refreshIntervalMinutes`, 30 by default). Turns from another machine appear after that machine has sent them and this one refreshes.

## Dashboard

- Review **Today**, **Last 7 Days**, and **All Time** token summaries.
- Switch one Usage Over Time chart between **Daily**, **Weekly**, and **Monthly** calendar periods.
- Select a source in the chart legend to view it on its own linear scale when larger sources hide its bars; select **All** to restore the combined chart.
- Switch the same chart between **Total** and **Without cache** (request input minus cached input plus output) to compare the tokens each tool actually processed. The choice is remembered. All other panels use totals.
- Daily, Weekly, and Monthly calendar periods use your local time.
- Include the current calendar period, visually marked **In progress**.
- Set optional Daily, Monday-Sunday Weekly, and calendar-month token budgets.
- See the current period's projected usage, budget pace, remaining budget, recommended allowance, and forecast confidence.
- See the top source, project, and model contributors for the selected period.
- Compare the current period with the same elapsed calendar position in the previous period.
- Inspect the top three usage increases and decreases by source, project, or model.
- Find unusually heavy turns relative to your own recent local history.
- Filter turns by source and measurement quality, inspect individual turns, and expand Import Health warnings.

The dashboard separates the text you typed from the full request context and marks every metric as exact, estimated, partial lower bound, or unavailable.

## Fork additions in 0.8.5

- Import exact Ollama token counts captured by the optional local proxy, including native and OpenAI-compatible streaming calls across named upstreams.
- Preserve the final usage snapshot of streamed Claude Code assistant messages.
- Import Claude transcripts one at a time and scan sources sequentially to bound peak memory on large histories.
- Display Ollama upstream names in the turn table and format dashboard numbers consistently across system locales.
- Hide disabled sources from dashboard summaries, charts, filters, and import health; import Ollama first during refresh so its counts appear promptly.

## What's new in upstream 0.8.2

- Detect `Gemini 4 Argon` and other verified Antigravity models across Antigravity IDE and Antigravity CLI, with companion `brain/` transcript fallback so newly introduced model selections resolve automatically.
- Import Antigravity IDE SQLite conversation databases, artifact-approval turns, and workspace summaries across both `~/.gemini/antigravity` and `~/.gemini/antigravity-ide`, preferring the newest migrated copy and exact recorded token metrics when present.
- Import newer Codex CLI, VS Code, `exec`, and subagent rollout JSONL sessions that omit `event_msg:user_message`, recovering previously missed project folders, deduplicating copied pre-fork parent turns in forked rollouts, and summing multi-step turn token totals accurately.
- Handle zero-byte truncated SQLite `-wal` files and FTS5 summary virtual tables cleanly during read-only snapshots.
- Disambiguate project folders that share the same folder basename in the Project filter and turn table.

Budgets and insights are informational. They do not interrupt, throttle, or block any source tool.

Version 0.8.2 does not add cost tracking, notifications, arbitrary date ranges, or comparison chart overlays.

## Privacy

- All indexed data stays in `~/.token-usage-tracker/usage.sqlite` by default.
- The extension has no telemetry or cloud synchronization. Its only external connection is the optional central history database you configure.
- The optional Ollama proxy makes only the upstream requests configured when you start it. It keeps usage logs on the local computer.
- Source histories are read-only.
- Authentication files are never read.
- Antigravity CLI conversation databases at `~/.gemini/antigravity-cli/conversations/*.db` are read-only; committed active-WAL data is included through an in-memory snapshot without changing the source database.
- Claude tool inputs and tool-result payloads are counted as events but are not retained in the tracker.
- Budgets, insights, and forecasts are calculated locally.
- Full project paths are retained only as local metadata; contributor cards display shortened project labels.
- The optional legacy Antigravity bridge only calls the running language server on `127.0.0.1`; its temporary CSRF value is never stored or logged.
- Deleting a source session removes its indexed copy after a complete successful scan. Partial scans never trigger deletion.

## Accuracy

| Source | Request and output usage | Typed prompt |
| --- | --- | --- |
| Codex | Exact when reported in session JSONL | Offline estimate |
| Claude Code | Exact from assistant usage when input, cache creation, cache read, and output components are all reported; otherwise a partial lower bound | Offline estimate |
| OpenCode | Exact from exported message usage | Offline estimate |
| Local LLM (usage proxy) | Exact when the proxied final response reports input and output counts; missing counts remain unavailable | Unavailable (proxy does not retain prompts) |
| Antigravity CLI | Exact for recorded request input, output, cache, and reasoning data when present; older sessions with missing metadata use labeled visible-content estimates, partial lower bounds, or unavailable values | Offline estimate from visible user text |
| Antigravity IDE | Exact when SQLite conversation databases record usage; for transcript-only or legacy sessions, cumulative visible request context is a `≥` lower bound, visible output and exposed thinking are estimated, and cache remains unavailable | Offline estimate from visible user text |

Cached-input and reasoning-output values are shown separately and are not double-counted in totals.

**Without cache** never treats missing cache data as zero. If a turn's cached input is unavailable or larger than its request input, only its output is counted; if its output is missing, the turn cannot be counted. In every such case the period is striped in the chart and shown as a `≥` lower bound in the tooltip. This includes proxy records saved before 0.8.11.

OpenCode reports input that already excludes cache reads and writes, unlike the other sources. Its **Total** therefore leaves out cached input, and **Without cache** does not subtract it again. OpenCode cache writes are not imported, so its **Without cache** value is always a lower bound.

Claude Code reasoning output remains unavailable as a separate metric because local transcripts do not report a distinct reasoning-token value. Nested `subagents/agent-*.jsonl` histories are imported separately, but their usage remains part of the same dashboard summaries, charts, budgets, and insights. If Claude Code session persistence is disabled, or older histories have been removed by Claude Code retention settings, those sessions cannot be imported.

Antigravity does not expose authoritative Gemini usage metadata in its local transcripts. Its lower bounds include observable prompt metadata, conversation history, tool calls, and tool results across model calls, but exclude unknown system context and caching.

When Antigravity CLI and IDE history share the same cascade ID, the tracker counts that conversation once and keeps the successfully parsed Antigravity CLI copy because it carries recorded usage. A CLI file that cannot be parsed does not suppress its IDE copy.

Partial lower-bound totals are included in summaries and insights as known minimums. Unavailable values are excluded rather than treated as zero.

### Period comparison behavior

Period Comparison follows the active Daily, Weekly, or Monthly selector. It compares usage through the current local time with the same calendar position in the immediately previous period. For unequal month lengths, the previous cutoff is capped at that calendar month's end.

Exact comparisons show signed token and percentage changes. Comparisons containing estimates display `≈`. When either total is a partial lower bound or unavailable, both period totals remain visible but the tracker suppresses the signed and percentage delta because subtracting incomplete values is not reliable. Partial or unavailable contributors are likewise omitted from the top-three mover rankings and counted in an explanatory note.

### Forecast behavior

Usage Pace & Forecast applies only to the current active Daily, Weekly, or Monthly calendar period. It linearly projects the current known usage over the complete period, so the calculation remains transparent and does not use historical weighting. Forecasts are calculated on demand and are never stored in SQLite.

Projected usage is shown even without a configured budget. With a budget, the tracker reports:

- **On pace** when projected usage is below 80% of the budget.
- **At risk** from 80% to below 100%.
- **Likely to exceed** at 100% or more.
- **Budget exceeded** when actual known usage has already reached the budget.
- **Incomplete data** when a partial lower bound is below 80% and cannot safely establish that usage is on pace.

Confidence is Low before 25% of the period has elapsed, Medium from 25% to below 60%, and High from 60% onward. Partial lower-bound forecasts are capped at Medium confidence and display `≥`; estimated forecasts display `≈`. Until 1% of a period has elapsed, the dashboard shows **Not enough elapsed time** instead of an unstable projection.

When a budget is configured, Daily view recommends an allowance per remaining hour; Weekly and Monthly views recommend an allowance per remaining day. With partial data, remaining budget and recommended allowance are upper bounds marked `≤`. Forecasts are guidance only: they do not notify, interrupt, throttle, or change the tracked tools.

## Install

1. Build or download `token-usage-tracker-0.8.5.vsix`.
2. In VS Code or Antigravity, open **Extensions**.
3. Choose **Install from VSIX...** and select the package.
4. Open **Token Usage** from the Activity Bar or run **Token Usage: Open Dashboard** from the command palette.
5. Run **Token Usage: Refresh Now** to import persisted source histories.
6. Optionally set Daily, Weekly, and Monthly budgets from the dashboard or VS Code Settings.

You can also install the package from a terminal:

```sh
code --install-extension token-usage-tracker-0.8.2.vsix
```

The VSIX is platform-neutral. The extension includes Windows and macOS source-path discovery, including OpenCode CLI installations managed through NVM on macOS.

## Battery usage and refreshing

Background imports are disabled by default. The source tools retain their own histories, so **Token Usage: Refresh Now** safely catches up whenever you want updated numbers without continuously scanning while you work.

To opt into automatic imports, enable `tokenUsage.backgroundRefresh.enabled`. The default interval is 30 minutes and can be changed with `tokenUsage.refreshIntervalMinutes`. Recursive source-file watchers are not used.

Each refresh scans all history still persisted by the enabled source tools; the tracker does not apply a one-year import cutoff. **All Time** and the turn table use every imported turn. The Usage Over Time chart displays the latest 14 days, 12 calendar weeks, or 12 calendar months. Source-tool retention settings may remove older histories before the tracker can import them.

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| `tokenUsage.sources.codex.enabled` | `true` | Import Codex CLI sessions. |
| `tokenUsage.sources.claude.enabled` | `true` | Import Claude Code CLI sessions. |
| `tokenUsage.sources.opencode.enabled` | `true` | Import OpenCode CLI sessions. |
| `tokenUsage.sources.antigravityCli.enabled` | `true` | Import Antigravity CLI sessions. |
| `tokenUsage.sources.antigravity.enabled` | `true` | Import Antigravity IDE sessions. |
| `tokenUsage.paths.codex` | Empty | Optional Codex data-root override. |
| `tokenUsage.paths.claude` | Empty | Optional Claude Code projects-directory override. |
| `tokenUsage.paths.opencode` | Empty | Optional OpenCode data-root override. |
| `tokenUsage.paths.antigravityCli` | Empty | Optional Antigravity CLI data-root override. |
| `tokenUsage.paths.antigravity` | Empty | Optional Antigravity data-root override. |
| `tokenUsage.storagePath` | Empty | Optional shared tracker-database path override. |
| `tokenUsage.backgroundRefresh.enabled` | `false` | Run full source-history imports in the background. |
| `tokenUsage.refreshIntervalMinutes` | `30` | Background refresh interval in minutes; valid range is 5-1440. |
| `tokenUsage.budgets.daily` | `0` | Daily token budget; `0` disables it. |
| `tokenUsage.budgets.weekly` | `0` | Monday-Sunday token budget; `0` disables it. |
| `tokenUsage.budgets.monthly` | `0` | Calendar-month token budget; `0` disables it. |
| `tokenUsage.promptRetention` | `full` | For future imports, retain full prompt/visible response text or use `countsOnly`. |

Budget settings can be edited from the dashboard or VS Code Settings. The extension stores them in VS Code's global configuration so they apply consistently across workspaces.

Claude Code defaults to `${CLAUDE_CONFIG_DIR}/projects` when `CLAUDE_CONFIG_DIR` is set, otherwise `~/.claude/projects`.

## Commands

- **Token Usage: Open Dashboard**
- **Token Usage: Refresh Now**
- **Token Usage: Rebuild Local Index**
- **Token Usage: Show Import Diagnostics**
- **Token Usage: Delete All Tracker Data**

Import Health shows **Healthy · N warnings** when usable history was preserved despite recoverable issues. Expand the source row to inspect its local path and message. Use **Show Import Diagnostics** for the complete output log when a source reports **Needs attention**. For a file-specific Antigravity CLI result, note the affected `conversations/*.db`, leave the source files untouched, and retry **Refresh Now** after the file stops changing; other readable sessions remain indexed and previously retained data is preserved when a file cannot be safely observed. Use **Rebuild Local Index** when you intentionally want to re-import all persisted source histories; routine upgrades do not require it.

## Development

Install dependencies and run the complete verification pipeline:

```sh
npm install
npm run verify
```

`npm run verify` runs the Vitest suite, TypeScript checks for both the extension and webview, and the production build.

Create a versioned VSIX in the repository root:

```sh
npm run package
```

Run the Playwright-based visual check after dashboard UI changes:

```sh
node scripts/visual-qa.mjs
```

## Project structure

| Path | Responsibility |
| --- | --- |
| `src/adapters/` | Discover and import Codex, Claude Code, OpenCode, Antigravity CLI, and Antigravity IDE histories. |
| `src/services/` | Coordinate imports and calculate dashboard periods, budgets, and insights. |
| `src/storage/` | Maintain the local SQLite-backed tracker index. |
| `src/webview/` | Connect the VS Code extension host to the dashboard. |
| `webview/src/` | Render the React dashboard and its interaction states. |
| `tests/` | Cover adapters, services, storage, extension configuration, and webview behavior. |

## License

[MIT](LICENSE)
