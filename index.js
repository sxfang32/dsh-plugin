import {
  DAY_MS,
  HISTORY_DAYS,
  buildSnapshot,
  foldSessionUsage,
  normalizeAliases,
  normalizeBudgets,
  normalizePrices,
  usageTotal,
} from './src/host/usage.js';

/** Host-side dependencies needed before a snapshot can be built. */
export const inject = ['sessionController', 'sessionQuery'];

const CHANNEL = '/token-lens';
const METHOD = 'summary';
const CACHE_TTL_MS = 20_000;
const READ_CONCURRENCY = 5;

function usageHint(summary) {
  const value = summary?.projections?.values?.tokenUsage;
  return value && typeof value === 'object' ? value : null;
}

function titleHint(summary) {
  const value = summary?.projections?.values?.title;
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && typeof value.title === 'string') return value.title;
  return undefined;
}

async function mapLimit(items, limit, worker, signal) {
  const results = new Array(items.length);
  let cursor = 0;
  const run = async () => {
    while (true) {
      signal?.throwIfAborted?.();
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}

/**
 * @param {object} ctx Cordis Host context.
 * @param {{ prices?: Record<string, {uncachedInput:number, cacheRead:number, cacheWrite:number, output:number}> }} [config]
 */
export function apply(ctx, config = {}) {
  const prices = normalizePrices(config?.prices);
  const budgets = normalizeBudgets(config?.budgets);
  const aliases = normalizeAliases(config?.aliases);
  const usdToCny = Number.isFinite(config?.usdToCny) && config.usdToCny > 0 ? config.usdToCny : null;
  const caches = new Map();
  const inflights = new Map();

  async function readSnapshot(signal, windowDays = HISTORY_DAYS) {
    const startedAt = Date.now();
    const list = await ctx.sessionController.list({}, signal);
    const summaries = Array.isArray(list?.items) ? list.items : [];
    const cutoff = startedAt - windowDays * DAY_MS;
    const candidates = [];

    for (const summary of summaries) {
      if (!summary || summary.blank === true) continue;
      if (Number.isFinite(summary.updatedAt) && summary.updatedAt < cutoff) continue;
      const hint = usageHint(summary);
      if (hint && usageTotal({
        uncachedInputTokens: Number(hint.uncachedInputTokens) || 0,
        cacheReadTokens: Number(hint.cacheReadTokens) || 0,
        cacheWriteTokens: Number(hint.cacheWriteTokens) || 0,
        outputTokens: Number(hint.outputTokens) || 0,
      }) === 0) continue;
      candidates.push(summary);
    }

    const entries = [];
    const warnings = [];
    let readCount = 0;
    await mapLimit(candidates, READ_CONCURRENCY, async (summary) => {
      const id = summary.sessionId;
      try {
        const observation = await ctx.sessionQuery.observeSession(id, {
          signal,
          projectionMode: 'none',
        });
        try {
          const folded = foldSessionUsage(observation.events);
          readCount += 1;
          entries.push({
            id,
            title: titleHint(summary),
            updatedAt: summary.updatedAt,
            origin: summary.origin,
            session: observation.header,
            folded,
          });
        } finally {
          observation?.[Symbol.dispose]?.();
        }
      } catch (error) {
        warnings.push({
          code: 'session-read-failed',
          sessionId: id,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }, signal);

    const providerNames = {};
    try {
      const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined;
      if (llm && typeof llm.listProviders === 'function') {
        const providers = await llm.listProviders();
        for (const provider of Array.isArray(providers) ? providers : []) {
          if (provider && typeof provider.id === 'string' && provider.id) {
            const display = typeof provider.name === 'string' && provider.name.trim() ? provider.name.trim() : provider.id;
            providerNames[provider.id] = display;
          }
        }
      }
    } catch {
      // Provider display names are optional decoration; provider ids still identify accounts.
    }

    const snapshot = buildSnapshot(entries, {
      now: Date.now(),
      windowDays,
      prices,
      warnings,
      providerNames,
      budgets,
      aliases,
      usdToCny,
    });
    snapshot.stats = {
      durationMs: Math.max(0, Date.now() - startedAt),
      windowDays,
      listed: summaries.length,
      candidates: candidates.length,
      read: readCount,
      readFailed: warnings.length,
    };
    return snapshot;
  }

  async function loadSnapshot(refresh, signal, windowDays = HISTORY_DAYS) {
    if (!refresh) {
      for (const [cachedDays, entry] of caches) {
        if (cachedDays >= windowDays && Date.now() - entry.at < CACHE_TTL_MS) return entry.value;
      }
    }
    const existing = inflights.get(windowDays);
    if (existing) return existing;
    const pending = readSnapshot(signal, windowDays)
      .then((value) => {
        caches.set(windowDays, { at: Date.now(), value });
        return value;
      })
      .finally(() => {
        inflights.delete(windowDays);
      });
    inflights.set(windowDays, pending);
    return pending;
  }

  const handler = async (method, payload, signal, peer) => {
    if (peer?.principal?.kind !== 'owner') {
      return {
        ok: false,
        error: {
          code: 'token-lens/forbidden',
          message: 'Token Lens requires owner access.',
          details: {},
        },
      };
    }
    if (method === 'saveSettings') {
      try {
        const data = payload?.settings;
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          return {
            ok: false,
            error: { code: 'token-lens/invalid-settings', message: '缺少设置内容。', details: {} },
          };
        }
        const editor = typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined;
        const entry = ctx.fiber?.entry;
        if (!editor || typeof editor.edit !== 'function' || !entry) {
          return {
            ok: false,
            error: { code: 'token-lens/settings-unavailable', message: '当前 DSH 不支持在页面内保存设置。', details: {} },
          };
        }
        const next = {};
        if (Object.hasOwn(data, 'prices')) {
          if (!data.prices || typeof data.prices !== 'object' || Array.isArray(data.prices)) {
            return { ok: false, error: { code: 'token-lens/invalid-prices', message: '价格配置必须是对象。', details: {} } };
          }
          const normalized = normalizePrices(data.prices);
          if (Object.keys(normalized).length !== Object.keys(data.prices).length) {
            return {
              ok: false,
              error: { code: 'token-lens/invalid-prices', message: '价格配置无效：每个模型需要四个非负单价；币种只能是 CNY 或 USD。', details: {} },
            };
          }
          next.prices = normalized;
        }
        if (Object.hasOwn(data, 'usdToCny')) {
          if (data.usdToCny !== null && (!Number.isFinite(data.usdToCny) || data.usdToCny <= 0)) {
            return { ok: false, error: { code: 'token-lens/invalid-rate', message: '美元汇率必须是正数，或留空。', details: {} } };
          }
          next.usdToCny = data.usdToCny;
        }
        if (Object.hasOwn(data, 'budgets')) next.budgets = normalizeBudgets(data.budgets);
        if (Object.hasOwn(data, 'aliases')) next.aliases = normalizeAliases(data.aliases);
        await editor.edit(entry, (current) => ({ ...current, ...next }));
        return { ok: true, value: { saved: Object.keys(next) } };
      } catch (error) {
        if (signal?.aborted) throw error;
        return {
          ok: false,
          error: { code: 'token-lens/save-failed', message: error instanceof Error ? error.message : String(error), details: {} },
        };
      }
    }
    if (method !== METHOD) {
      return {
        ok: false,
        error: {
          code: 'token-lens/unknown-method',
          message: `Unknown method: ${String(method)}`,
          details: {},
        },
      };
    }
    try {
      signal?.throwIfAborted?.();
      const rangeDays = payload?.rangeDays === 7 || payload?.rangeDays === 30 || payload?.rangeDays === 90
        ? payload.rangeDays
        : null;
      const requestedWindow = Number.isFinite(payload?.windowDays)
        ? Math.max(1, Math.min(HISTORY_DAYS, Math.floor(payload.windowDays)))
        : null;
      const windowDays = requestedWindow ?? (rangeDays === null ? HISTORY_DAYS : Math.min(HISTORY_DAYS, rangeDays * 2 + 5));
      const value = await loadSnapshot(payload?.refresh === true, signal, windowDays);
      return { ok: true, value };
    } catch (error) {
      if (signal?.aborted) throw error;
      return {
        ok: false,
        error: {
          code: 'token-lens/summary-failed',
          message: error instanceof Error ? error.message : String(error),
          details: {},
        },
      };
    }
  };

  ctx.inject(['connection', 'webServer'], (scope) => {
    scope.connection.rpc.handle(CHANNEL, handler);

  });
}
