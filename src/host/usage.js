/**
 * Pure token-accounting helpers for the Token Lens Host half.
 *
 * The fold mirrors the durable part of @deepseek-ai/dsh-token-meter's
 * tokenUsage projection: an assistant/attempt or assistant/message event
 * contributes the last usage sample of its step, a later sample of the same
 * turn/step replaces it, and llm/retry-started closes that replacement slot.
 */

export const HISTORY_DAYS = 185;
export const DAY_MS = 86_400_000;

const ZERO_USAGE = Object.freeze({
  uncachedInputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
});

/** Convert a provider-reported TokenUsage object into Token Lens buckets. */
export function normalizeUsage(raw) {
  if (raw === null || typeof raw !== 'object') return null;
  const read = (value) => {
    if (value === undefined) return 0;
    return Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
  };
  const uncachedInputTokens = read(raw.inputTokens ?? raw.uncachedInputTokens);
  const outputTokens = read(raw.outputTokens);
  const cacheReadTokens = read(raw.cacheReadTokens);
  const cacheWriteTokens = read(raw.cacheWriteTokens);
  if ([uncachedInputTokens, outputTokens, cacheReadTokens, cacheWriteTokens].includes(null)) return null;
  return { uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens };
}

/** Total Token count for one normalized usage object. */
export function usageTotal(usage) {
  return usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens;
}

/** Normalize the optional user-supplied price table (CNY per million tokens). */
export function normalizePrices(raw) {
  const prices = {};
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return prices;
  const readRate = (value) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const read = (field) => {
      const number = value[field];
      return Number.isFinite(number) && number >= 0 ? number : undefined;
    };
    const uncachedInput = read('uncachedInput');
    const cacheRead = read('cacheRead');
    const cacheWrite = read('cacheWrite');
    const output = read('output');
    return [uncachedInput, cacheRead, cacheWrite, output].some((number) => number === undefined)
      ? undefined
      : { uncachedInput, cacheRead, cacheWrite, output };
  };
  for (const [key, value] of Object.entries(raw)) {
    const model = String(key).trim();
    if (!model || value === null || typeof value !== 'object') continue;
    const rate = readRate(value);
    if (!rate) continue;
    if (value.currency !== undefined) {
      if (value.currency !== 'CNY' && value.currency !== 'USD') continue;
      rate.currency = value.currency;
    }
    if (value.offPeak !== undefined) {
      const offPeak = readRate(value.offPeak);
      if (offPeak) rate.offPeak = offPeak;
    }
    prices[model] = rate;
  }
  return prices;
}

/** Look up a rate by "provider/model" first, then by bare model id. */
export function rateFor(prices, provider, model) {
  if (!prices || !model) return undefined;
  return prices[`${provider}/${model}`] ?? prices[model];
}

/** Normalize optional budgets (CNY; monthly total and per-provider monthly limits). */
export function normalizeBudgets(raw) {
  const budgets = { monthly: 0, accounts: {} };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return budgets;
  if (Number.isFinite(raw.monthly) && raw.monthly >= 0) budgets.monthly = raw.monthly;
  if (raw.accounts && typeof raw.accounts === 'object' && !Array.isArray(raw.accounts)) {
    for (const [provider, value] of Object.entries(raw.accounts)) {
      if (typeof provider === 'string' && provider.trim() && Number.isFinite(value) && value >= 0) {
        budgets.accounts[provider.trim()] = value;
      }
    }
  }
  return budgets;
}

/** Normalize optional display aliases for provider routes and workspace paths. */
export function normalizeAliases(raw) {
  const aliases = { accounts: {}, workspaces: {} };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return aliases;
  for (const group of ['accounts', 'workspaces']) {
    if (!raw[group] || typeof raw[group] !== 'object' || Array.isArray(raw[group])) continue;
    for (const [key, value] of Object.entries(raw[group])) {
      if (typeof key === 'string' && key.trim() && typeof value === 'string' && value.trim()) {
        aliases[group][key.trim()] = value.trim();
      }
    }
  }
  return aliases;
}

function lastStreamUsage(stream) {
  if (!Array.isArray(stream)) return null;
  for (let index = stream.length - 1; index >= 0; index -= 1) {
    const record = stream[index];
    if (record?.type === 'chunk' && record.chunk?.type === 'usage') {
      return normalizeUsage(record.chunk.usage);
    }
  }
  return null;
}

/** Return the durable usage sample carried by a model settlement event. */
export function usageFromEvent(event) {
  if (!event || (event.type !== 'assistant/attempt' && event.type !== 'assistant/message')) return null;
  if (event.type === 'assistant/message' && event.data?.usage !== undefined) {
    return normalizeUsage(event.data.usage);
  }
  return lastStreamUsage(event.data?.stream);
}

