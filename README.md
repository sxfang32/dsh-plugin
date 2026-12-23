# Token Lens · Token Usage for DeepSeek Harness

> **Token Lens is a native DeepSeek Harness dashboard for real token usage across your local sessions.**
> Turn the token usage in your local DSH session logs into a readable, filterable, drillable dashboard.

**English** | [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-3BA08E.svg)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.3-blue.svg)](https://github.com/deepseek-ai/deepseek-harness)

![Token Lens light theme preview (sample data)](docs/screenshots/token-lens-light.png)

<details>
<summary>Dark theme preview</summary>

![Token Lens dark theme preview (sample data)](docs/screenshots/token-lens-dark.png)

</details>

> The previews were rendered from this repository's `src/client` with sample data and sample prices; they are not screenshots of a running DSH window. In DSH, the page uses the host's native theme, sidebar, and main-panel slot.

## Why Token Lens

DSH's built-in usage view tells you what the current session has used. Token Lens answers the longer-term questions: **over the last 30 or 90 days, which workspaces, sessions, models, sources, dates, and token types consumed the most?** Every number comes from real local DSH session logs. There is no demo data and no fabricated pricing.

- **Entry point**: after installation, **Token usage** (Chinese UI: Token 用量) appears in the DSH sidebar and opens a full dashboard.
- **Time ranges**: 7 / 30 / 90 days, a calendar month, or a custom start/end date (up to 90 days inside the recent 185-day data window). Every range is compared with the preceding period of equal length.
- **Whole-page filters**: account, model, workspace, and session origin (main session / subagent / side & rewind). Filters also apply to the session drawer.
- **Hero overview**: total tokens, comparison with the previous period, daily average, peak day, sessions with usage, and a sparkline you can explore with a mouse or keyboard.
- **KPIs and monthly budget**: input tokens, output tokens, cache hit rate, estimated cost, plus optional natural-month total and per-account budgets with spent/remaining amounts, month-end forecast, and 80% / 100% alerts.
- **Trends**: stacked / cumulative modes, Token / cost metric switch, an optional dashed previous-period overlay, legend toggles, keyboard navigation, and click-to-filter date bars. Date-bar filtering affects **only** the session table and never changes the headline totals.
- **Usage composition**: a donut for uncached input, cache read, cache write, and output; each slice can be focused.
- **Accounts (provider routes)**: an account filter and per-account totals. Model options are grouped by account, and the same model used through two provider routes is counted separately. Account labels appear on model rows, table rows, CSV, and the session drawer; sessions that span accounts show a `+N` label.
- **Workspaces and session origins**: workspace totals and rankings from the recorded `cwd`, expandable into each workspace's top sessions; origin pills split main, subagent, and side/rewind usage. The session drawer shows workspace, origin, parent, and clickable related child sessions.
- **Model breakdown**: token / cost views, per-account summary pills, and model rows tagged with their account; click a model or account to focus the page.
- **When you use it**: a weekday × hour heatmap for the current filters, top time slots, and — when DeepSeek off-peak pricing is configured — the off-peak token share and estimated savings versus all-peak rates.
- **Session table and reports**: search (title, ID, model, account, workspace, origin), sort, pagination, CSV export with workspace/origin columns, Markdown monthly report, JSON report, and optional 15 / 30 / 60-second auto refresh.
- **Session details**: a per-turn usage chart (with an expandable data table), composition, stats, a cost breakdown, and the related-sessions tree. Long sessions show the latest 16 turns and state the total turn count.
- **In-page settings**: a settings dialog edits model prices, `usdToCny`, budgets, account aliases, and workspace aliases. It can fill the dated official reference prices, validates the JSON, and saves through the DSH config editor.
- **Accessibility**: semantic headings, keyboard support, focus trapping/restoration, `inert` background behind the drawer, `aria-live` table updates, and an expandable per-turn data table; respects `prefers-reduced-motion`.
- **Native theme**: all styles consume DSH `--dsw-*` tokens and follow the host's light/dark theme. The accent green is consistently `#3BA08E`, reserved for charts and marks. The page runs in a Shadow DOM without an iframe and does not leak styles into the host.
- **Full integer token values with thousands separators** (e.g. `9,534,330`) — never K/M/B. Cost amounts are shown in CNY with two decimals. Long values scale down automatically inside their card, header, or axis so they do not clip; the overall typography stays compact for the DSH main panel.

## Installation

Requires **DSH 0.3.0-rc.3** (`engines.dsh: ^0.3.0-rc.3`). Token Lens is distributed as a Git repository, not as an npm package.

### Option A — install from GitHub (recommended)

In the DSH **Plugins page → Add plugin**, enter the Git address:

```text
github:sxfang32/dsh-plugin
```

Or use the DSH CLI (`desktop` is the Desktop app profile; Web installations usually use `web`):

```bash
dsh plugin --profile desktop add github:sxfang32/dsh-plugin
```

Make sure the `token-lens` plugin is enabled after installation. Once **Token usage** appears in the sidebar, you are ready to go. If the DSH client has not refreshed yet, reopen or refresh the DSH window.

### Option B — install from local source

```bash
git clone https://github.com/sxfang32/dsh-plugin.git
dsh plugin --profile desktop add /absolute/path/to/dsh-plugin
```

### Updating and removal

```bash
# inspect installed bundles / plugin status
dsh plugin --profile desktop list
```

For a Git installation, pin a full commit for updates:

```text
github:sxfang32/dsh-plugin#<40-char-commit>
```

Removing the plugin removes the sidebar entry; it does not delete your DSH session logs. If you configured model price overrides, clean them up according to your DSH configuration workflow.

## How the data is collected

The Host entry point is `index.js`; the pure aggregation logic lives in `src/host/usage.js`. It only reads local data through public DSH services:

1. `ctx.sessionController.list({}, signal)` returns summaries of the currently visible sessions. Blank sessions and sessions whose summary already reports zero usage are skipped.
2. Candidate sessions are read with `ctx.sessionQuery.observeSession(id, { projectionMode: 'none' })`. Events are folded into usage samples **immediately** and the observation is released; at most 5 readers run concurrently.
3. Folding follows the same rules as DSH's `tokenUsage` projection:
   - Usage samples come from `assistant/attempt` and `assistant/message` events. `assistant/message.data.usage` takes precedence; otherwise the last `usage` chunk in `stream` is used.
   - A newer sample for the same `turn/step` replaces the old one; `llm/retry-started` closes the replacement slot for the current `turn/step`, so retried attempts add instead of replace.
   - Model attribution prefers `assistant/message.message.source` (provider/model), falling back to the latest `request/header`.
4. Each sample is mapped to a local calendar day by **event time**, not by session creation date. Session titles come from the latest `session/title` event.
5. The data window is loaded on demand: it covers the selected range, the previous period of equal length, the current calendar month when a budget is configured, and a small timezone margin (up to the 185-day limit).

Metric definitions:

- Input tokens = uncached input + cache read + cache write
- Output tokens = output
- Total = input + output
- Cache hit rate = cache read / input tokens
- Turns = distinct `turn` values with settled usage in the current range/model filter (falls back to `step` when `turn` is missing)

### Loading behavior and boundaries

- The default 30-day view reads only sessions updated in the last 65 days. Switching to a larger range loads it in place on the page (cancellable; a failure keeps the previous view).
- Snapshots are cached per data window for 20 seconds; an already cached wider window is reused directly. The refresh button forces a re-read of the current range.
- Full raw logs are not retained; they are folded immediately while reading.
- If a session cannot be read, it is reported as a warning and the page shows a visible notice that the statistics may be incomplete; other sessions are still shown.
- “Today” is a partial local day. The daily average uses the full number of days in the range, so it is naturally lower when looking at today.
- Only currently visible sessions are counted. Subagent/side sessions in that list count too, and each usage sample is counted once. With a model filter, a multi-model session contributes only its samples for the selected model.
- **Account** means the provider route recorded on the session event (`provider`). DSH does not record which raw API key served a call, so different routes (for example `deepseek-official` vs `zai`) are separated, while rotating several keys under the same route cannot be distinguished. Display names come from DSH's provider list when available (e.g. DeepSeek API, Z.AI), with a fallback alias for common providers.

## Privacy and security

- The page makes **no network requests** and uploads no session content; all aggregation happens locally.
- The Host's `connection.rpc.handle('/token-lens', …)` channel only accepts `peer.principal.kind === 'owner'`; other callers get `token-lens/forbidden`.
- Sessions and events are read-only. Token Lens never renames, deletes, or sends sessions. It changes your profile only when you explicitly save settings from its settings dialog, and then writes only Token Lens' own config through the DSH config editor.
- Page data contains only session titles, timestamps, model/provider identifiers, and usage buckets — never message bodies.
- The page runs in a Shadow DOM with a React slot component lifecycle; on unmount it aborts requests, removes observers, and clears its resources.

## Optional: configure model prices

**Cost estimation is disabled by default.** There are no built-in “demo prices.” Without configuration, the cost KPI shows `—`, the model panel's Cost view is disabled, and the drawer explains that prices are not configured. Once prices are configured, you get estimated cost, cache savings, a cost view for models, and itemized cost in the drawer.

Prices are in **CNY per million tokens**. Keys may be bare model IDs or `provider/model` (the latter wins). In current DSH versions, override the `token-lens` bundle row's config in your profile's `cordis.patch.yml` (the available configuration UI may vary by DSH version):

```yaml
# Example — not bundled defaults; verify current prices before using.
# Example — not bundled defaults; verify current prices before using.
- id: token-lens
  config:
    usdToCny: 6.706
    # budgets: { monthly: 200, accounts: { zai: 50 } }
    # aliases: { accounts: { zai: Z.AI 备用 } }
    prices:
      deepseek-flash:
        uncachedInput: 2
        cacheRead: 0.04
        cacheWrite: 2
        output: 8
        offPeak:
          uncachedInput: 1
          cacheRead: 0.02
          cacheWrite: 1
          output: 4
      deepseek-v4-pro:
        uncachedInput: 9
        cacheRead: 0.30
        cacheWrite: 9
        output: 27
        offPeak:
          uncachedInput: 4.5
          cacheRead: 0.15
          cacheWrite: 4.5
          output: 13.5
      glm-5.4:
        currency: USD
        uncachedInput: 1.4
        cacheRead: 0.26
        cacheWrite: 1.4
        output: 4.4
```
```

**Flat or time-of-use rates, with optional USD conversion.** Each model normally has one rate per token bucket. A price entry may also set `currency: "USD"` (converted with `usdToCny`) and/or an `offPeak` rate table. If `offPeak` is present, Token Lens uses DeepSeek's Beijing-time schedule: weekdays 09:00–12:00 and 14:00–18:00 are peak, all other hours are off-peak. Statutory-holiday exceptions are not modelled, so this remains an estimate. [docs/pricing.example.yml](docs/pricing.example.yml) contains a dated, ready-to-adapt table based on official list prices from 2026-12-18 (DeepSeek peak + off-peak; Z.AI USD with `usdToCny: 6.706`). The settings dialog's “填入官方参考价” button loads the same dated preset; check current prices and your own plan before saving it. Budgets are CNY calendar-month limits; account and workspace aliases are display-only. All three live under the same `token-lens` config and can be edited there or in the settings dialog.

- All four fields must be present and non-negative; models with missing or invalid rates are unpriced.
- With partial pricing, the cost KPI says “some models are not priced” and only priced samples are summed. Unpriced models show `—`, never `¥0.00`.
- A session containing unpriced samples is clearly marked as an incomplete cost estimate.
- Cost is based only on these token buckets and the configured rates. It excludes subscriptions, minimums, discounts, and live exchange-rate feeds; the actual invoice prevails.

## Development

Runtime files:

- `index.js` — Host entry point, registers the usage RPC
- `src/host/usage.js` — pure aggregation helpers (tested separately)
- `src/client/{template.html,styles.css,app.js,entry.js}` — Client source
- `client.js` — single-file Client bundle generated by `scripts/build-client.mjs`
- `locale/{zh,en}.json`, `icon.svg` — plugin manager display metadata

```bash
npm install            # playwright-core for the UI checks
npm run build          # regenerate client.js
npm test               # Host aggregation and RPC tests (21)
npm run test:ui        # component-level interaction checks (26; requires Chrome)
node --check index.js && node --check client.js
```

`tests/verify-client.mjs` mounts `src/client/app.js` in a Shadow DOM with a mocked RPC and sample snapshots, then runs headless Chrome checks for loading/retries, real-data aggregation, filters, charts, table, drawer, pricing, workspaces, session origins, budgets, time-of-use costs, CSV/report export, theme, on-demand loading, and container responsiveness. It uses copies of DSH's native theme tokens in `tests/fixtures/dsh-theme` as test fixtures and is **not** an end-to-end UI test inside an installed DSH. `tests/*.test.mjs` cover Host folding, model attribution, windows, range loading, owner checks, caching, settings editing, and errors.

This repository contains no real user session data; tests use synthetic fixtures.

## Known limitations

- The current release has passed Host unit tests, Client component checks, and local Host aggregation on an installed plugin. **The UI has been checked in component tests and local previews; report any DSH-window layout issue.** If you find layout or interaction issues, please open an issue or PR.
- The first 90-day load scans sessions updated in the last 185 days; on machines with a large history it can take around ten seconds (there is no persistent per-session detail index yet). The 30-day view is usually about 0.3 seconds, depending on hardware and corpus.
- Maximum data window is 185 days and the UI supports up to 90 days; older history is not shown.
- Most UI copy is currently Chinese; sidebar labels and plugin metadata are available in Chinese and English.
- Cost is an optional, user-configured estimate, not a bill.
- Accounts follow provider routes. Multiple API keys under the same provider route, or usage outside DSH, are not distinguishable.
- Old logs without `usage` events are not estimated.
- Built for DSH `0.3.0-rc.3`; after upgrading DSH, check compatibility against `engines.dsh`.

## License

[MIT](LICENSE) © 2026 sxfang32

Token Lens is a community project, not an official DeepSeek product.
