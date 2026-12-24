# Change Log

## 0.9.1

- Show the turns of every machine from the central database as soon as VS Code opens, then read local histories in the background and send only what is new.
- Send turns found during a long upload right after it, instead of at the next scheduled refresh.

## 0.9.0

- Add optional central history: every machine where the extension runs can append its turns to your own PostgreSQL database, and the dashboard shows all machines together with a Machine filter. Off by default.
- Collect the usage fields each tool reports per model call, including cache writes, service tier, effort, and Codex rate limits, for SQL analysis.
- Optionally archive every original JSONL history line in the same database. Off by default because transcripts can contain secrets.
- Add `scripts/install-proxy-autostart.ps1` to start the local proxy at Windows sign-in.

## 0.8.12

- Add a **Total / Without cache** selector to Usage Over Time. Without cache shows request input minus cached input plus output; Total stays the default. Turns whose cached input is unknown or inconsistent count only their output, and their period is marked as a lower bound. Budgets, forecasts, insights, comparisons, and summaries still use totals.
- Treat OpenCode input as already excluding cache in that view, and mark it as a lower bound because cache writes are not imported.
- Show the proxy source as **Local LLM** instead of Ollama in the dashboard. Settings, log folder, request headers, and existing history are unchanged.

## 0.8.11

- Record cached input tokens in the local Ollama proxy when an OpenAI-compatible upstream reports them, and show them under Cached input. Totals are unchanged, and existing records remain supported with cached input unavailable.

## 0.8.10

- Add opt-in Ollama prompt capture to the local proxy and display newly captured prompts in the turn list. Existing count-only logs remain supported.

## 0.8.9

- Let users select one source in Usage Over Time to rescale its chart independently, so small Ollama usage remains visible beside much larger Codex and Claude histories.

## 0.8.8

- Show new contributors with incomplete current usage as a measured minimum in Top increases when the previous period has exactly zero usage. Keep other incomplete comparisons omitted.

## 0.8.7

- Place Codex turns with numeric `task_started.started_at` values on their real dates by interpreting Unix seconds correctly. This restores those turns to daily charts and period comparisons.

## 0.8.2

- Detect `Gemini 4 Argon` and other verified Antigravity model codes across Antigravity IDE and Antigravity CLI SQLite histories, with companion `brain/` transcript fallback for future model names.
- Import Antigravity IDE SQLite conversation databases (`conversations/*.db`), summary metadata (`conversation_summaries.db`), `brain/` transcripts, and artifact-approval turns across both `~/.gemini/antigravity` and `~/.gemini/antigravity-ide`.
- Support empty zero-byte SQLite `-wal` files after checkpoint truncation and ignore FTS5 virtual tables when reading Antigravity summary databases.
- Import newer Codex CLI, VS Code, `exec`, and subagent rollout JSONL sessions (`task_started` / `turn_context` / `response_item`) that omit `event_msg:user_message`, restoring missing project folders, skipping copied pre-fork parent history in forked subagent rollouts, and summing multi-step turn token usage without counting duplicate snapshots.
- Disambiguate project folders that share the same basename in the dashboard Project filter and turn table.

## 0.8.1

- Keep usage-only internal Antigravity CLI planner steps healthy without raising false schema-loss warnings.

## 0.8.0

- Import Antigravity CLI conversation databases independently from Antigravity IDE.
- Include committed active-WAL history through a validated, read-only in-memory SQLite snapshot.
- Preserve exact recorded input, output, cache, and reasoning usage with explicit partial, estimated, and unavailable fallbacks.
- Deduplicate shared CLI/IDE conversations only when the CLI copy is fully parsed.
- Retain previously indexed turns safely during incomplete imports and support normal SQLite WAL reset/reuse behavior.
- Show independent Antigravity CLI health, filters, contributors, comparisons, and chart segments across the dashboard.

## 0.7.0

- Compare the active Daily, Weekly, or Monthly period with the same calendar position in the previous period.
- Show overall change and the top three increases and decreases by source, project, or model.
- Suppress unsafe deltas when either period contains partial lower-bound or unavailable usage.
- Treat successfully imported Claude Code histories with ignored malformed JSONL lines as healthy with expandable warnings.
- Clarify that refreshes import all locally persisted source history while dashboard charts use bounded display windows.

## 0.6.0

- Project the current Daily, Weekly, or Monthly period with a transparent linear forecast.
- Compare projected usage with optional budgets through pace, risk, exceedance, and incomplete-data states.
- Show remaining budget and a recommended allowance per remaining hour or day.
- Label forecast confidence and preserve estimated (`≈`) and partial lower-bound (`≥`) accuracy treatments.
- Calculate forecasts locally on demand without storing them or adding notifications and chart overlays.

## 0.5.0

- Import persisted Claude Code CLI transcripts as a fourth local usage source.
- Include cache creation and cache reads in Claude request-input totals with conservative quality labels.
- Import nested Claude Code subagent transcripts separately and mark their turns with a Subagent badge.
- Deduplicate repeated Claude assistant messages and preserve existing databases with an automatic execution-scope migration.

## 0.4.0

- Add optional Daily, Weekly, and Monthly token budgets with clear usage-status thresholds.
- Show top source, project, and model contributors for the selected calendar period.
- Identify unusually heavy turns using local, evidence-based historical comparisons.
- Keep budget saves request-scoped, conflict-aware, and synchronized with VS Code global settings.

## 0.3.0

- Add a single Daily, Weekly, and Monthly selector to the Usage Over Time chart.
- Precompute local-calendar daily, Monday–Sunday weekly, and monthly usage buckets.
- Include the current period with an In progress treatment and remember the selected view.

## 0.2.3

- Fix OpenCode CLI import health on macOS when OpenCode is installed through NVM.
- Import all OpenCode sessions from a consistent SQLite snapshot while its WAL is active.
- Preserve compatible CLI and direct-database fallbacks for other OpenCode versions and platforms.

## 0.2.1

- Disable background history imports by default to conserve battery.
- Remove recursive filesystem watchers that could trigger repeated full scans.
- Use a 30-minute interval when background imports are explicitly enabled.
- Add a PNG marketplace icon.

## 0.2.0

- Add partial lower-bound token quality, displayed with `≥`.
- Estimate cumulative visible Antigravity request context across model calls.
- Estimate exposed Antigravity thinking and serialized tool-call output.
- Include partial usage in summaries, charts, filters, and turn details.

## 0.1.1

- Clean Antigravity prompt wrappers and omit injected workspace metadata.
- Extract and carry forward Antigravity model-selection changes.
- Use the `axhpx1` Open VSX publisher namespace.

## 0.1.0

- Import Codex, OpenCode, and Antigravity local sessions.
- Distinguish typed-input estimates from full request usage.
- Add overview, trend, per-turn table, detail view, and import health.
- Add local-only shared storage, safe deletion mirroring, and diagnostics.