/**
 * Fold one session log into retained usage samples.
 *
 * @param {ReadonlyArray<object>} events raw session events in seq order.
 * @returns {{title: string|null, samples: Array<{t:number,turn:number|null,step:number|null,provider:string,model:string,usage:object}>, lastEventAt: number}}
 */
export function foldSessionUsage(events) {
  const samples = [];
  let title = null;
  let lastEventAt = 0;
  let currentProvider = '';
  let currentModel = '';
  let lastIndex = -1;
  let lastTurn;
  let lastStep;

  for (const event of events ?? []) {
    if (!event || typeof event !== 'object') continue;
    if (Number.isFinite(event.time)) lastEventAt = Math.max(lastEventAt, event.time);

    if (event.type === 'session/title') {
      const nextTitle = event.data?.title;
      if (typeof nextTitle === 'string' && nextTitle.trim()) title = nextTitle.trim();
      continue;
    }

    if (event.type === 'request/header') {
      const config = event.data?.header?.config;
      if (typeof config?.provider === 'string') currentProvider = config.provider;
      if (typeof config?.model === 'string') currentModel = config.model;
      continue;
    }

    if (event.type === 'llm/retry-started') {
      if (lastIndex >= 0 && event.data?.turn === lastTurn && event.data?.step === lastStep) {
        lastIndex = -1;
      }
      continue;
    }

    if (event.type !== 'assistant/attempt' && event.type !== 'assistant/message') continue;
    const usage = usageFromEvent(event);
    if (!usage || !Number.isFinite(event.time)) continue;

    const turn = Number.isFinite(event.data?.turn) ? event.data.turn : null;
    const step = Number.isFinite(event.data?.step) ? event.data.step : null;
    const source = event.type === 'assistant/message' ? event.data?.message?.source : undefined;
    const provider = typeof source?.provider === 'string' ? source.provider : currentProvider;
    const model = typeof source?.model === 'string' ? source.model : currentModel;
    const sample = { t: event.time, turn, step, provider, model, usage };
    const replacesLast = lastIndex >= 0 && turn === lastTurn && step === lastStep;
    if (replacesLast) samples[lastIndex] = sample;
    else samples.push(sample);
    lastIndex = samples.length - 1;
    lastTurn = turn;
    lastStep = step;
  }

  return { title, samples, lastEventAt };
}

/**
 * Build the wire snapshot from already-read session logs.
 *
 * @param {ReadonlyArray<{id?:string,title?:string,updatedAt?:number,origin?:string,log:{session:object,events:ReadonlyArray<object>}|null}>} entries
 * @param {{now?:number,windowDays?:number,prices?:Record<string,object>,warnings?:Array<object>}} options
 */
export function buildSnapshot(entries, options = {}) {
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const windowDays = Math.max(1, Math.floor(options.windowDays ?? HISTORY_DAYS));
  const cutoff = now - windowDays * DAY_MS;
  const sessions = [];

  for (const entry of entries ?? []) {
    const log = entry?.log;
    const folded = entry?.folded && Array.isArray(entry.folded.samples)
      ? entry.folded
      : (log && Array.isArray(log.events) ? foldSessionUsage(log.events) : null);
    if (!folded) continue;
    const header = entry?.session ?? log?.session ?? {};
    const id = String(header.id ?? entry.id ?? '');
    if (!id) continue;
    const createdAt = Number.isFinite(header.createdAt) ? header.createdAt : (Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0);
    const samples = folded.samples.filter((sample) => sample.t >= cutoff && usageTotal(sample.usage) > 0);
    if (samples.length === 0) continue;

    const fallbackTitle = typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : null;
    sessions.push({
      id,
      title: folded.title ?? fallbackTitle ?? '未命名会话',
      createdAt,
      lastEventAt: Math.max(folded.lastEventAt || 0, createdAt),
      origin: header.origin ?? entry.origin ?? null,
      cwd: typeof header.cwd === 'string' && header.cwd.trim() ? header.cwd.trim() : null,
      parentSession: typeof header.parentSession === 'string' ? header.parentSession : null,
      agentPreset: typeof header.agentPreset === 'string' ? header.agentPreset : null,
      samples,
    });
  }

  sessions.sort((left, right) => right.lastEventAt - left.lastEventAt);
  const prices = options.prices && typeof options.prices === 'object' ? options.prices : {};
  const providerNames = options.providerNames && typeof options.providerNames === 'object' ? options.providerNames : {};
  const budgets = normalizeBudgets(options.budgets);
  const aliases = normalizeAliases(options.aliases);
  const usdToCny = Number.isFinite(options.usdToCny) && options.usdToCny > 0 ? options.usdToCny : null;
  return {
    version: 1,
    generatedAt: now,
    historyDays: windowDays,
    pricingEnabled: Object.keys(prices).length > 0,
    prices,
    providerNames,
    usdToCny,
    budgets,
    aliases,
    sessions,
    warnings: Array.isArray(options.warnings) ? options.warnings : [],
  };
}

export { ZERO_USAGE };
