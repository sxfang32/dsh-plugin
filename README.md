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

DSH's built-in usage view tells you what the current session has used. Token Lens answers the longer-term questions: **over the last 30 or 90 days, which sessions, models, dates, and token types consumed the most?** Every number comes from real local DSH session logs. There is no demo data and no fabricated pricing.

- **Entry point**: after installation, **Token usage** (Chinese UI: Token 用量) appears in the DSH sidebar and opens a full dashboard.
- **7 / 30 / 90-day ranges** plus an “all models / single model” filter. The filter applies to the whole page, including the session drawer.
- **Hero overview**: total tokens, comparison with the previous period of the same length, daily average, peak day, sessions with usage, and a sparkline you can explore with a mouse or keyboard.
- **KPIs**: input tokens, output tokens, cache hit rate, and cost (only estimated when prices are configured).
- **Trends**: stacked / cumulative modes, legend toggles, keyboard navigation through data points; click (or press Enter) on a date/week bar to filter the session table. Date-bar filtering affects **only** the table and never silently changes the headline totals.
- **Usage composition**: a donut for uncached input, cache read, cache write, and output; each slice can be focused.
- **Accounts (provider routes)**: an account filter and per-account totals. Model options are grouped by account, and the same model used through two provider routes is counted separately. Account labels appear on model rows, table rows, CSV, and the session drawer; sessions that span accounts show a `+N` label.
- **Model breakdown**: token / cost views, per-account summary pills, and model rows tagged with their account; click a model or account to focus the page.
- **Session table**: search, sort, pagination, CSV export; narrow content areas switch to a card layout that keeps sorting available.
- **Session details**: a per-turn usage chart (with an expandable data table), composition, stats, and a cost breakdown. Long sessions show the latest 16 turns and state the total turn count.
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
5. The data window is loaded on demand: 7 days → last 19 days, 30 days → last 65 days, 90 days → last 185 days (the selected range + the previous period of equal length + a small timezone margin).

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
- Sessions and events are read-only. Token Lens never renames, deletes, or sends sessions and does not modify your profile.
- Page data contains only session titles, timestamps, model/provider identifiers, and usage buckets — never message bodies.
- The page runs in a Shadow DOM with a React slot component lifecycle; on unmount it aborts requests, removes observers, and clears its resources.

## Optional: configure model prices

**Cost estimation is disabled by default.** There are no built-in “demo prices.” Without configuration, the cost KPI shows `—`, the model panel's Cost view is disabled, and the drawer explains that prices are not configured. Once prices are configured, you get estimated cost, cache savings, a cost view for models, and itemized cost in the drawer.

Prices are in **CNY per million tokens**. Keys may be bare model IDs or `provider/model` (the latter wins). In current DSH versions, override the `token-lens` bundle row's config in your profile's `cordis.patch.yml` (the available configuration UI may vary by DSH version):

```yaml
# Example — not bundled defaults; verify current prices before using.
- id: token-lens
  config:
    prices:
      deepseek-flash:
        uncachedInput: 2
        cacheRead: 0.04
        cacheWrite: 2
        output: 8
      deepseek-v4-pro:
        uncachedInput: 9
        cacheRead: 0.30
        cacheWrite: 9
        output: 27
```

**Flat rates only.** Each model has one rate per token bucket. The estimator does not switch automatically between DeepSeek peak and off-peak pricing, and it does not convert USD to CNY: choose the rates you want and fold any adjustment into the four values. [docs/pricing.example.yml](docs/pricing.example.yml) contains a dated, ready-to-adapt table based on official list prices from 2026-12-18 (DeepSeek peak rates; Z.AI USD converted at the 2026-12-18 CNY central parity of 6.7060). Check current prices and your own plan before using it.

- All four fields must be present and non-negative; models with missing or invalid rates are unpriced.
- With partial pricing, the cost KPI says “some models are not priced” and only priced samples are summed. Unpriced models show `—`, never `¥0.00`.
- A session containing unpriced samples is clearly marked as an incomplete cost estimate.
- Cost is based only on these token buckets and the configured rates. It excludes subscriptions, minimums, discounts, and automatic exchange-rate conversion; the actual invoice prevails.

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
npm test               # Host aggregation and RPC tests (18)
npm run test:ui        # component-level interaction checks (21; requires Chrome)
node --check index.js && node --check client.js
```

`tests/verify-client.mjs` mounts `src/client/app.js` in a Shadow DOM with a mocked RPC and sample snapshots, then runs headless Chrome checks for loading/retries, real-data aggregation, filters, charts, table, drawer, pricing, CSV, theme, on-demand loading, and container responsiveness. It uses copies of DSH's native theme tokens in `tests/fixtures/dsh-theme` as test fixtures and is **not** an end-to-end UI test inside an installed DSH. `tests/*.test.mjs` cover Host folding, model attribution, windows, range loading, owner checks, caching, and errors.

This repository contains no real user session data; tests use synthetic fixtures.

## Known limitations

- The current release has passed Host unit tests, Client component checks, and local Host aggregation on an installed plugin. **A hands-on visual/click review inside a real DSH window is still pending.** If you find layout or interaction issues, please open an issue or PR.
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
