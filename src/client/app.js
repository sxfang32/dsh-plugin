function mountTokenLens(root, options) {
  'use strict';

  const rpcCall = options.call;
  if (typeof rpcCall !== 'function') throw new Error('Token Lens requires an RPC loader.');
  const saveSettingsRpc = typeof options.saveSettings === 'function' ? options.saveSettings : null;

  const styleEl = document.createElement('style');
  styleEl.textContent = options.css || '';
  root.appendChild(styleEl);
  const app = document.createElement('div');
  app.className = 'tl-app';
  root.appendChild(app);
  const $ = (selector) => app.querySelector(selector);
  const $$ = (selector) => Array.from(app.querySelectorAll(selector));
  const template = options.template || '';

  let disposed = false;
  let requestController = null;
  let resizeObserver = null;
  let themeObserver = null;
  let uiReady = false;

  const SERIES = [
    { key: 'uncachedInput', label: '未缓存输入', field: 'uncachedInputTokens', varName: '--s-uncached' },
    { key: 'cacheRead', label: '缓存读取', field: 'cacheReadTokens', varName: '--s-cache' },
    { key: 'cacheWrite', label: '缓存写入', field: 'cacheWriteTokens', varName: '--s-write' },
    { key: 'output', label: '输出', field: 'outputTokens', varName: '--s-output' },
  ];
  const SERIES_BY_KEY = Object.fromEntries(SERIES.map((s) => [s.key, s]));

  const DAYS_IN_HISTORY = 185;
  const PAGE_SIZE = 8;
  const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  const SESSION_TYPES = [
    { id: 'all', label: '全部会话' },
    { id: 'main', label: '主会话' },
    { id: 'subagent', label: '子代理' },
    { id: 'branch', label: '侧会话与回滚' },
  ];
  const PROVIDER_FALLBACK_NAMES = {
    'deepseek-official': 'DeepSeek API',
    'deepseek-account': 'DeepSeek Account',
    zai: 'Z.AI',
  };
  const AUTO_REFRESH_STORAGE_KEY = 'token-lens.autoRefreshSeconds';
  // Official public list prices captured on 2026-12-18. This is a convenience preset,
  // not a built-in price: the user chooses whether to fill and save it.
  const OFFICIAL_PRICE_PRESET = {
    usdToCny: 6.706,
    prices: {
      'deepseek-flash': {
        uncachedInput: 2, cacheRead: 0.04, cacheWrite: 2, output: 8,
        offPeak: { uncachedInput: 1, cacheRead: 0.02, cacheWrite: 1, output: 4 },
      },
      'deepseek-v4-flash': {
        uncachedInput: 2, cacheRead: 0.04, cacheWrite: 2, output: 8,
        offPeak: { uncachedInput: 1, cacheRead: 0.02, cacheWrite: 1, output: 4 },
      },
      'deepseek-v4-flash-vision-exp': {
        uncachedInput: 2, cacheRead: 0.04, cacheWrite: 2, output: 8,
        offPeak: { uncachedInput: 1, cacheRead: 0.02, cacheWrite: 1, output: 4 },
      },
      'deepseek-v4-pro': {
        uncachedInput: 9, cacheRead: 0.30, cacheWrite: 9, output: 27,
        offPeak: { uncachedInput: 4.5, cacheRead: 0.15, cacheWrite: 4.5, output: 13.5 },
      },
      'glm-5.3-flash': {
        currency: 'USD', uncachedInput: 0.15, cacheRead: 0.03, cacheWrite: 0.15, output: 0.50,
      },
      'glm-5.4': {
        currency: 'USD', uncachedInput: 1.40, cacheRead: 0.26, cacheWrite: 1.40, output: 4.40,
      },
    },
  };

  let TODAY = startOfDay(new Date());
  let DAYS = [];
  let ALL_SESSIONS = [];
  let MODELS = [];
  let MODEL_BY_ID = {};
  let ACCOUNTS = [];
  let WORKSPACES = [];
  let PRICES = {};
  let PRICING_ENABLED = false;
  let USD_TO_CNY = null;
  let BUDGETS = { monthly: 0, accounts: {} };
  let DATA_META = { generatedAt: 0, warnings: 0, stats: null, windowDays: 0, providerNames: {}, aliases: { accounts: {}, workspaces: {} } };

  /* ========================================================================
     State
     ======================================================================== */

  const state = {
    range: 30,
    rangeMode: 'preset',
    rangeEndIdx: null,
    rangeMonth: null,
    account: 'all',
    model: 'all',
    workspace: 'all',
    sessionType: 'all',
    modelMetric: 'tokens',
    trendMode: 'daily',
    trendMetric: 'tokens',
    comparePrevious: false,
    expandedWorkspace: null,
    hiddenSeries: new Set(),
    hoverIndex: null,
    selectedBucket: null,
    sliceHover: null,
    slicePinned: null,
    sortKey: 'date',
    sortDir: 'desc',
    search: '',
    page: 1,
    drawerId: null,
    drawerOpener: null,
    drawerSession: null,
    focusAfter: null,
    focusChartAfterRender: false,
    announceChart: false,
  };

  let chartGeometry = null;
  let compactViewport = false;
  let redrawFrame = 0;
  let toastTimer = 0;
  let autoRefreshTimer = 0;
  let autoRefreshSeconds = 0;

  /* ========================================================================
     Date & number helpers
     ======================================================================== */

  function startOfDay(date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0, 0);
  }

  function addDays(date, offset) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, 0, 0, 0, 0);
  }

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function dateKey(date) {
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function fmtMonthDay(date) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }

  function fmtShort(date) {
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }

  function fmtFullDate(date) {
    return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${WEEKDAYS[date.getDay()]}`;
  }

  function fmtFullDateTime(timestamp) {
    const date = new Date(timestamp);
    return `${fmtFullDate(date)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }

  function fmtDateTime(timestamp) {
    const date = new Date(timestamp);
    const yearPrefix = date.getFullYear() === TODAY.getFullYear() ? '' : `${date.getFullYear()}年`;
    return `${yearPrefix}${date.getMonth() + 1}月${date.getDate()}日 ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }

  function fmtTime(timestamp) {
    const date = new Date(timestamp);
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }

  function isoDateTime(timestamp) {
    const date = new Date(timestamp);
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }

  function fmtRange(startDate, endDate) {
    const startYear = startDate.getFullYear();
    const endYear = endDate.getFullYear();
    if (startYear !== endYear) {
      return `${startYear}.${pad2(startDate.getMonth() + 1)}.${pad2(startDate.getDate())} — ${endYear}.${pad2(endDate.getMonth() + 1)}.${pad2(endDate.getDate())}`;
    }
    return `${startYear}.${pad2(startDate.getMonth() + 1)}.${pad2(startDate.getDate())} — ${pad2(endDate.getMonth() + 1)}.${pad2(endDate.getDate())}`;
  }

  function currentRangeDates() {
    const days = getCurrentDays();
    return { start: days[0]?.date || TODAY, end: days[days.length - 1]?.date || TODAY };
  }

  function rangeShortLabel() {
    if (state.rangeMode === 'month' && state.rangeMonth) {
      const [year, month] = state.rangeMonth.split('-');
      return `${year} 年 ${Number(month)} 月`;
    }
    if (state.rangeMode === 'custom') {
      const { start, end } = currentRangeDates();
      return `${fmtShort(start)}–${fmtShort(end)}`;
    }
    return `${state.range} 天`;
  }

  function rangeTitle() {
    if (state.rangeMode === 'month' && state.rangeMonth) {
      const year = Number(state.rangeMonth.slice(0, 4));
      const month = Number(state.rangeMonth.slice(5, 7));
      const isThisMonth = TODAY.getFullYear() === year && TODAY.getMonth() + 1 === month;
      return `${year} 年 ${month} 月${isThisMonth ? `（截至 ${fmtMonthDay(TODAY)}）` : ''}`;
    }
    if (state.rangeMode === 'custom') {
      const { start, end } = currentRangeDates();
      return `所选日期 ${fmtMonthDay(start)} – ${fmtMonthDay(end)}`;
    }
    return `最近 ${state.range} 天（含今天）`;
  }

  function rangePhrase() {
    if (state.rangeMode === 'month' && state.rangeMonth) return rangeShortLabel();
    if (state.rangeMode === 'custom') return '所选日期范围';
    return `最近 ${state.range} 天`;
  }

  function rangeSlug() {
    if (state.rangeMode === 'month' && state.rangeMonth) return state.rangeMonth;
    if (state.rangeMode === 'custom') {
      const { start, end } = currentRangeDates();
      return `${dateKey(start)}_${dateKey(end)}`;
    }
    return `${state.range}d`;
  }

  function fmtDuration(totalSeconds) {
    const seconds = Math.max(0, Math.round(totalSeconds));
    if (seconds < 60) return `${seconds} 秒`;
    if (seconds >= 86_400) {
      const days = Math.floor(seconds / 86_400);
      const hours = Math.floor((seconds % 86_400) / 3_600);
      return `${days} 天 ${hours} 小时`;
    }
    if (seconds >= 3_600) {
      return `${Math.floor(seconds / 3_600)} 小时 ${Math.floor((seconds % 3_600) / 60)} 分`;
    }
    return `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
  }

  function formatInteger(value) {
    return Math.round(Math.max(0, Number(value) || 0)).toLocaleString('en-US');
  }

  function formatMoney(value) {
    const amount = Number(value) || 0;
    return `¥${amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function formatPrice(value) {
    return Number(value).toLocaleString('en-US', { maximumFractionDigits: 2 });
  }

  function formatPercent(fraction, digits = 1) {
    const value = Number(fraction);
    if (!Number.isFinite(value)) return '—';
    return `${(Math.max(0, value) * 100).toFixed(digits)}%`;
  }

  function niceCeil(value) {
    if (!Number.isFinite(value) || value <= 0) return 1;
    const exponent = 10 ** Math.floor(Math.log10(value));
    const fraction = value / exponent;
    let nice;
    if (fraction <= 1) nice = 1;
    else if (fraction <= 2) nice = 2;
    else if (fraction <= 2.5) nice = 2.5;
    else if (fraction <= 5) nice = 5;
    else nice = 10;
    return nice * exponent;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (char) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[char]));
  }

  function zeroUsage() {
    return { uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 };
  }

  function addUsage(left, right) {
    return {
      uncachedInputTokens: left.uncachedInputTokens + right.uncachedInputTokens,
      cacheReadTokens: left.cacheReadTokens + right.cacheReadTokens,
      cacheWriteTokens: left.cacheWriteTokens + right.cacheWriteTokens,
      outputTokens: left.outputTokens + right.outputTokens,
    };
  }

  function inputTokensOf(usage) {
    return usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  }

  function totalTokensOf(usage) {
    return inputTokensOf(usage) + usage.outputTokens;
  }

  function cacheHitOf(usage) {
    const input = inputTokensOf(usage);
    return input > 0 ? usage.cacheReadTokens / input : 0;
  }

  function accountDisplayName(provider) {
    if (!provider || provider === 'unknown') return '未识别账号';
    return DATA_META.aliases?.accounts?.[provider] || DATA_META.providerNames?.[provider] || PROVIDER_FALLBACK_NAMES[provider] || provider;
  }

  function sessionTypeOf(origin) {
    if (origin === 'subagent') return 'subagent';
    if (origin === 'side' || origin === 'rewind') return 'branch';
    return 'main';
  }

  function sessionTypeLabel(type) {
    return SESSION_TYPES.find((entry) => entry.id === type)?.label || '主会话';
  }

  function workspaceIdOf(cwd) {
    return typeof cwd === 'string' && cwd.trim() ? cwd.trim() : '__unknown__';
  }

  function workspaceDisplayName(id) {
    if (id === '__unknown__') return '未归属工作区';
    const alias = DATA_META.aliases?.workspaces?.[id];
    if (alias) return alias;
    const trimmed = id.replace(/[\\/]+$/, '');
    return trimmed.split(/[\\/]/).filter(Boolean).pop() || id;
  }

  function modelKeyFor(provider, model) {
    return `${encodeURIComponent(provider || 'unknown')}/${encodeURIComponent(model || 'unknown')}`;
  }

  function modelName(id) {
    if (id === 'all') return '全部模型';
    return MODEL_BY_ID[id]?.name || id;
  }

  function filterScopeLabel() {
    let label;
    if (state.model !== 'all') {
      const model = MODEL_BY_ID[state.model];
      label = model ? `${model.accountName} · ${model.name}` : state.model;
    } else if (state.account !== 'all') {
      label = `${accountDisplayName(state.account)} · 全部模型`;
    } else {
      label = '全部账号 · 全部模型';
    }
    if (state.workspace !== 'all') label += ` · ${workspaceDisplayName(state.workspace)}`;
    if (state.sessionType !== 'all') label += ` · ${sessionTypeLabel(state.sessionType)}`;
    return label;
  }

  /* ========================================================================
     Real snapshot → client data model
     ======================================================================== */

  function buildCalendarDays(today) {
    const days = [];
    for (let i = DAYS_IN_HISTORY - 1; i >= 0; i -= 1) {
      const date = addDays(today, -i);
      days.push({ index: days.length, key: dateKey(date), date, weekday: date.getDay() });
    }
    return days;
  }

  function normalizeSnapshotUsage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const fields = ['uncachedInputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens'];
    const usage = {};
    for (const field of fields) {
      const value = raw[field] ?? 0;
      if (!Number.isFinite(value) || value < 0) return null;
      usage[field] = Math.trunc(value);
    }
    return usage;
  }

  function normalizeClientPrices(raw) {
    const prices = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return prices;
    const readRate = (value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const fields = ['uncachedInput', 'cacheRead', 'cacheWrite', 'output'];
      const rate = {};
      for (const field of fields) {
        const number = value[field];
        if (!Number.isFinite(number) || number < 0) return null;
        rate[field] = number;
      }
      return rate;
    };
    for (const [key, value] of Object.entries(raw)) {
      if (!value || typeof value !== 'object') continue;
      const rate = readRate(value);
      if (!rate) continue;
      if (value.currency === 'USD' || value.currency === 'CNY') rate.currency = value.currency;
      if (value.offPeak !== undefined) {
        const offPeak = readRate(value.offPeak);
        if (offPeak) rate.offPeak = offPeak;
      }
      const name = String(key).trim();
      if (name) prices[name] = rate;
    }
    return prices;
  }

  function isPeakTimeCst(time) {
    const date = new Date(time + 8 * 3_600_000);
    const day = date.getUTCDay();
    const minutes = date.getUTCHours() * 60 + date.getUTCMinutes();
    return day >= 1 && day <= 5 && ((minutes >= 540 && minutes < 720) || (minutes >= 840 && minutes < 1080));
  }

  function rateFor(provider, model, time = null) {
    if (!PRICING_ENABLED) return null;
    const base = PRICES[`${provider}/${model}`] ?? PRICES[model] ?? null;
    if (!base) return null;
    // Rules that carry a separate off-peak rate follow DeepSeek's Beijing-time public
    // schedule: workday 09:00–12:00 and 14:00–18:00 are peak, all other hours are off-peak.
    // Statutory-holiday exceptions are not modelled.
    if (base.offPeak && time !== null && !isPeakTimeCst(time)) {
      return { ...base, ...base.offPeak, currency: base.currency };
    }
    return base;
  }

  function computeSampleCosts(usage, rate) {
    if (!rate) return { cost: null, savings: null, breakdown: null };
    const fx = rate.currency === 'USD' ? USD_TO_CNY : 1;
    if (!Number.isFinite(fx) || fx <= 0) return { cost: null, savings: null, breakdown: null };
    return {
      cost: (
        usage.uncachedInputTokens * rate.uncachedInput +
        usage.cacheReadTokens * rate.cacheRead +
        usage.cacheWriteTokens * rate.cacheWrite +
        usage.outputTokens * rate.output
      ) / 1e6 * fx,
      savings: (usage.cacheReadTokens * Math.max(0, rate.uncachedInput - rate.cacheRead)) / 1e6 * fx,
      breakdown: {
        uncachedInput: (usage.uncachedInputTokens * rate.uncachedInput) / 1e6 * fx,
        cacheRead: (usage.cacheReadTokens * rate.cacheRead) / 1e6 * fx,
        cacheWrite: (usage.cacheWriteTokens * rate.cacheWrite) / 1e6 * fx,
        output: (usage.outputTokens * rate.output) / 1e6 * fx,
      },
    };
  }

  function buildDataModel(nextSnapshot) {
    TODAY = startOfDay(new Date());
    DAYS = buildCalendarDays(TODAY);
    const dayByKey = new Map(DAYS.map((day) => [day.key, day.index]));

    PRICES = normalizeClientPrices(nextSnapshot?.prices);
    PRICING_ENABLED = nextSnapshot?.pricingEnabled === true && Object.keys(PRICES).length > 0;
    USD_TO_CNY = Number.isFinite(nextSnapshot?.usdToCny) && nextSnapshot.usdToCny > 0 ? nextSnapshot.usdToCny : null;
    const rawBudgets = nextSnapshot?.budgets;
    BUDGETS = {
      monthly: Number.isFinite(rawBudgets?.monthly) && rawBudgets.monthly > 0 ? rawBudgets.monthly : 0,
      accounts: {},
    };
    if (rawBudgets?.accounts && typeof rawBudgets.accounts === 'object') {
      for (const [provider, value] of Object.entries(rawBudgets.accounts)) {
        if (Number.isFinite(value) && value > 0) BUDGETS.accounts[provider] = value;
      }
    }
    const rawAliases = nextSnapshot?.aliases;
    DATA_META = {
      generatedAt: Number.isFinite(nextSnapshot?.generatedAt) ? nextSnapshot.generatedAt : Date.now(),
      warnings: Array.isArray(nextSnapshot?.warnings) ? nextSnapshot.warnings.length : 0,
      stats: nextSnapshot?.stats ?? null,
      windowDays: Number.isFinite(nextSnapshot?.historyDays) ? nextSnapshot.historyDays : 0,
      providerNames: nextSnapshot?.providerNames && typeof nextSnapshot.providerNames === 'object'
        ? nextSnapshot.providerNames
        : {},
      aliases: {
        accounts: rawAliases?.accounts && typeof rawAliases.accounts === 'object' ? rawAliases.accounts : {},
        workspaces: rawAliases?.workspaces && typeof rawAliases.workspaces === 'object' ? rawAliases.workspaces : {},
      },
    };

    const sourceSessions = Array.isArray(nextSnapshot?.sessions) ? nextSnapshot.sessions : [];
    const sessions = [];
    const modelMeta = new Map();
    const accountMeta = new Map();
    const workspaceMeta = new Map();

    for (const source of sourceSessions) {
      if (!source || typeof source !== 'object' || !Array.isArray(source.samples)) continue;
      const sessionId = String(source.id ?? '');
      if (!sessionId) continue;
      const samples = [];
      const origin = source.origin ?? null;
      const sessionType = sessionTypeOf(origin);
      const workspaceId = workspaceIdOf(source.cwd);
      for (const entry of source.samples) {
        const time = Number(entry?.t);
        const usage = normalizeSnapshotUsage(entry?.usage);
        const model = typeof entry?.model === 'string' && entry.model.trim() ? entry.model.trim() : 'unknown';
        if (!Number.isFinite(time) || !usage) continue;
        const dayIndex = dayByKey.get(dateKey(new Date(time)));
        if (dayIndex === undefined) continue;
        const total = totalTokensOf(usage);
        if (total <= 0) continue;
        const provider = typeof entry.provider === 'string' && entry.provider.trim() ? entry.provider.trim() : 'unknown';
        const costs = computeSampleCosts(usage, rateFor(provider, model, time));
        const turn = Number.isFinite(entry.turn) ? entry.turn : null;
        const step = Number.isFinite(entry.step) ? entry.step : null;
        samples.push({
          sessionId,
          t: time,
          dayIndex,
          turn,
          step,
          turnGroup: turn ?? step ?? 0,
          provider,
          model,
          usage,
          total,
          workspace: workspaceId,
          sessionType,
          cost: costs.cost,
          savings: costs.savings,
          breakdown: costs.breakdown,
        });
        const key = modelKeyFor(provider, model);
        const meta = modelMeta.get(key) ?? {
          id: key,
          provider,
          model,
          name: model,
          accountName: accountDisplayName(provider),
          total: 0,
        };
        meta.total += total;
        modelMeta.set(key, meta);
        const account = accountMeta.get(provider) ?? { id: provider, name: accountDisplayName(provider), total: 0 };
        account.total += total;
        accountMeta.set(provider, account);
        const workspace = workspaceMeta.get(workspaceId) ?? { id: workspaceId, name: workspaceDisplayName(workspaceId), total: 0 };
        workspace.total += total;
        workspaceMeta.set(workspaceId, workspace);
      }
      if (samples.length === 0) continue;
      samples.sort((left, right) => left.t - right.t);
      sessions.push({
        id: sessionId,
        title: typeof source.title === 'string' && source.title.trim() ? source.title.trim() : '未命名会话',
        createdAt: Number.isFinite(source.createdAt) ? source.createdAt : samples[0].t,
        lastEventAt: Number.isFinite(source.lastEventAt) ? source.lastEventAt : samples[samples.length - 1].t,
        origin,
        sessionType,
        cwd: typeof source.cwd === 'string' && source.cwd.trim() ? source.cwd.trim() : null,
        workspaceId,
        parentSession: typeof source.parentSession === 'string' ? source.parentSession : null,
        agentPreset: typeof source.agentPreset === 'string' ? source.agentPreset : null,
        samples,
      });
    }

    sessions.sort((left, right) => right.lastEventAt - left.lastEventAt);
    ALL_SESSIONS = sessions;
    MODELS = Array.from(modelMeta.values())
      .sort((left, right) => left.accountName.localeCompare(right.accountName) || left.name.localeCompare(right.name, 'zh-CN'))
      .map((model) => ({
        id: model.id,
        provider: model.provider,
        model: model.model,
        name: model.name,
        accountName: model.accountName,
      }));
    MODEL_BY_ID = Object.fromEntries(MODELS.map((model) => [model.id, model]));
    ACCOUNTS = Array.from(accountMeta.values())
      .sort((left, right) => right.total - left.total || left.name.localeCompare(right.name))
      .map((account) => ({ id: account.id, name: account.name, total: account.total }));
    WORKSPACES = Array.from(workspaceMeta.values()).sort(
      (left, right) => right.total - left.total || left.name.localeCompare(right.name, 'zh-CN') || left.id.localeCompare(right.id),
    );

    if (state.account !== 'all' && !ACCOUNTS.some((account) => account.id === state.account)) state.account = 'all';
    if (state.model !== 'all' && !MODEL_BY_ID[state.model]) state.model = 'all';
    if (state.workspace !== 'all' && !WORKSPACES.some((workspace) => workspace.id === state.workspace)) state.workspace = 'all';
    if (state.sessionType !== 'all' && !SESSION_TYPES.some((entry) => entry.id === state.sessionType)) state.sessionType = 'all';
    if (state.model !== 'all' && state.account !== 'all' && MODEL_BY_ID[state.model].provider !== state.account) {
      state.model = 'all';
    }
    if (state.modelMetric !== 'tokens' && !PRICING_ENABLED) state.modelMetric = 'tokens';
    if (state.trendMetric !== 'tokens' && !PRICING_ENABLED) state.trendMetric = 'tokens';
  }

  function sampleMatchesFilters(
    sample,
    model = state.model,
    account = state.account,
    sessionType = state.sessionType,
    workspace = state.workspace,
  ) {
    if (account !== 'all' && sample.provider !== account) return false;
    if (model !== 'all' && modelKeyFor(sample.provider, sample.model) !== model) return false;
    if (sessionType !== 'all' && sample.sessionType !== sessionType) return false;
    if (workspace !== 'all' && sample.workspace !== workspace) return false;
    return true;
  }

  function collectSamples(startIdx, endIdx, model = 'all', account = 'all', sessionType = 'all', workspace = 'all') {
    if (startIdx > endIdx) return [];
    const output = [];
    for (const session of ALL_SESSIONS) {
      for (const sample of session.samples) {
        if (sample.dayIndex < startIdx || sample.dayIndex > endIdx) continue;
        if (!sampleMatchesFilters(sample, model, account, sessionType, workspace)) continue;
        output.push(sample);
      }
    }
    return output;
  }

  function getRangeEndIdx() {
    return Number.isInteger(state.rangeEndIdx) && state.rangeEndIdx >= 0 && state.rangeEndIdx < DAYS.length
      ? state.rangeEndIdx
      : DAYS.length - 1;
  }

  function getRangeStart(range = state.range) {
    return getRangeEndIdx() - range + 1;
  }

  function getCurrentDays(range = state.range) {
    return DAYS.slice(getRangeStart(range), getRangeEndIdx() + 1);
  }

  function getPreviousDays(range = state.range) {
    const start = getRangeStart(range);
    return DAYS.slice(Math.max(0, start - range), start);
  }

  function isCompactViewport() {
    const width = app.clientWidth || window.innerWidth || 0;
    if (width <= 640) return true;
    return Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches && width <= 1024);
  }

  function getBucketSize(range = state.range) {
    if (range > 62) return 7;
    if (range >= 28 && isCompactViewport()) return 7;
    return 1;
  }

  function currentMonthStartIdx() {
    const start = dateKey(new Date(TODAY.getFullYear(), TODAY.getMonth(), 1));
    return DAYS.findIndex((day) => day.key === start);
  }

  function requiredWindowDaysForWindow(startIdx, endIdx) {
    const length = Math.max(1, endIdx - startIdx + 1);
    let earliest = startIdx - length;
    if (BUDGETS.monthly > 0 || Object.keys(BUDGETS.accounts).length > 0) {
      const monthStart = currentMonthStartIdx();
      if (monthStart >= 0) earliest = Math.min(earliest, monthStart);
    }
    const raw = DAYS.length - Math.max(0, earliest) + 5;
    return Math.min(DAYS.length, raw);
  }

  function requiredWindowDays(range = state.range) {
    return requiredWindowDaysForWindow(getRangeStart(range), getRangeEndIdx());
  }

  function snapshotCoversRange(range = state.range) {
    return (DATA_META.windowDays || 0) >= requiredWindowDays(range);
  }

  function getCurrentSamples(
    range = state.range,
    model = state.model,
    account = state.account,
    sessionType = state.sessionType,
    workspace = state.workspace,
  ) {
    return collectSamples(getRangeStart(range), getRangeEndIdx(), model, account, sessionType, workspace);
  }

  function getPreviousSamples(
    range = state.range,
    model = state.model,
    account = state.account,
    sessionType = state.sessionType,
    workspace = state.workspace,
  ) {
    const end = getRangeStart(range);
    return collectSamples(end - range, end - 1, model, account, sessionType, workspace);
  }

  function aggregate(samples) {
    let usage = zeroUsage();
    let cost = 0;
    let savings = 0;
    let unpricedCount = 0;
    const costBreakdown = { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    const activeDays = new Set();
    const sessionIds = new Set();
    const turnKeys = new Set();

    for (const sample of samples) {
      usage = addUsage(usage, sample.usage);
      if (sample.cost === null) unpricedCount += 1;
      else {
        cost += sample.cost;
        if (sample.breakdown) {
          for (const key of Object.keys(costBreakdown)) costBreakdown[key] += sample.breakdown[key] || 0;
        }
      }
      if (sample.savings !== null) savings += sample.savings;
      activeDays.add(sample.dayIndex);
      sessionIds.add(sample.sessionId);
      turnKeys.add(`${sample.sessionId}:${sample.turnGroup}`);
    }

    return {
      usage,
      cost,
      costBreakdown,
      savings,
      unpricedCount,
      turns: turnKeys.size,
      activeDays: activeDays.size,
      sessionCount: sessionIds.size,
      sampleCount: samples.length,
    };
  }

  function buildBucketsForWindow(
    startIdx,
    endIdx,
    bucketSize,
    model = state.model,
    account = state.account,
    sessionType = state.sessionType,
    workspace = state.workspace,
  ) {
    const samples = collectSamples(startIdx, endIdx, model, account, sessionType, workspace);
    const buckets = [];
    const length = Math.max(0, endIdx - startIdx + 1);
    for (let offset = 0; offset < length; offset += bucketSize) {
      const bucketStart = startIdx + offset;
      const bucketEnd = startIdx + Math.min(length, offset + bucketSize) - 1;
      const bucketSamples = samples.filter((sample) => sample.dayIndex >= bucketStart && sample.dayIndex <= bucketEnd);
      const agg = aggregate(bucketSamples);
      buckets.push({
        key: `b-${bucketStart}-${bucketEnd}`,
        startIdx: bucketStart,
        endIdx: bucketEnd,
        startDate: DAYS[bucketStart].date,
        endDate: DAYS[bucketEnd].date,
        usage: agg.usage,
        cost: agg.cost,
        costBreakdown: agg.costBreakdown,
        savings: agg.savings,
        total: totalTokensOf(agg.usage),
        unpricedCount: agg.unpricedCount,
      });
    }
    return buckets;
  }

  function buildBuckets(
    range = state.range,
    model = state.model,
    account = state.account,
    sessionType = state.sessionType,
    workspace = state.workspace,
  ) {
    return buildBucketsForWindow(
      getRangeStart(range),
      getRangeEndIdx(),
      getBucketSize(range),
      model,
      account,
      sessionType,
      workspace,
    );
  }

  function getDailyTotals(samples) {
    const byDay = new Map();
    for (const day of getCurrentDays()) {
      byDay.set(day.index, { date: day.date, dayIndex: day.index, total: 0, sessions: new Set() });
    }
    for (const sample of samples) {
      const entry = byDay.get(sample.dayIndex);
      if (!entry) continue;
      entry.total += sample.total;
      entry.sessions.add(sample.sessionId);
    }
    return Array.from(byDay.values()).map((entry) => ({
      date: entry.date,
      dayIndex: entry.dayIndex,
      total: entry.total,
      sessionCount: entry.sessions.size,
    }));
  }

  function getPeakDay(samples) {
    return getDailyTotals(samples).reduce(
      (best, current) => (current.total > best.total ? current : best),
      { date: null, dayIndex: -1, total: 0, sessionCount: 0 },
    );
  }

  function getModelStats() {
    const start = getRangeStart();
    const allSamples = collectSamples(start, getRangeEndIdx(), 'all', state.account, state.sessionType, state.workspace);
    const grand = aggregate(allSamples);
    const grandTotal = totalTokensOf(grand.usage);
    const grandCost = grand.cost;
    const stats = [];
    for (const model of MODELS) {
      if (state.account !== 'all' && model.provider !== state.account) continue;
      const samples = allSamples.filter((sample) => modelKeyFor(sample.provider, sample.model) === model.id);
      const agg = aggregate(samples);
      const total = totalTokensOf(agg.usage);
      if (total <= 0) continue;
      stats.push({
        id: model.id,
        name: model.name,
        provider: model.provider,
        accountName: model.accountName,
        total,
        input: inputTokensOf(agg.usage),
        output: agg.usage.outputTokens,
        sessions: agg.sessionCount,
        share: grandTotal > 0 ? total / grandTotal : 0,
        cost: agg.cost,
        costShare: grandCost > 0 ? agg.cost / grandCost : 0,
        unpricedCount: agg.unpricedCount,
        priced: agg.unpricedCount < agg.sampleCount,
      });
    }
    return stats.sort((left, right) => right.total - left.total);
  }

  function getAccountStats() {
    const start = getRangeStart();
    const allSamples = collectSamples(start, getRangeEndIdx(), state.model, 'all', state.sessionType, state.workspace);
    const grand = aggregate(allSamples);
    const grandTotal = totalTokensOf(grand.usage);
    const grandCost = grand.cost;
    const stats = [];
    for (const account of ACCOUNTS) {
      const samples = allSamples.filter((sample) => sample.provider === account.id);
      const agg = aggregate(samples);
      const total = totalTokensOf(agg.usage);
      stats.push({
        id: account.id,
        name: account.name,
        total,
        sessions: agg.sessionCount,
        share: grandTotal > 0 ? total / grandTotal : 0,
        cost: agg.cost,
        costShare: grandCost > 0 ? agg.cost / grandCost : 0,
        priced: agg.unpricedCount < agg.sampleCount,
      });
    }
    return stats.sort((left, right) => right.total - left.total || left.name.localeCompare(right.name));
  }

  function getWorkspaceStats() {
    const start = getRangeStart();
    const allSamples = collectSamples(start, getRangeEndIdx(), state.model, state.account, state.sessionType, 'all');
    const grand = aggregate(allSamples);
    const grandTotal = totalTokensOf(grand.usage);
    const grandCost = grand.cost;
    const stats = [];
    for (const workspace of WORKSPACES) {
      const samples = allSamples.filter((sample) => sample.workspace === workspace.id);
      const agg = aggregate(samples);
      const total = totalTokensOf(agg.usage);
      if (total <= 0) continue;
      stats.push({
        id: workspace.id,
        name: workspaceDisplayName(workspace.id),
        total,
        sessions: agg.sessionCount,
        share: grandTotal > 0 ? total / grandTotal : 0,
        cost: agg.cost,
        costShare: grandCost > 0 ? agg.cost / grandCost : 0,
        unpricedCount: agg.unpricedCount,
        priced: agg.unpricedCount < agg.sampleCount,
      });
    }
    return stats.sort((left, right) => right.total - left.total || left.name.localeCompare(right.name, 'zh-CN'));
  }

  function getSessionTypeStats() {
    const start = getRangeStart();
    const allSamples = collectSamples(start, getRangeEndIdx(), state.model, state.account, 'all', state.workspace);
    const grand = aggregate(allSamples);
    const grandTotal = totalTokensOf(grand.usage);
    const grandCost = grand.cost;
    return ['main', 'subagent', 'branch'].map((type) => {
      const samples = allSamples.filter((sample) => sample.sessionType === type);
      const agg = aggregate(samples);
      const total = totalTokensOf(agg.usage);
      return {
        id: type,
        label: sessionTypeLabel(type),
        total,
        sessions: agg.sessionCount,
        share: grandTotal > 0 ? total / grandTotal : 0,
        cost: agg.cost,
        costShare: grandCost > 0 ? agg.cost / grandCost : 0,
        priced: agg.unpricedCount < agg.sampleCount,
        unpricedCount: agg.unpricedCount,
        sampleCount: agg.sampleCount,
      };
    });
  }

  function getBudgetState() {
    const monthlyBudget = BUDGETS.monthly;
    const accountBudgets = BUDGETS.accounts || {};
    if (!(monthlyBudget > 0) && Object.keys(accountBudgets).length === 0) return null;

    const startIdx = currentMonthStartIdx();
    if (startIdx < 0) return { unavailable: true };
    const monthSamples = collectSamples(startIdx, DAYS.length - 1, 'all', 'all', 'all', 'all');
    const monthAgg = aggregate(monthSamples);
    const daysInMonth = new Date(TODAY.getFullYear(), TODAY.getMonth() + 1, 0).getDate();
    const elapsedDays = Math.min(TODAY.getDate(), daysInMonth);
    const monthCostComplete = PRICING_ENABLED && monthAgg.unpricedCount === 0;
    const monthCost = monthAgg.cost || 0;
    const average = elapsedDays > 0 ? monthCost / elapsedDays : 0;
    const rows = [];
    if (monthlyBudget > 0) {
      rows.push({
        id: 'total',
        label: '本月总额',
        budget: monthlyBudget,
        spent: monthCost,
        percent: monthlyBudget > 0 ? monthCost / monthlyBudget : 0,
        costComplete: monthCostComplete,
        forecast: monthCostComplete ? average * daysInMonth : null,
        unpricedCount: monthAgg.unpricedCount,
      });
    }
    for (const [provider, budget] of Object.entries(accountBudgets)) {
      if (!(budget > 0)) continue;
      const samples = monthSamples.filter((sample) => sample.provider === provider);
      const agg = aggregate(samples);
      const complete = PRICING_ENABLED && agg.unpricedCount === 0;
      rows.push({
        id: `account:${provider}`,
        label: accountDisplayName(provider),
        budget,
        spent: agg.cost || 0,
        percent: agg.cost / budget,
        costComplete: complete,
        forecast: complete ? (agg.cost / Math.max(elapsedDays, 1)) * daysInMonth : null,
        unpricedCount: agg.unpricedCount,
      });
    }
    return {
      monthLabel: `${TODAY.getFullYear()} 年 ${TODAY.getMonth() + 1} 月`,
      daysInMonth,
      elapsedDays,
      rows,
      costComplete: monthCostComplete,
    };
  }

  function budgetStatus(percent) {
    if (percent >= 1) return 'over';
    if (percent >= 0.8) return 'warn';
    return 'ok';
  }

  function buildSessionView(session, samples, model) {
    if (!samples.length) return null;
    const agg = aggregate(samples);
    const total = totalTokensOf(agg.usage);
    if (total <= 0) return null;

    const modelTotals = new Map();
    const accountTotals = new Map();
    for (const sample of samples) {
      const key = modelKeyFor(sample.provider, sample.model);
      modelTotals.set(key, (modelTotals.get(key) || 0) + sample.total);
      accountTotals.set(sample.provider, (accountTotals.get(sample.provider) || 0) + sample.total);
    }
    const modelIds = Array.from(modelTotals.entries()).sort((a, b) => b[1] - a[1]).map(([id]) => id);
    const accountIds = Array.from(accountTotals.entries()).sort((a, b) => b[1] - a[1]).map(([id]) => id);
    const primaryModel = model !== 'all'
      ? model
      : (modelIds[0] || modelKeyFor('unknown', 'unknown'));
    const selectedModelMeta = model !== 'all' ? MODEL_BY_ID[model] : null;
    const primaryAccount = selectedModelMeta?.provider || accountIds[0] || 'unknown';
    const primaryModelName = selectedModelMeta?.name || MODEL_BY_ID[primaryModel]?.name || (model !== 'all' ? primaryModel : 'unknown');
    const modelLabel = selectedModelMeta
      ? primaryModelName
      : (modelIds.length > 1 ? `${primaryModelName} +${modelIds.length - 1}` : primaryModelName);
    const accountLabelBase = accountDisplayName(primaryAccount);
    const accountLabel = accountIds.length > 1 ? `${accountLabelBase} +${accountIds.length - 1}` : accountLabelBase;
    const modelDetails = modelIds.map((key) => {
      const meta = MODEL_BY_ID[key];
      return {
        key,
        provider: meta?.provider || 'unknown',
        accountName: meta?.accountName || accountDisplayName('unknown'),
        model: meta?.name || key,
      };
    });

    const turnMap = new Map();
    let lastTime = 0;
    let breakdown = { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    let breakdownComplete = PRICING_ENABLED && agg.unpricedCount === 0;
    for (const sample of samples) {
      lastTime = Math.max(lastTime, sample.t);
      const turnKey = sample.turnGroup;
      let entry = turnMap.get(turnKey);
      if (!entry) {
        entry = { label: sample.turn ?? sample.step ?? '—', usage: zeroUsage(), total: 0 };
        turnMap.set(turnKey, entry);
      }
      entry.usage = addUsage(entry.usage, sample.usage);
      entry.total += sample.total;
      if (breakdownComplete && sample.breakdown) {
        breakdown.uncachedInput += sample.breakdown.uncachedInput;
        breakdown.cacheRead += sample.breakdown.cacheRead;
        breakdown.cacheWrite += sample.breakdown.cacheWrite;
        breakdown.output += sample.breakdown.output;
      }
    }
    const allTurns = Array.from(turnMap.values()).sort((left, right) => {
      const a = typeof left.label === 'number' ? left.label : 0;
      const b = typeof right.label === 'number' ? right.label : 0;
      return a - b;
    });
    const turns = allTurns.length > 16 ? allTurns.slice(-16) : allTurns;

    return {
      id: session.id,
      title: session.title,
      timestamp: lastTime || session.lastEventAt,
      createdAt: session.createdAt,
      lastEventAt: session.lastEventAt,
      origin: session.origin,
      sessionType: session.sessionType,
      sessionTypeLabel: sessionTypeLabel(session.sessionType),
      workspaceId: session.workspaceId,
      workspaceName: workspaceDisplayName(session.workspaceId),
      cwd: session.cwd,
      parentSession: session.parentSession,
      agentPreset: session.agentPreset,
      model: primaryModel,
      modelName: modelLabel,
      modelIds,
      provider: primaryAccount,
      accountName: accountLabelBase,
      accountLabel,
      accountIds,
      modelDetails,
      usage: agg.usage,
      input: inputTokensOf(agg.usage),
      output: agg.usage.outputTokens,
      total,
      cacheHit: cacheHitOf(agg.usage),
      turnCount: agg.turns,
      turns,
      allTurnCount: allTurns.length,
      sampleCount: agg.sampleCount,
      durationSeconds: Math.max(0, (session.lastEventAt - session.createdAt) / 1000),
      cost: breakdownComplete ? agg.cost : null,
      costPartial: PRICING_ENABLED ? agg.cost : null,
      unpricedCount: agg.unpricedCount,
      savings: breakdownComplete ? agg.savings : null,
      costBreakdown: breakdownComplete ? breakdown : null,
    };
  }

  function getSessionViews(
    startIdx,
    endIdx,
    model = state.model,
    bucket = null,
    account = state.account,
    sessionType = state.sessionType,
    workspace = state.workspace,
  ) {
    const views = [];
    for (const session of ALL_SESSIONS) {
      const samples = session.samples.filter((sample) =>
        sample.dayIndex >= startIdx && sample.dayIndex <= endIdx &&
        sampleMatchesFilters(sample, model, account, sessionType, workspace) &&
        (!bucket || (sample.dayIndex >= bucket.startIdx && sample.dayIndex <= bucket.endIdx)),
      );
      if (!samples.length) continue;
      const view = buildSessionView(session, samples, model);
      if (view) views.push(view);
    }
    return views;
  }

  function getCurrentSessionViews(bucket = null) {
    return getSessionViews(getRangeStart(), getRangeEndIdx(), state.model, bucket, state.account, state.sessionType, state.workspace);
  }

  function makeChange(current, previous, options = {}) {
    const { pp = false } = options;
    if (!Number.isFinite(current) || !Number.isFinite(previous)) {
      return { dir: 'flat', text: '—', long: '—' };
    }
    if (previous === 0 && current === 0) {
      return { dir: 'flat', text: pp ? '0.0pp' : '0.0%', long: '持平' };
    }
    if (previous === 0) {
      return { dir: 'up', text: '新增', long: '上期为 0，本期新增' };
    }
    const diff = pp ? (current - previous) * 100 : ((current - previous) / previous) * 100;
    if (Math.abs(diff) < 0.05) {
      return { dir: 'flat', text: pp ? '0.0pp' : '0.0%', long: '持平' };
    }
    return {
      dir: diff > 0 ? 'up' : 'down',
      text: `${Math.abs(diff).toFixed(1)}${pp ? 'pp' : '%'}`,
      long: `${diff > 0 ? '上升' : '下降'} ${Math.abs(diff).toFixed(1)}${pp ? ' 个百分点' : '%'}`,
    };
  }

  function arrowSvg(dir) {
    if (dir === 'up') {
      return '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 10V2M2.8 5.2 6 2l3.2 3.2"></path></svg>';
    }
    if (dir === 'down') {
      return '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 2v8M2.8 6.8 6 10l3.2-3.2"></path></svg>';
    }
    return '';
  }

  function deltaHtml(change, prefix = '', ariaPrefix = prefix) {
    const icon = arrowSvg(change.dir);
    const title = escapeHtml(`${ariaPrefix}${change.long}`);
    return `<span class="delta ${change.dir}" role="img" aria-label="${title}" title="${title}">${icon}${escapeHtml(prefix + change.text)}</span>`;
  }

  /* ========================================================================
     SVG primitives
     ======================================================================== */

  function sparkGeometry(values, width = 96, height = 36) {
    const data = values.length ? values.map((v) => Math.max(0, Number(v) || 0)) : [0, 0];
    const max = Math.max(...data, 1);
    const padX = 2;
    const padTop = 4;
    const padBottom = 3;
    const innerWidth = width - padX * 2;
    const innerHeight = height - padTop - padBottom;

    const points = data.map((value, index) => {
      const x = data.length === 1 ? width / 2 : padX + (index / (data.length - 1)) * innerWidth;
      const y = padTop + innerHeight - (value / max) * innerHeight;
      return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)), value };
    });

    const linePath = points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x} ${point.y}`).join(' ');
    const areaPath = points.length > 1
      ? `${linePath} L${points[points.length - 1].x} ${height - padBottom} L${points[0].x} ${height - padBottom} Z`
      : '';

    return { data, max, width, height, points, linePath, areaPath };
  }

  function sparklineSvg(values, options = {}) {
    const {
      width = 96,
      height = 36,
      color = 'var(--ink)',
      strokeWidth = 1.7,
      area = true,
      className = '',
    } = options;
    const geometry = sparkGeometry(values, width, height);
    return `<svg class="${className}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true" focusable="false">${area && geometry.areaPath ? `<path d="${geometry.areaPath}" fill="${color}" fill-opacity="0.1"></path>` : ''}<path d="${geometry.linePath}" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"></path></svg>`;
  }

  function roundedTopPath(x, y, width, height, radius) {
    const r = Math.max(0, Math.min(radius, width / 2, height));
    return [
      `M${x} ${y + height}`,
      `L${x} ${y + r}`,
      `Q${x} ${y} ${x + r} ${y}`,
      `L${x + width - r} ${y}`,
      `Q${x + width} ${y} ${x + width} ${y + r}`,
      `L${x + width} ${y + height}`,
      'Z',
    ].join(' ');
  }

  /* ========================================================================
     Toolbar, hero, KPIs
     ======================================================================== */

  function setPressed(selector, isPressed) {
    $$(selector).forEach((button) => {
      button.setAttribute('aria-pressed', String(isPressed(button)));
    });
  }

  function renderToolbar() {
    setPressed('#rangeGroup [data-range]', (button) => state.rangeMode === 'preset' && Number(button.dataset.range) === state.range);
    const currentDays = getCurrentDays();
    const dateRange = $('#dateRange');
    if (dateRange) {
      dateRange.textContent = fmtRange(currentDays[0].date, currentDays[currentDays.length - 1].date);
    }
    const accountSelect = $('#accountSelect');
    if (accountSelect) {
      accountSelect.innerHTML = [
        '<option value="all">全部账号</option>',
        ...ACCOUNTS.map((account) => `<option value="${escapeHtml(account.id)}">${escapeHtml(accountDisplayName(account.id))}</option>`),
      ].join('');
      accountSelect.value = state.account;
    }
    const select = $('#modelSelect');
    if (select) {
      const visibleModels = MODELS.filter((model) => state.account === 'all' || model.provider === state.account);
      const groups = new Map();
      for (const model of visibleModels) {
        if (!groups.has(model.provider)) groups.set(model.provider, []);
        groups.get(model.provider).push(model);
      }
      const options = ['<option value="all">全部模型</option>'];
      for (const [provider, models] of groups) {
        options.push(`<optgroup label="${escapeHtml(accountDisplayName(provider))}">`);
        for (const model of models) {
          options.push(`<option value="${escapeHtml(model.id)}">${escapeHtml(model.name)}</option>`);
        }
        options.push('</optgroup>');
      }
      select.innerHTML = options.join('');
      if (state.model !== 'all' && !visibleModels.some((model) => model.id === state.model)) state.model = 'all';
      select.value = state.model;
    }
    const workspaceSelect = $('#workspaceSelect');
    if (workspaceSelect) {
      workspaceSelect.innerHTML = [
        '<option value="all">全部工作区</option>',
        ...WORKSPACES.map((workspace) => `<option value="${escapeHtml(workspace.id)}">${escapeHtml(workspaceDisplayName(workspace.id))}</option>`),
      ].join('');
      workspaceSelect.value = state.workspace;
    }
    const sessionTypeSelect = $('#sessionTypeSelect');
    if (sessionTypeSelect) {
      sessionTypeSelect.innerHTML = SESSION_TYPES
        .map((entry) => `<option value="${entry.id}">${entry.label}</option>`)
        .join('');
      sessionTypeSelect.value = state.sessionType;
    }
  }

  function renderHero() {
    const root = $('#heroSection');
    const samples = getCurrentSamples();
    const previousSamples = getPreviousSamples();
    const currentAgg = aggregate(samples);
    const previousAgg = aggregate(previousSamples);
    const total = totalTokensOf(currentAgg.usage);
    const previousTotal = totalTokensOf(previousAgg.usage);
    const change = makeChange(total, previousTotal);
    const sparkBuckets = buildBuckets();
    const sparkValues = sparkBuckets.map((bucket) => bucket.total);
    const spark = sparkGeometry(sparkValues, 540, 96);
    const sparkWeekly = getBucketSize() > 1;
    const sparkBaseLabel = `消耗节奏折线图：${rangePhrase()}，${sparkWeekly ? '按周' : '按日'}，共 ${sparkBuckets.length} 个数据点。悬停或使用左右方向键查看每个时间点的 Token 用量。`;
    const peak = getPeakDay(samples);
    const currentDays = getCurrentDays();
    const previousDays = getPreviousDays();
    const previousStart = previousDays[0].date;
    const previousEnd = previousDays[previousDays.length - 1].date;
    const compareLabel = `${fmtShort(previousStart)}–${fmtShort(previousEnd)}`;

    root.innerHTML = `
      <div class="hero-main">
        <div class="hero-topline">
          <span class="eyebrow">USAGE OVERVIEW</span>
          <span class="hero-zh">用量总览</span>
        </div>
        <div>
          <div class="hero-total" aria-label="总 Token 消耗 ${formatInteger(total)}">
            <span class="hero-number">${formatInteger(total)}</span><span class="hero-unit">tokens</span>
          </div>
          <div class="hero-sub">
            <span class="hero-period">总 Token · ${rangeTitle()}</span>
            <span class="hero-sep" aria-hidden="true">/</span>
            <span>${escapeHtml(filterScopeLabel())}</span>
            <span class="hero-compare" title="对比区间：${escapeHtml(fmtFullDate(previousStart))} 至 ${escapeHtml(fmtFullDate(previousEnd))}">较前 ${state.range} 天（${compareLabel}）</span>
            ${deltaHtml(change, '', `较前${state.range}天 `)}
          </div>
        </div>
      </div>
      <div class="hero-side">
        <div class="hero-spark-head">
          <span>消耗节奏</span>
          <span>${escapeHtml(fmtShort(currentDays[0].date))} — ${escapeHtml(fmtShort(currentDays[currentDays.length - 1].date))}</span>
        </div>
        <div class="hero-spark" id="heroSparkWrap">
          <svg id="heroSpark" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 540 96" preserveAspectRatio="none" role="img" tabindex="0" aria-label="${escapeHtml(sparkBaseLabel)}">
            <title>消耗节奏</title>
            <desc>${escapeHtml(sparkBaseLabel)}</desc>
            <path d="${spark.areaPath}" fill="var(--accent)" fill-opacity="0.1"></path>
            <path d="${spark.linePath}" fill="none" stroke="var(--accent)" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"></path>
          </svg>
          <span class="hero-spark-guide" aria-hidden="true" hidden></span>
          <span class="hero-spark-dot" aria-hidden="true" hidden></span>
          <div class="hero-spark-tooltip" id="heroSparkTooltip" hidden aria-hidden="true"></div>
          <span class="sr-only" id="heroSparkLive" aria-live="polite"></span>
        </div>
        <div class="hero-facts">
          <div>
            <div class="hero-fact-label">日均</div>
            <div class="hero-fact-value">${formatInteger(total / state.range)}</div>
          </div>
          <div>
            <div class="hero-fact-label">单日峰值</div>
            <div class="hero-fact-value">${peak.total > 0 ? formatInteger(peak.total) : '—'}</div>
          </div>
          <div>
            <div class="hero-fact-label">有用量会话</div>
            <div class="hero-fact-value">${currentAgg.sessionCount}</div>
          </div>
        </div>
      </div>
    `;
    bindHeroSpark(sparkBuckets, spark, sparkWeekly, sparkBaseLabel);
  }

  function bindHeroSpark(buckets, geometry, weekly, baseLabel) {
    const wrap = $('#heroSparkWrap');
    const svg = $('#heroSpark');
    const guide = wrap?.querySelector('.hero-spark-guide');
    const dot = wrap?.querySelector('.hero-spark-dot');
    const tooltip = $('#heroSparkTooltip');
    const live = $('#heroSparkLive');
    const count = buckets.length;
    if (!wrap || !svg || !guide || !dot || !tooltip || !live || count === 0) return;

    let activeIndex = null;

    const hide = () => {
      activeIndex = null;
      guide.hidden = true;
      dot.hidden = true;
      tooltip.hidden = true;
      live.textContent = '';
      svg.setAttribute('aria-label', baseLabel);
    };

    const show = (index, announce) => {
      const clamped = Math.max(0, Math.min(count - 1, index));
      const point = geometry.points[clamped];
      const bucket = buckets[clamped];
      const value = point.value;
      activeIndex = clamped;

      guide.hidden = false;
      dot.hidden = false;
      tooltip.hidden = false;
      guide.style.left = `${((point.x / geometry.width) * 100).toFixed(3)}%`;
      dot.style.left = `${((point.x / geometry.width) * 100).toFixed(3)}%`;
      dot.style.top = `${((point.y / geometry.height) * 100).toFixed(3)}%`;
      tooltip.innerHTML = `
        <span class="spark-tip-date">${escapeHtml(bucketFullLabel(bucket, weekly))}</span>
        <span class="spark-tip-value"><strong>${formatInteger(value)}</strong><span>tokens</span></span>
      `;

      const width = wrap.clientWidth;
      const height = wrap.clientHeight;
      const tipWidth = tooltip.offsetWidth;
      const tipHeight = tooltip.offsetHeight;
      const pointX = (point.x / geometry.width) * width;
      const pointY = (point.y / geometry.height) * height;
      const left = Math.max(4, Math.min(width - tipWidth - 4, pointX - tipWidth / 2));
      let top = pointY + 14;
      if (top + tipHeight > height - 2) top = pointY - tipHeight - 14;
      top = Math.max(2, Math.min(height - tipHeight - 2, top));
      tooltip.style.left = `${Math.round(left)}px`;
      tooltip.style.top = `${Math.round(top)}px`;

      svg.setAttribute('aria-label', `${baseLabel} 当前 ${bucketFullLabel(bucket, weekly)}，${formatInteger(value)} tokens。`);
      if (announce) live.textContent = `${bucketFullLabel(bucket, weekly)}，${formatInteger(value)} tokens`;
    };

    const indexFromPointer = (event) => {
      const rect = svg.getBoundingClientRect();
      const ratio = (event.clientX - rect.left) / Math.max(rect.width, 1);
      return Math.round(Math.max(0, Math.min(1, ratio)) * (count - 1));
    };

    svg.addEventListener('pointermove', (event) => {
      const index = indexFromPointer(event);
      if (index !== activeIndex) show(index, false);
    });
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('focus', () => {
      if (activeIndex === null) show(count - 1, true);
    });
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (event) => {
      const current = activeIndex === null ? count - 1 : activeIndex;
      let next = current;
      if (event.key === 'ArrowLeft') next = Math.max(0, current - 1);
      else if (event.key === 'ArrowRight') next = Math.min(count - 1, current + 1);
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = count - 1;
      else if (event.key === 'Escape') {
        event.preventDefault();
        hide();
        return;
      } else return;
      event.preventDefault();
      show(next, true);
    });
  }

  function renderKpis() {
    const root = $('#kpiSection');
    const currentAgg = aggregate(getCurrentSamples());
    const previousAgg = aggregate(getPreviousSamples());
    const usage = currentAgg.usage;
    const previousUsage = previousAgg.usage;
    const input = inputTokensOf(usage);
    const previousInput = inputTokensOf(previousUsage);
    const output = usage.outputTokens;
    const previousOutput = previousUsage.outputTokens;
    const hit = cacheHitOf(usage);
    const previousHit = cacheHitOf(previousUsage);
    const total = totalTokensOf(usage);
    const previousTotal = totalTokensOf(previousUsage);
    const buckets = buildBuckets();
    const currentHasPricedSample = PRICING_ENABLED && currentAgg.sampleCount > 0 && currentAgg.unpricedCount < currentAgg.sampleCount;
    const currentAllUnpriced = currentAgg.sampleCount > 0 && currentAgg.unpricedCount === currentAgg.sampleCount;
    const costComplete = PRICING_ENABLED && currentAgg.unpricedCount === 0;
    const previousCostComplete = PRICING_ENABLED && previousAgg.unpricedCount === 0;
    const costValue = currentHasPricedSample ? formatMoney(currentAgg.cost) : '—';
    const costNote = !PRICING_ENABLED
      ? '未配置模型单价'
      : currentAgg.sampleCount === 0
        ? '当前范围暂无用量'
        : currentAllUnpriced
          ? '当前筛选的模型未配置单价'
          : currentAgg.unpricedCount > 0
            ? '部分模型未配置单价'
            : '按模型单价估算';
    const costChange = costComplete && previousCostComplete
      ? makeChange(currentAgg.cost, previousAgg.cost)
      : { dir: 'flat', text: '—', long: '—' };

    const cards = [
      {
        code: 'INPUT',
        label: '输入 Token',
        value: formatInteger(input),
        unit: 'tokens',
        note: `缓存读取占输入 ${formatPercent(hit)}`,
        change: makeChange(input, previousInput),
        spark: buckets.map((bucket) => inputTokensOf(bucket.usage)),
        accent: 'var(--s-uncached)',
        sparkColor: 'var(--s-uncached)',
      },
      {
        code: 'OUTPUT',
        label: '输出 Token',
        value: formatInteger(output),
        unit: 'tokens',
        note: `输出占总量 ${formatPercent(total > 0 ? output / total : 0)}`,
        change: makeChange(output, previousOutput),
        spark: buckets.map((bucket) => bucket.usage.outputTokens),
        accent: 'var(--s-output)',
        sparkColor: 'var(--s-output)',
      },
      {
        code: 'CACHE HIT',
        label: '缓存命中率',
        value: formatPercent(hit),
        unit: '',
        note: `缓存读取 ${formatInteger(usage.cacheReadTokens)}`,
        change: makeChange(hit, previousHit, { pp: true }),
        spark: buckets.map((bucket) => cacheHitOf(bucket.usage) * 100),
        accent: 'var(--s-cache)',
        sparkColor: 'var(--s-cache)',
      },
      {
        code: 'EST. COST',
        label: '估算费用',
        value: costValue,
        unit: PRICING_ENABLED ? 'CNY' : '',
        note: costNote,
        change: costChange,
        spark: currentHasPricedSample ? buckets.map((bucket) => bucket.cost) : [],
        accent: 'var(--ink-2)',
        sparkColor: 'var(--muted)',
      },
    ];

    root.innerHTML = cards.map((card) => `
      <article class="kpi" style="--kpi-accent: ${card.accent}">
        <div class="kpi-head">
          <span class="kpi-label">${card.label}</span>
          <span class="kpi-code">${card.code}</span>
        </div>
        <div class="kpi-main">
          <div class="kpi-value-wrap">
            <span class="kpi-value">${card.value}</span>
            ${card.unit ? `<span class="kpi-unit">${card.unit}</span>` : ''}
          </div>
          <div class="kpi-spark" aria-hidden="true">${sparklineSvg(card.spark, { width: 96, height: 36, color: card.sparkColor, strokeWidth: 1.7, area: true })}</div>
        </div>
        <div class="kpi-foot">
          <span class="kpi-note">${escapeHtml(card.note)}</span>
          ${deltaHtml(card.change, `较前${state.range}天 `)}
        </div>
      </article>
    `).join('');
  }

  /* ========================================================================
     Trend chart
     ======================================================================== */

  function chartMetricName() {
    return state.trendMetric === 'cost' ? '费用' : 'Token';
  }

  function trendChartName() {
    return state.trendMetric === 'cost' ? '费用趋势' : 'Token 用量趋势';
  }

  function formatChartValue(value, metric = state.trendMetric) {
    return metric === 'cost' ? formatMoney(value) : formatInteger(value);
  }

  function getChartContext() {
    const buckets = buildBuckets();
    const visible = SERIES.filter((series) => !state.hiddenSeries.has(series.key));
    const shown = visible.length ? visible : SERIES;
    const useCost = state.trendMetric === 'cost' && PRICING_ENABLED;
    let runningUsage = zeroUsage();
    const runningCost = { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
    const displayValues = buckets.map((bucket) => {
      runningUsage = addUsage(runningUsage, bucket.usage);
      for (const key of Object.keys(runningCost)) runningCost[key] += bucket.costBreakdown?.[key] || 0;
      const cumulative = state.trendMode === 'cumulative';
      const values = {};
      for (const series of SERIES) {
        if (useCost) {
          values[series.key] = cumulative ? runningCost[series.key] : (bucket.costBreakdown?.[series.key] || 0);
        } else {
          values[series.key] = cumulative ? runningUsage[series.field] : (bucket.usage[series.field] || 0);
        }
      }
      return values;
    });
    const totals = displayValues.map((values) =>
      shown.reduce((sum, series) => sum + (values[series.key] || 0), 0),
    );
    let compareTotals = null;
    if (state.comparePrevious) {
      const rangeStart = getRangeStart();
      const previousStart = rangeStart - state.range;
      if (previousStart >= 0) {
        const previousBuckets = buildBucketsForWindow(
          previousStart,
          rangeStart - 1,
          getBucketSize(),
          state.model,
          state.account,
          state.sessionType,
          state.workspace,
        );
        let runningPreviousUsage = zeroUsage();
        const runningPreviousCost = { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
        compareTotals = previousBuckets.map((bucket) => {
          runningPreviousUsage = addUsage(runningPreviousUsage, bucket.usage);
          for (const key of Object.keys(runningPreviousCost)) runningPreviousCost[key] += bucket.costBreakdown?.[key] || 0;
          if (useCost) {
            const values = state.trendMode === 'cumulative' ? runningPreviousCost : bucket.costBreakdown;
            return shown.reduce((sum, series) => sum + (values?.[series.key] || 0), 0);
          }
          const values = state.trendMode === 'cumulative' ? runningPreviousUsage : bucket.usage;
          return shown.reduce((sum, series) => sum + (values[series.field] || 0), 0);
        });
      }
    }
    const maxVal = Math.max(...totals, 0);
    const selectedIndex = buckets.findIndex((bucket) => bucket.key === state.selectedBucket);
    const weekly = getBucketSize() > 1;

    return {
      buckets,
      visible: shown,
      displayValues,
      totals,
      compareTotals,
      maxVal,
      niceMax: niceCeil(Math.max(maxVal, ...(compareTotals || []), 0)),
      selectedIndex,
      weekly,
      metric: useCost ? 'cost' : 'tokens',
    };
  }

  function bucketFullLabel(bucket, weekly) {
    return weekly
      ? `${fmtMonthDay(bucket.startDate)} – ${fmtMonthDay(bucket.endDate)}`
      : `${fmtMonthDay(bucket.startDate)} ${WEEKDAYS[bucket.startDate.getDay()]}`;
  }

  function bucketFilterLabel(bucket, weekly) {
    if (weekly) return `按周 · ${fmtMonthDay(bucket.startDate)} – ${fmtMonthDay(bucket.endDate)}`;
    return `按日 · ${fmtMonthDay(bucket.startDate)} ${WEEKDAYS[bucket.startDate.getDay()]}`;
  }

  function bucketCompactFilterLabel(bucket, weekly) {
    if (weekly) return `${fmtMonthDay(bucket.startDate)}–${fmtMonthDay(bucket.endDate)}`;
    return `${fmtMonthDay(bucket.startDate)} ${WEEKDAYS[bucket.startDate.getDay()]}`;
  }

  function trendMetaHtml(ctx) {
    const parts = [];
    if (state.trendMode === 'daily') {
      const average = ctx.totals.reduce((sum, value) => sum + value, 0) / Math.max(ctx.totals.length, 1);
      const peakIndex = ctx.totals.reduce((best, value, index) => (value > ctx.totals[best] ? index : best), 0);
      const peakBucket = ctx.buckets[peakIndex];
      parts.push(`${ctx.weekly ? '周均' : '日均'} <strong>${formatChartValue(average, ctx.metric)}</strong>`);
      parts.push(`峰值 <strong>${formatChartValue(ctx.maxVal, ctx.metric)}</strong> · ${escapeHtml(peakBucket ? fmtMonthDay(peakBucket.startDate) : '—')}`);
    } else {
      parts.push(`区间累计 <strong>${formatChartValue(ctx.totals[ctx.totals.length - 1] || 0, ctx.metric)}</strong>`);
      parts.push(`覆盖 <strong>${ctx.buckets.length}</strong> 个${ctx.weekly ? '周' : '日'}`);
    }
    if (ctx.compareTotals) parts.push('<span class="meta-chip">虚线 · 上期</span>');
    parts.push(`<span class="meta-chip">${ctx.weekly ? '按周汇总' : '按日汇总'}</span>`);
    if (ctx.visible.length < SERIES.length) {
      parts.push(`<span class="meta-chip">仅显示 ${ctx.visible.length} 类</span>`);
    }
    if (ctx.selectedIndex >= 0) {
      const selectedBucket = ctx.buckets[ctx.selectedIndex];
      parts.push(`<button type="button" class="meta-chip meta-chip--filter" data-action="clear-bucket" title="清除会话表的日期筛选，恢复全部会话"><span>会话表：${escapeHtml(bucketCompactFilterLabel(selectedBucket, ctx.weekly))}</span><span aria-hidden="true">×</span></button>`);
    }
    return parts.join('');
  }

  function chartDataTableHtml(ctx) {
    const columns = ctx.visible.map((series) => `<th scope="col">${series.label}</th>`).join('');
    const rows = ctx.buckets.map((bucket, index) => {
      const values = ctx.displayValues[index];
      return `
        <tr>
          <td>${escapeHtml(bucketFullLabel(bucket, ctx.weekly))}</td>
          ${ctx.visible.map((series) => `<td>${formatChartValue(values[series.key] || 0, ctx.metric)}</td>`).join('')}
          <td>${formatChartValue(ctx.totals[index] || 0, ctx.metric)}</td>
        </tr>
      `;
    }).join('');
    const valueLabel = state.trendMode === 'cumulative' ? '累计值' : '增量值';
    return `
      <details class="chart-data">
        <summary>查看图表数据</summary>
        <div class="data-table-wrap">
          <table class="data-table">
            <caption class="sr-only">${trendChartName()}数据，${rangePhrase()}，${valueLabel}</caption>
            <thead><tr><th scope="col">${ctx.weekly ? '周期' : '日期'}</th>${columns}<th scope="col">合计</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </details>
    `;
  }

  function renderTrendPanel() {
    const root = $('#trendPanel');
    const ctx = getChartContext();
    root.innerHTML = `
      <header class="panel-head">
        <div class="panel-title-block">
          <span class="eyebrow">USAGE TREND</span>
          <h2 id="trendTitle">${trendChartName()}</h2>
        </div>
        <div class="trend-head-controls">
          <div class="segmented small" role="group" aria-label="趋势图指标">
            <button type="button" data-trend-metric="tokens" aria-pressed="${ctx.metric === 'tokens'}">Token</button>
            <button type="button" data-trend-metric="cost" aria-pressed="${ctx.metric === 'cost'}" ${PRICING_ENABLED ? '' : 'disabled title="配置模型单价后可用"'}>费用</button>
          </div>
          <div class="segmented small" role="group" aria-label="趋势图模式">
            <button type="button" data-trend-mode="daily" aria-pressed="${state.trendMode === 'daily'}">${ctx.weekly ? '按周' : '按日'}</button>
            <button type="button" data-trend-mode="cumulative" aria-pressed="${state.trendMode === 'cumulative'}">累计</button>
          </div>
          <button type="button" class="compare-toggle ${state.comparePrevious ? 'is-active' : ''}" data-action="toggle-compare" aria-pressed="${state.comparePrevious}" title="叠加显示前一个等长周期的${chartMetricName()}">对比上期</button>
        </div>
      </header>
      <div class="trend-meta" id="trendMeta">${trendMetaHtml(ctx)}</div>
      <div class="chart-wrap" id="chartWrap">
        <div id="chartCanvas" class="chart-canvas"></div>
        <div id="chartTooltip" class="chart-tooltip" hidden></div>
        <span id="chartLive" class="sr-only" aria-live="polite"></span>
      </div>
      <div class="chart-legend" role="group" aria-label="趋势图显示的${chartMetricName()}类型，仅影响本图">
        ${SERIES.map((series) => `
          <button type="button" class="legend-btn" data-series-toggle="${series.key}" aria-pressed="${!state.hiddenSeries.has(series.key)}" title="在趋势图中显示或隐藏 ${series.label}">
            <span class="legend-dot" style="--dot-color: var(${series.varName})" aria-hidden="true"></span>
            <span class="legend-label">${series.label}</span>
          </button>
        `).join('')}
        <span class="chart-hint" id="trendHelp"><kbd>←</kbd><kbd>→</kbd> 逐${ctx.weekly ? '周' : '日'}查看 · 点击柱体筛会话表 · Enter 固定</span>
      </div>
      ${chartDataTableHtml(ctx)}
    `;
    drawChart();
  }

  function buildTrendSvg(ctx, layout) {
    const { W, H, left, right, top, bottom, plotW, plotH, slot, barW } = layout;
    const count = ctx.buckets.length;
    const baseLabel = `${trendChartName()}，${rangePhrase()}，${ctx.weekly ? '按周' : '按日'}${state.trendMode === 'cumulative' ? '累计' : '堆叠'}柱状图。使用左右方向键切换数据点，Enter 筛选对应${ctx.weekly ? '周' : '日'}的会话，Escape 清除。`;

    const ticks = [0, 0.25, 0.5, 0.75, 1];
    const grid = ticks.map((fraction) => {
      const y = top + plotH - fraction * plotH;
      const isBase = fraction === 0;
      return `
        ${isBase ? `<line class="axis-base" x1="${left}" x2="${W - right}" y1="${y}" y2="${y}"></line>` : `<line class="grid-line" x1="${left}" x2="${W - right}" y1="${y}" y2="${y}"></line>`}
        <text class="axis-label" x="${left - 8}" y="${y + 3.5}" text-anchor="end">${formatChartValue(ctx.niceMax * fraction, ctx.metric)}</text>
      `;
    }).join('');

    const labelIndexes = [];
    if (count <= 7) {
      for (let i = 0; i < count; i += 1) labelIndexes.push(i);
    } else {
      const maxLabels = W < 420 ? 4 : W < 600 ? 5 : 7;
      const step = Math.max(1, Math.ceil((count - 1) / (maxLabels - 1)));
      for (let i = 0; i < count; i += step) labelIndexes.push(i);
      if (labelIndexes[labelIndexes.length - 1] !== count - 1) {
        if (labelIndexes.length > 2 && count - 1 - labelIndexes[labelIndexes.length - 2] < step * 0.6) {
          labelIndexes.splice(labelIndexes.length - 2, 1);
        }
        labelIndexes.push(count - 1);
      }
    }
    const xLabels = labelIndexes.map((index) => {
      const bucket = ctx.buckets[index];
      const x = left + slot * (index + 0.5);
      return `<text class="axis-label" x="${x.toFixed(2)}" y="${H - 8}" text-anchor="middle">${escapeHtml(fmtShort(bucket.startDate))}</text>`;
    }).join('');

    const bars = ctx.buckets.map((bucket, index) => {
      const values = ctx.displayValues[index];
      const segments = [];
      for (const series of ctx.visible) {
        const value = values[series.key] || 0;
        const height = (value / ctx.niceMax) * plotH;
        if (height > 0) segments.push({ series, height, value });
      }
      if (!segments.length) return '';

      const barX = left + slot * index + (slot - barW) / 2;
      let consumed = 0;
      const shapes = segments.map((segment, segIndex) => {
        const isTop = segIndex === segments.length - 1;
        const bottom = top + plotH - consumed;
        const fullTop = bottom - segment.height;
        consumed += segment.height;
        const gap = isTop ? 0 : 1.6;
        const drawTop = fullTop + gap;
        const drawHeight = Math.max(0.9, segment.height - gap);
        const common = `class="bar-seg" fill="var(${segment.series.varName})"`;
        if (isTop) {
          return `<path ${common} d="${roundedTopPath(barX, drawTop, barW, drawHeight, Math.min(5, barW / 2))}"></path>`;
        }
        return `<rect ${common} x="${barX.toFixed(2)}" y="${drawTop.toFixed(2)}" width="${barW.toFixed(2)}" height="${drawHeight.toFixed(2)}"></rect>`;
      }).join('');

      return `<g class="bar-group" data-index="${index}" style="--i:${index}">${shapes}</g>`;
    }).join('');

    const compareLine = ctx.compareTotals && ctx.compareTotals.length
      ? `<polyline class="compare-line" fill="none" points="${ctx.buckets.map((bucket, index) => {
          const value = ctx.compareTotals[index] || 0;
          const x = left + slot * (index + 0.5);
          const y = top + plotH - (value / ctx.niceMax) * plotH;
          return `${x.toFixed(2)},${y.toFixed(2)}`;
        }).join(' ')}"></polyline>`
      : '';

    const hitAreas = ctx.buckets.map((bucket, index) => `
      <rect class="hit-area" data-index="${index}" x="${(left + slot * index).toFixed(2)}" y="${top}" width="${slot.toFixed(2)}" height="${plotH}" fill="transparent"></rect>
    `).join('');

    return `
      <svg id="trendChart" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" tabindex="0" aria-describedby="trendHelp" aria-label="${escapeHtml(baseLabel)}">
        <title>${trendChartName()}</title>
        <desc>${escapeHtml(`${rangePhrase()}，${ctx.weekly ? '按周' : '按日'}${state.trendMode === 'cumulative' ? '累计' : '堆叠'}柱状图，共 ${count} 个数据点。`)}</desc>
        <g aria-hidden="true">
          ${grid}
          <rect class="focus-col" x="0" y="${top}" width="0" height="${plotH}" rx="10"></rect>
          ${bars}
          ${compareLine}
          ${xLabels}
        </g>
        ${hitAreas}
      </svg>
    `;
  }

  function drawChart() {
    const wrap = $('#chartWrap');
    const canvas = $('#chartCanvas');
    if (!wrap || !canvas) return;

    const W = Math.max(240, Math.floor(wrap.clientWidth || 640));
    const ctx = getChartContext();
    const axisMaxLabel = formatChartValue(ctx.niceMax, ctx.metric);
    const H = W < 520 ? 224 : 264;
    const left = Math.min(
      Math.max(W < 360 ? 48 : 56, Math.ceil(axisMaxLabel.length * 6.1) + 16),
      Math.floor(W * 0.46),
    );
    const right = 12;
    const top = 12;
    const bottom = 28;
    const plotW = W - left - right;
    const plotH = H - top - bottom;
    const count = Math.max(buildBuckets().length, 1);
    const slot = plotW / count;
    const barW = count <= 7
      ? Math.min(44, slot * 0.42)
      : count <= 13
        ? Math.min(34, slot * 0.5)
        : Math.max(5, Math.min(18, slot * 0.56));

    const layout = { W, H, left, right, top, bottom, plotW, plotH, slot, barW };
    chartGeometry = { ...layout, count: ctx.buckets.length };

    canvas.innerHTML = buildTrendSvg(ctx, layout);
    const svg = $('#trendChart');
    if (!svg) return;

    svg.addEventListener('keydown', onChartKeydown);
    canvas.querySelectorAll('.hit-area').forEach((area) => {
      const index = Number(area.dataset.index);
      area.addEventListener('pointerenter', () => {
        state.hoverIndex = index;
        state.announceChart = false;
        updateChartFocus();
      });
      area.addEventListener('click', (event) => {
        event.stopPropagation();
        toggleBucketByIndex(index);
      });
    });

    wrap.onpointerleave = () => {
      if (state.hoverIndex !== null) {
        state.hoverIndex = null;
        state.announceChart = false;
        updateChartFocus();
      }
    };
    wrap.onpointermove = (event) => {
      if (state.hoverIndex === null) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest('.hit-area')) {
        state.hoverIndex = null;
        state.announceChart = false;
        updateChartFocus();
      }
    };

    updateChartFocus();
  }

  function updateChartFocus() {
    const wrap = $('#chartWrap');
    const tip = $('#chartTooltip');
    const live = $('#chartLive');
    const svg = $('#trendChart');
    if (!wrap || !tip || !svg || !chartGeometry) return;

    const ctx = getChartContext();
    const activeIndex = state.hoverIndex !== null ? state.hoverIndex : ctx.selectedIndex;
    const hasActive = activeIndex >= 0 && activeIndex < ctx.buckets.length;
    const activeKey = hasActive ? ctx.buckets[activeIndex].key : null;
    const focusCol = wrap.querySelector('.focus-col');
    const bars = wrap.querySelectorAll('.bar-group');

    wrap.classList.toggle('has-focus', hasActive);
    bars.forEach((bar, index) => bar.classList.toggle('is-active', index === activeIndex));

    if (focusCol) {
      if (hasActive) {
        focusCol.setAttribute('x', (chartGeometry.left + chartGeometry.slot * activeIndex + 3).toFixed(2));
        focusCol.setAttribute('width', Math.max(4, chartGeometry.slot - 6).toFixed(2));
        focusCol.style.opacity = '1';
      } else {
        focusCol.style.opacity = '0';
      }
    }

    if (!hasActive) {
      tip.hidden = true;
      tip.classList.remove('is-pinned');
      svg.setAttribute('aria-label', `${trendChartName()}，${rangePhrase()}，${ctx.weekly ? '按周' : '按日'}${state.trendMode === 'cumulative' ? '累计' : '堆叠'}柱状图。使用左右方向键切换数据点，Enter 筛选对应${ctx.weekly ? '周' : '日'}的会话，Escape 清除。`);
      return;
    }

    const bucket = ctx.buckets[activeIndex];
    const values = ctx.displayValues[activeIndex];
    const total = ctx.totals[activeIndex] || 0;
    const isPinned = state.selectedBucket === bucket.key;
    const localTotal = ctx.visible.reduce((sum, series) => sum + (values[series.key] || 0), 0);
    const rows = ctx.visible.map((series) => {
      const value = values[series.key] || 0;
      const percent = localTotal > 0 ? value / localTotal : 0;
      return `
        <div class="tip-row">
          <span class="swatch" style="--swatch: var(${series.varName})"></span>
          <span>${series.label}</span>
          <strong>${formatChartValue(value, ctx.metric)}</strong>
          <span class="tip-pct">${formatPercent(percent, 0)}</span>
        </div>
      `;
    }).join('');
    const compareValue = ctx.compareTotals?.[activeIndex];
    const compareMarkup = compareValue !== undefined
      ? `<div class="tip-compare"><span>上期合计</span><strong>${formatChartValue(compareValue, ctx.metric)}</strong></div>`
      : '';

    let deltaMarkup = '';
    if (state.trendMode === 'daily' && activeIndex > 0) {
      const change = makeChange(total, ctx.totals[activeIndex - 1] || 0);
      deltaMarkup = deltaHtml(change, '', '较上一数据点 ');
    } else if (state.trendMode === 'cumulative') {
      const finalTotal = ctx.totals[ctx.totals.length - 1] || 1;
      deltaMarkup = `<span class="delta flat">${formatPercent(total / finalTotal, 0)}</span>`;
    }

    tip.hidden = false;
    tip.classList.toggle('is-pinned', isPinned);
    tip.innerHTML = `
      <div class="tip-date">${escapeHtml(bucketFullLabel(bucket, ctx.weekly))}<span>${ctx.weekly ? 'WEEK' : 'DAY'}</span></div>
      <div class="tip-total">
        <strong>${formatChartValue(total, ctx.metric)}</strong><span class="tip-unit">${ctx.metric === 'cost' ? 'CNY' : 'tokens'}</span>
        ${deltaMarkup}
      </div>
      <div class="tip-list">${rows}</div>
      ${compareMarkup}
      <div class="tip-foot">${isPinned ? '已筛选下方会话表 · 再次点击取消' : `点击柱体筛选下方会话表${ctx.weekly ? '（本周）' : '（当日）'}`}</div>
    `;

    const wrapWidth = wrap.clientWidth;
    const scale = wrapWidth / chartGeometry.W;
    const centerX = (chartGeometry.left + chartGeometry.slot * (activeIndex + 0.5)) * scale;
    const tipWidth = tip.offsetWidth || 238;
    const left = Math.max(6, Math.min(wrapWidth - tipWidth - 6, centerX - tipWidth / 2));
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.max(6, Math.round(chartGeometry.top * scale))}px`;

    svg.setAttribute('aria-label', `${trendChartName()}，当前 ${bucketFullLabel(bucket, ctx.weekly)}，${state.trendMode === 'cumulative' ? '累计' : '合计'} ${formatChartValue(total, ctx.metric)}${ctx.metric === 'cost' ? '' : ' tokens'}。${ctx.visible.map((series) => `${series.label} ${formatChartValue(values[series.key] || 0, ctx.metric)}`).join('，')}。按 Enter ${isPinned ? '取消筛选' : '筛选该会话范围'}。`);

    if (state.announceChart && live) {
      live.textContent = `${bucketFullLabel(bucket, ctx.weekly)}，合计 ${formatChartValue(total, ctx.metric)}`;
      state.announceChart = false;
    }
  }

  function onChartKeydown(event) {
    const ctx = getChartContext();
    const count = ctx.buckets.length;
    if (!count) return;
    const current = state.hoverIndex !== null ? state.hoverIndex : ctx.selectedIndex;

    if (event.key === 'Enter' || event.key === ' ') {
      if (current === null || current < 0 || current >= count) return;
      event.preventDefault();
      toggleBucketByIndex(current);
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      if (state.selectedBucket !== null) {
        state.selectedBucket = null;
        state.hoverIndex = null;
        state.focusChartAfterRender = true;
        renderTrendPanel();
        renderTable();
        finalizeRender({ chartFocus: true });
      } else if (state.hoverIndex !== null) {
        state.hoverIndex = null;
        updateChartFocus();
      }
      return;
    }

    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();

    let next;
    if (current === null || current < 0) {
      next = event.key === 'ArrowLeft' || event.key === 'End' ? count - 1 : 0;
    } else if (event.key === 'ArrowLeft') {
      next = Math.max(0, current - 1);
    } else if (event.key === 'ArrowRight') {
      next = Math.min(count - 1, current + 1);
    } else if (event.key === 'Home') {
      next = 0;
    } else {
      next = count - 1;
    }

    state.hoverIndex = next;
    state.announceChart = true;
    updateChartFocus();
  }

  function toggleBucketByIndex(index) {
    const ctx = getChartContext();
    const bucket = ctx.buckets[index];
    if (!bucket) return;

    state.selectedBucket = state.selectedBucket === bucket.key ? null : bucket.key;
    state.hoverIndex = index;
    state.page = 1;
    state.focusChartAfterRender = true;
    renderTrendPanel();
    renderTable();
    finalizeRender({ chartFocus: true });
  }

  function toggleSeries(key) {
    if (!SERIES_BY_KEY[key]) return false;
    if (!state.hiddenSeries.has(key) && state.hiddenSeries.size >= SERIES.length - 1) {
      showToast('至少保留一个 Token 类型，趋势图才有内容');
      return false;
    }
    if (state.hiddenSeries.has(key)) state.hiddenSeries.delete(key);
    else state.hiddenSeries.add(key);
    state.hoverIndex = null;
    return true;
  }

  function scheduleChartRedraw() {
    if (redrawFrame) return;
    redrawFrame = requestAnimationFrame(() => {
      redrawFrame = 0;
      const nextCompact = isCompactViewport();
      if (nextCompact !== compactViewport) {
        compactViewport = nextCompact;
        const hadBucket = state.selectedBucket !== null;
        state.selectedBucket = null;
        state.hoverIndex = null;
        state.page = 1;
        state.sliceHover = null;
        state.focusAfter = null;
        state.focusChartAfterRender = false;
        renderAll();
        if (hadBucket) showToast('视口已切换，已清除会话表的日期筛选');
        return;
      }
      const wrap = $('#chartWrap');
      if (!wrap) return;
      fitNumberElements();
      const width = Math.max(240, Math.floor(wrap.clientWidth || 0));
      if (!chartGeometry || chartGeometry.W !== width) drawChart();
    });
  }

  /* ========================================================================
     Composition donut
     ======================================================================== */

  function donutSvg(usage, total) {
    const radius = 84;
    const gap = 0.9;
    let offset = 0;
    let markup = `<circle class="donut-base" cx="110" cy="110" r="${radius}" pathLength="100"></circle>`;

    for (const series of SERIES) {
      const value = usage[series.field] || 0;
      const raw = total > 0 ? (value / total) * 100 : 0;
      const length = Math.max(0, raw - (raw > 0 ? gap : 0));
      if (length > 0) {
        markup += `<circle class="donut-seg" data-slice="${series.key}" cx="110" cy="110" r="${radius}" pathLength="100" stroke="var(${series.varName})" stroke-dasharray="${length.toFixed(3)} ${(100 - length).toFixed(3)}" stroke-dashoffset="${(-offset).toFixed(3)}" transform="rotate(-90 110 110)"></circle>`;
      }
      offset += raw;
    }
    return markup;
  }

  function renderMixPanel() {
    const root = $('#mixPanel');
    const agg = aggregate(getCurrentSamples());
    const usage = agg.usage;
    const total = totalTokensOf(usage);
    const input = inputTokensOf(usage);
    const inputShare = total > 0 ? input / total : 0;
    const rows = SERIES.map((series) => {
      const value = usage[series.field] || 0;
      const share = total > 0 ? value / total : 0;
      return `
        <button type="button" class="mix-row" data-slice="${series.key}" aria-pressed="${state.slicePinned === series.key}" style="--swatch: var(${series.varName})" title="查看 ${series.label} 详情">
          <span class="mix-row-label"><span class="swatch" aria-hidden="true"></span>${series.label}</span>
          <span class="mix-row-value">${formatInteger(value)}</span>
          <span class="mix-row-pct">${formatPercent(share)}</span>
        </button>
      `;
    }).join('');

    root.innerHTML = `
      <header class="panel-head">
        <div class="panel-title-block">
          <span class="eyebrow">COMPOSITION</span>
          <h2 id="mixTitle">用量构成</h2>
        </div>
        <span class="mix-head-chip">${rangeShortLabel()}</span>
      </header>
      <div class="mix-content">
        <div class="donut-zone">
          <svg class="donut-svg" viewBox="0 0 220 220" aria-hidden="true" focusable="false">${donutSvg(usage, total)}</svg>
          <div class="donut-center">
            <span class="donut-center-value" id="donutCenterValue">${formatPercent(inputShare)}</span>
            <span class="donut-center-label" id="donutCenterLabel">输入占比</span>
            <span class="donut-center-sub" id="donutCenterSub">未缓存 + 缓存读/写</span>
          </div>
        </div>
        <div>
          <div class="mix-list" role="group" aria-label="Token 类型构成">${rows}</div>
          <div class="mix-foot"><span>合计 <strong>${formatInteger(total)}</strong> tokens</span><span>点击类型查看占比</span></div>
        </div>
      </div>
    `;

    bindMixInteractions();
    updateMixFocus();
  }

  function bindMixInteractions() {
    const root = $('#mixPanel');
    root.querySelectorAll('.donut-seg').forEach((segment) => {
      const key = segment.dataset.slice;
      segment.addEventListener('pointerenter', () => {
        state.sliceHover = key;
        updateMixFocus();
      });
      segment.addEventListener('pointerleave', () => {
        if (state.sliceHover === key) {
          state.sliceHover = null;
          updateMixFocus();
        }
      });
    });

    root.querySelectorAll('.mix-row').forEach((row) => {
      const key = row.dataset.slice;
      row.addEventListener('pointerenter', () => {
        state.sliceHover = key;
        updateMixFocus();
      });
      row.addEventListener('pointerleave', () => {
        if (state.sliceHover === key) {
          state.sliceHover = null;
          updateMixFocus();
        }
      });
      row.addEventListener('focus', () => {
        state.sliceHover = key;
        updateMixFocus();
      });
      row.addEventListener('blur', () => {
        if (state.sliceHover === key) {
          state.sliceHover = null;
          updateMixFocus();
        }
      });
    });
  }

  function toggleSlice(key) {
    if (!SERIES_BY_KEY[key]) return;
    const wasPinned = state.slicePinned === key;
    state.slicePinned = wasPinned ? null : key;
    if (wasPinned) state.sliceHover = null;
    updateMixFocus();
  }

  function updateMixFocus() {
    const root = $('#mixPanel');
    if (!root) return;
    const agg = aggregate(getCurrentSamples());
    const usage = agg.usage;
    const total = totalTokensOf(usage);
    const input = inputTokensOf(usage);
    const activeKey = state.sliceHover || state.slicePinned;

    root.querySelectorAll('.donut-seg').forEach((segment) => {
      const key = segment.dataset.slice;
      const active = key === activeKey;
      segment.classList.toggle('is-active', active);
      segment.style.opacity = activeKey && !active ? '0.26' : '1';
    });

    root.querySelectorAll('.mix-row').forEach((row) => {
      const key = row.dataset.slice;
      row.classList.toggle('is-active', key === activeKey);
      row.setAttribute('aria-pressed', String(state.slicePinned === key));
    });

    const valueEl = $('#donutCenterValue');
    const labelEl = $('#donutCenterLabel');
    const subEl = $('#donutCenterSub');
    if (!valueEl || !labelEl || !subEl) return;

    if (activeKey) {
      const series = SERIES_BY_KEY[activeKey];
      const value = usage[series.field] || 0;
      valueEl.textContent = formatPercent(total > 0 ? value / total : 0);
      labelEl.textContent = `${series.label}占比`;
      subEl.textContent = '占总量比例';
    } else {
      valueEl.textContent = formatPercent(total > 0 ? input / total : 0);
      labelEl.textContent = '输入占比';
      subEl.textContent = total > 0 ? '未缓存 + 缓存读/写' : '暂无用量';
    }
  }

  /* ========================================================================
     Model breakdown
     ======================================================================== */

  function renderModelPanel() {
    const root = $('#modelPanel');
    const metric = state.modelMetric;
    const valueOf = (model) => (metric === 'cost' ? (model.priced ? model.cost : 0) : model.total);
    const stats = [...getModelStats()].sort((a, b) =>
      metric === 'cost'
        ? (valueOf(b) - valueOf(a)) || (b.total - a.total)
        : b.total - a.total,
    );
    const maxValue = Math.max(...stats.map(valueOf), 1);
    const accountStats = getAccountStats().sort((a, b) =>
      metric === 'cost'
        ? ((b.priced ? b.cost : 0) - (a.priced ? a.cost : 0)) || (b.total - a.total)
        : b.total - a.total,
    );
    const hasScope = state.model !== 'all' || state.account !== 'all' || state.workspace !== 'all' || state.sessionType !== 'all';
    const footNote = metric === 'cost'
      ? '按已配置单价估算；— 表示未定价'
      : hasScope
        ? `已聚焦 ${escapeHtml(filterScopeLabel())}`
        : '点击模型或账号，聚焦全页数据';
    const unpricedNames = Array.from(new Set(
      getCurrentSamples().filter((sample) => sample.cost === null).map((sample) => sample.model),
    )).sort((left, right) => left.localeCompare(right));
    const pricingWarning = unpricedNames.length
      ? `<div class="pricing-warning"><span>${PRICING_ENABLED ? '未定价模型' : '尚未配置模型单价'}：${unpricedNames.map((name) => escapeHtml(name)).join('、')}${PRICING_ENABLED ? '。费用估算不完整。' : '。'}</span><button type="button" class="btn secondary" data-action="open-settings">配置单价</button></div>`
      : '';
    const accountPills = accountStats.map((account) => {
      const active = state.account === account.id;
      const value = metric === 'cost'
        ? (account.priced ? formatMoney(account.cost) : '—')
        : formatInteger(account.total);
      const title = active ? `取消只看 ${account.name}` : `只看 ${account.name}`;
      return `
        <button type="button" class="account-pill ${active ? 'is-active' : ''}" data-account-filter="${escapeHtml(account.id)}" aria-pressed="${active}" title="${escapeHtml(title)}">
          <span>${escapeHtml(account.name)}</span>
          <span class="account-pill-value">${value}</span>
        </button>
      `;
    }).join('');

    root.innerHTML = `
      <header class="panel-head model-head">
        <div class="panel-title-block">
          <span class="eyebrow">BY ACCOUNT &amp; MODEL</span>
          <h2 id="modelTitle">模型与账号</h2>
        </div>
        <div class="model-head-controls">
          <span class="model-scope-tag">${rangeShortLabel()} · 按账号与模型</span>
          <div class="segmented small" role="group" aria-label="模型面板显示指标">
            <button type="button" data-model-metric="tokens" aria-pressed="${metric === 'tokens'}">Token</button>
            <button type="button" data-model-metric="cost" aria-pressed="${metric === 'cost'}" ${PRICING_ENABLED ? '' : 'disabled title="在插件配置中填写 prices 后可用"'}>费用</button>
          </div>
        </div>
      </header>
      <div class="account-filter" role="group" aria-label="按账号筛选全页数据">
        <span class="account-filter-label">账号</span>
        <button type="button" class="account-pill ${state.account === 'all' ? 'is-active' : ''}" data-account-filter="all" aria-pressed="${state.account === 'all'}" title="显示全部账号">全部账号</button>
        ${accountPills}
      </div>
      <div class="model-list" role="group" aria-label="按模型筛选全页数据">
        ${stats.length ? stats.map((model, index) => {
          const itemValue = valueOf(model);
          const share = metric === 'cost' ? (model.priced ? model.costShare : 0) : model.share;
          const shareText = metric === 'cost' && !model.priced ? '—' : formatPercent(share);
          const displayValue = metric === 'cost' ? (model.priced ? formatMoney(model.cost) : '—') : formatInteger(model.total);
          const shareTitle = metric === 'cost'
            ? (model.priced ? `估算费用占比 ${shareText}` : '未配置该模型单价')
            : `Token 用量占比 ${shareText}`;
          const rowLabel = `${model.accountName} · ${model.name}`;
          const rowTitle = state.model === model.id ? `取消只看 ${rowLabel}` : `只看 ${rowLabel}`;
          return `
            <button type="button" class="model-row ${state.model === model.id ? 'is-active' : ''}" data-model-filter="${escapeHtml(model.id)}" aria-pressed="${state.model === model.id}" title="${escapeHtml(rowTitle)}">
              <span class="model-rank">${String(index + 1).padStart(2, '0')}</span>
              <span class="model-body">
                <span class="model-top">
                  <span class="model-name">${escapeHtml(model.name)}</span>
                  <span class="model-share" title="${escapeHtml(shareTitle)}"><span class="model-share-prefix">${metric === 'cost' ? '费用' : 'Token'} </span>${shareText}</span>
                </span>
                <span class="model-account">${escapeHtml(model.accountName)}</span>
                <span class="model-track"><span class="model-fill" style="width:${(maxValue > 0 ? (itemValue / maxValue) * 100 : 0).toFixed(1)}%"></span></span>
              </span>
              <span class="model-value-wrap">
                <span class="model-value">${displayValue}</span>
                <span class="model-sessions">${model.sessions} 个会话</span>
              </span>
            </button>
          `;
        }).join('') : '<p class="empty-text">当前范围暂无模型用量。</p>'}
      </div>
      <div class="model-foot">
        <span>${footNote}</span>
        ${state.model === 'all' ? '' : '<button type="button" class="model-reset" data-action="clear-model">查看全部模型 <span aria-hidden="true">×</span></button>'}
      </div>
      ${pricingWarning}
    `;
  }

  /* ========================================================================
     Signals
     ======================================================================== */

  function renderSignalPanel() {
    const root = $('#signalPanel');
    const samples = getCurrentSamples();
    const views = getCurrentSessionViews();
    const currentAgg = aggregate(samples);
    const total = totalTokensOf(currentAgg.usage);
    const peak = getPeakDay(samples);
    const average = state.range > 0 ? total / state.range : 0;
    const savings = currentAgg.savings;
    const cacheRead = currentAgg.usage.cacheReadTokens;
    const inputTotal = inputTokensOf(currentAgg.usage);
    const savingsComplete = PRICING_ENABLED && currentAgg.unpricedCount === 0;
    const topSessions = [...views].sort((a, b) => b.total - a.total).slice(0, 3);
    const topTotal = topSessions.reduce((sum, session) => sum + session.total, 0);
    const topShare = total > 0 ? topTotal / total : 0;

    const peakDesc = peak.total > 0
      ? `单日 <strong>${formatInteger(peak.total)}</strong> tokens，较日均${peak.total >= average ? '高' : '低'} ${Math.abs(average > 0 ? (peak.total / average - 1) * 100 : 0).toFixed(0)}%。`
      : '当前筛选下暂无会话记录。';
    let cacheValue = '—';
    let cacheDesc = '当前范围内暂无缓存读取。';
    if (cacheRead > 0) {
      if (savingsComplete) {
        cacheValue = formatMoney(savings);
        cacheDesc = `缓存读取 <strong>${formatInteger(cacheRead)}</strong>，相比未缓存输入少花约 <strong>${formatMoney(savings)}</strong>（按已配置单价）。`;
      } else {
        cacheValue = inputTotal > 0 ? formatPercent(cacheRead / inputTotal) : '—';
        cacheDesc = PRICING_ENABLED
          ? `缓存读取 <strong>${formatInteger(cacheRead)}</strong>，占输入 ${formatPercent(inputTotal > 0 ? cacheRead / inputTotal : 0)}；部分模型未配置单价。`
          : `缓存读取 <strong>${formatInteger(cacheRead)}</strong>，占输入 ${formatPercent(inputTotal > 0 ? cacheRead / inputTotal : 0)}。在插件配置中填写单价后可查看节省金额。`;
      }
    }
    const topSessionsMarkup = topSessions.length
      ? `
        <div class="top-session-list">
          ${topSessions.map((session, index) => `
            <button type="button" class="top-session" data-session-open="${session.id}" aria-label="查看会话：${escapeHtml(session.title)}，总量 ${formatInteger(session.total)} tokens">
              <span class="top-session-rank">${String(index + 1).padStart(2, '0')}</span>
              <span class="top-session-title">${escapeHtml(session.title)}</span>
              <span class="top-session-value">${formatInteger(session.total)}</span>
            </button>
          `).join('')}
        </div>
        <p class="signal-desc">Top 3 合计占当前范围 <strong>${formatPercent(topShare)}</strong>，点击查看逐轮明细。</p>
      `
      : '<div class="signal-value">—</div><p class="signal-desc">当前筛选下暂无会话。</p>';

    root.innerHTML = `
      <header class="panel-head">
        <div class="panel-title-block">
          <span class="eyebrow">SIGNALS</span>
          <h2 id="signalTitle">用量信号</h2>
        </div>
      </header>
      <div class="signal-list">
        <div class="signal-item">
          <span class="signal-index">01</span>
          <div>
            <div class="signal-label">PEAK DAY · 单日峰值</div>
            <div class="signal-value">${peak.total > 0 ? fmtMonthDay(peak.date) : '—'}</div>
            <p class="signal-desc">${peakDesc}</p>
          </div>
        </div>
        <div class="signal-item">
          <span class="signal-index">02</span>
          <div>
            <div class="signal-label">CACHE SAVINGS · 缓存效率</div>
            <div class="signal-value">${cacheValue}</div>
            <p class="signal-desc">${cacheDesc}</p>
          </div>
        </div>
        <div class="signal-item signal-item--top">
          <span class="signal-index">03</span>
          <div>
            <div class="signal-label">TOP SESSIONS · 最耗会话</div>
            ${topSessionsMarkup}
          </div>
        </div>
      </div>
    `;
  }

  /* ========================================================================
     Workspace and session-origin split
     ======================================================================== */

  function topSessionsForWorkspace(workspaceId) {
    return getSessionViews(
      getRangeStart(),
      getRangeEndIdx(),
      state.model,
      null,
      state.account,
      state.sessionType,
      workspaceId,
    ).sort((left, right) => right.total - left.total).slice(0, 5);
  }

  function renderWorkspacePanel() {
    const root = $('#workspacePanel');
    if (!root) return;
    const stats = getWorkspaceStats();
    const typeStats = getSessionTypeStats();
    const typeTotal = typeStats.reduce((sum, entry) => sum + entry.total, 0);
    const typePills = typeStats.map((entry) => `
      <button type="button" class="account-pill ${state.sessionType === entry.id ? 'is-active' : ''}" data-session-type-filter="${entry.id}" aria-pressed="${state.sessionType === entry.id}" title="${entry.sessions} 个会话，${formatInteger(entry.total)} tokens，占 ${formatPercent(entry.share)}${PRICING_ENABLED ? `；估算费用 ${formatMoney(entry.cost)}（${formatPercent(entry.costShare)}）` : ''}">
        <span>${entry.label}</span>
        <span class="account-pill-value">${formatPercent(entry.share)}</span>
      </button>
    `).join('');
    const rows = stats.map((workspace, index) => {
      const active = state.workspace === workspace.id;
      const expanded = state.expandedWorkspace === workspace.id;
      const topSessions = expanded ? topSessionsForWorkspace(workspace.id) : [];
      const topMarkup = expanded
        ? `<div class="workspace-top-list">
            ${topSessions.length ? topSessions.map((session) => `
              <button type="button" class="top-session workspace-top-session" data-session-open="${session.id}" aria-label="查看会话：${escapeHtml(session.title)}，总量 ${formatInteger(session.total)} tokens">
                <span class="top-session-title">${escapeHtml(session.title)}</span>
                <span class="top-session-value">${formatInteger(session.total)}</span>
              </button>
            `).join('') : '<p class="empty-text">当前筛选下该工作区暂无会话。</p>'}
          </div>`
        : '';
      return `
        <div class="workspace-item ${active ? 'is-active' : ''}">
          <div class="workspace-row">
            <button type="button" class="workspace-main" data-workspace-filter="${escapeHtml(workspace.id)}" aria-pressed="${active}" title="${escapeHtml(state.workspace === workspace.id ? '取消只看此工作区' : `只看 ${workspace.name}`)}">
              <span class="model-rank">${String(index + 1).padStart(2, '0')}</span>
              <span class="workspace-body">
                <span class="workspace-name">${escapeHtml(workspace.name)}</span>
                <span class="workspace-meta">${workspace.sessions} 个会话 · 占 ${formatPercent(workspace.share)} · ${workspace.priced ? formatMoney(workspace.cost) : '—'}</span>
                <span class="model-track"><span class="model-fill" style="width:${(stats[0].total > 0 ? (workspace.total / stats[0].total) * 100 : 0).toFixed(1)}%"></span></span>
              </span>
              <span class="workspace-value">${formatInteger(workspace.total)}</span>
            </button>
            <button type="button" class="workspace-expand" data-workspace-expand="${escapeHtml(workspace.id)}" aria-expanded="${expanded}" aria-label="${expanded ? '收起' : '展开'} ${escapeHtml(workspace.name)} 的 Top 会话">${expanded ? '收起' : 'Top 会话'}</button>
          </div>
          ${topMarkup}
        </div>
      `;
    }).join('');

    root.innerHTML = `
      <header class="panel-head">
        <div class="panel-title-block">
          <span class="eyebrow">BY WORKSPACE &amp; SESSION ORIGIN</span>
          <h2 id="workspaceTitle">工作区与会话来源</h2>
        </div>
        <span class="model-scope-tag">${rangeShortLabel()} · 按工作区</span>
      </header>
      <div class="account-filter session-type-filter" role="group" aria-label="按会话来源筛选全页数据">
        <span class="account-filter-label">来源</span>
        <button type="button" class="account-pill ${state.sessionType === 'all' ? 'is-active' : ''}" data-session-type-filter="all" aria-pressed="${state.sessionType === 'all'}" title="显示全部会话来源">
          <span>全部会话</span><span class="account-pill-value">${formatPercent(typeTotal > 0 ? 1 : 0)}</span>
        </button>
        ${typePills}
      </div>
      <div class="workspace-list" role="group" aria-label="工作区用量排行">
        ${rows || '<p class="empty-text">当前筛选下暂无工作区用量。</p>'}
      </div>
      <div class="model-foot">
        <span>工作区来自会话记录的工作目录；会话来源以 DSH 记录的 origin 分类。</span>
        ${state.workspace === 'all' ? '' : '<button type="button" class="model-reset" data-action="clear-workspace">查看全部工作区 <span aria-hidden="true">×</span></button>'}
      </div>
    `;
  }

  /* ========================================================================
     Monthly budget strip
     ======================================================================== */

  function renderBudgetPanel() {
    const root = $('#budgetPanel');
    const alert = $('#budgetAlert');
    if (!root) return;
    const budgetState = getBudgetState();
    if (!budgetState) {
      root.innerHTML = `
        <div class="budget-empty">
          <div>
            <span class="eyebrow">MONTHLY BUDGET</span>
            <strong>本月预算</strong>
            <span>尚未设置月度预算；设置后会按自然月统计并给出月末预测。</span>
          </div>
          <button type="button" class="btn secondary" data-action="open-settings">设置预算</button>
        </div>
      `;
      if (alert) alert.hidden = true;
      return;
    }
    if (budgetState.unavailable) {
      root.innerHTML = `
        <div class="budget-empty">
          <div><span class="eyebrow">MONTHLY BUDGET</span><strong>本月预算</strong><span>当前数据窗口未覆盖本月起点，暂时无法计算预算进度。</span></div>
          <button type="button" class="btn secondary" data-action="open-settings">调整预算</button>
        </div>
      `;
      if (alert) alert.hidden = true;
      return;
    }
    if (!PRICING_ENABLED) {
      root.innerHTML = `
        <div class="budget-empty">
          <div><span class="eyebrow">MONTHLY BUDGET</span><strong>本月预算</strong><span>配置模型单价后，预算才能按金额统计。</span></div>
          <button type="button" class="btn secondary" data-action="open-settings">设置单价与预算</button>
        </div>
      `;
      if (alert) alert.hidden = true;
      return;
    }
    const rows = budgetState.rows.map((row) => {
      const status = budgetStatus(row.percent);
      const width = Math.min(100, row.percent * 100);
      const remaining = Math.max(0, row.budget - row.spent);
      const note = row.costComplete
        ? ''
        : '<span class="budget-partial">含未定价模型，金额不完整</span>';
      return `
        <div class="budget-row budget-row--${status}">
          <div class="budget-row-head">
            <span class="budget-name">${escapeHtml(row.label)}</span>
            <span class="budget-amount"><strong>${row.costComplete ? formatMoney(row.spent) : `≥ ${formatMoney(row.spent)}`}</strong><span> / ${formatMoney(row.budget)}</span></span>
          </div>
          <div class="budget-bar" role="progressbar" aria-label="${escapeHtml(row.label)}预算使用进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(width)}">
            <span style="width:${width.toFixed(1)}%"></span>
          </div>
          <div class="budget-row-foot">
            <span>已用 ${formatPercent(row.percent)} · ${row.percent >= 1 ? '已超出预算' : `剩余 ${formatMoney(remaining)}`}${note}</span>
            ${row.forecast !== null ? `<span>月末预测 ${formatMoney(row.forecast)}</span>` : ''}
          </div>
        </div>
      `;
    }).join('');
    root.innerHTML = `
      <div class="budget-head">
        <div class="budget-title-block">
          <span class="eyebrow">MONTHLY BUDGET · ${escapeHtml(budgetState.monthLabel)}</span>
          <h2 id="budgetTitle">本月预算</h2>
        </div>
        <button type="button" class="btn secondary" data-action="open-settings">预算与单价设置</button>
      </div>
      <div class="budget-list">${rows}</div>
      <p class="budget-note">按自然月统计，${budgetState.elapsedDays}/${budgetState.daysInMonth} 天已过；此面板不受上方筛选器影响。实际账单以供应商为准。</p>
    `;
    const warnings = budgetState.rows
      .filter((row) => row.costComplete && row.percent >= 0.8)
      .sort((left, right) => right.percent - left.percent);
    if (alert) {
      if (warnings.length) {
        const top = warnings[0];
        alert.hidden = false;
        alert.classList.toggle('is-over', top.percent >= 1);
        alert.innerHTML = `<strong>${top.percent >= 1 ? '预算已超出' : '预算提醒'}</strong><span>${escapeHtml(top.label)}已使用 ${formatPercent(top.percent)}（${formatMoney(top.spent)} / ${formatMoney(top.budget)}）。</span><button type="button" class="btn secondary" data-action="open-settings">调整预算</button>`;
      } else {
        alert.hidden = true;
        alert.textContent = '';
      }
    }
  }

  /* ========================================================================
     Weekday × hour heatmap
     ======================================================================== */

  function renderHeatmapPanel() {
    const root = $('#heatmapPanel');
    if (!root) return;
    const samples = getCurrentSamples();
    const weekdayOrder = [1, 2, 3, 4, 5, 6, 0];
    const cellTotals = new Map();
    let eligibleTotal = 0;
    let offPeakTotal = 0;
    let offPeakSavings = 0;
    for (const sample of samples) {
      const date = new Date(sample.t);
      const key = `${date.getDay()}:${date.getHours()}`;
      cellTotals.set(key, (cellTotals.get(key) || 0) + sample.total);
      const baseRate = PRICES[`${sample.provider}/${sample.model}`] ?? PRICES[sample.model];
      if (baseRate?.offPeak) {
        eligibleTotal += sample.total;
        if (!isPeakTimeCst(sample.t)) {
          offPeakTotal += sample.total;
          if (sample.cost !== null) {
            const peakCost = computeSampleCosts(sample.usage, baseRate).cost;
            if (peakCost !== null) offPeakSavings += Math.max(0, peakCost - sample.cost);
          }
        }
      }
    }
    const max = Math.max(...cellTotals.values(), 0);
    const topCells = Array.from(cellTotals.entries())
      .filter(([, value]) => value > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3);
    const hours = Array.from({ length: 24 }, (_, hour) => hour);
    const cells = weekdayOrder.map((day) => `
      <span class="heat-day">${WEEKDAYS[day]}</span>
      ${hours.map((hour) => {
        const value = cellTotals.get(`${day}:${hour}`) || 0;
        const alpha = max > 0 && value > 0 ? Math.max(8, Math.round(Math.sqrt(value / max) * 85)) : 0;
        const label = `${WEEKDAYS[day]} ${pad2(hour)}:00–${pad2((hour + 1) % 24)}:00`;
        return `<span class="heat-cell ${value === 0 ? 'is-empty' : ''}" style="--heat-alpha:${alpha}%" title="${label} · ${formatInteger(value)} tokens"></span>`;
      }).join('')}
    `).join('');
    const topMarkup = topCells.length
      ? topCells.map(([key, value]) => {
          const [day, hour] = key.split(':').map(Number);
          return `<span class="heat-top-item"><strong>${WEEKDAYS[day]} ${pad2(hour)}:00</strong> ${formatInteger(value)} tokens</span>`;
        }).join('')
      : '<span class="empty-text">当前筛选下暂无时段数据。</span>';
    let advice = '';
    if (eligibleTotal > 0) {
      const share = offPeakTotal / eligibleTotal;
      advice = `已启用 DeepSeek 分时价：当前筛选下支持分时价的模型有 ${formatPercent(share)} 的 Token 发生在空闲时段，本期比全按高峰价少估算 ${formatMoney(offPeakSavings)}（未计法定节假日）。`;
    } else if (Object.values(PRICES).some((rate) => rate.offPeak)) {
      advice = '已配置分时价；当前筛选下没有命中带分时价的模型。';
    }
    root.innerHTML = `
      <header class="panel-head">
        <div class="panel-title-block">
          <span class="eyebrow">WHEN YOU USE IT</span>
          <h2 id="heatmapTitle">使用时段</h2>
        </div>
        <span class="model-scope-tag">${rangeShortLabel()} · 本地时间</span>
      </header>
      <div class="heatmap-top">${topMarkup}</div>
      <div class="heatmap-scroll" role="region" aria-label="按星期和小时的使用时段热力图" tabindex="0">
        <div class="heatmap" role="img" aria-label="按星期和小时汇总的 Token 用量热力图，深色代表用量更高">
          <span class="heat-corner"></span>
          ${hours.map((hour) => `<span class="heat-hour">${hour % 3 === 0 ? `${pad2(hour)}时` : ''}</span>`).join('')}
          ${cells}
        </div>
      </div>
      <div class="heatmap-legend"><span class="heat-legend-swatch"></span>低 → 高（按 Token）<span class="heatmap-foot">${samples.length} 个用量样本</span></div>
      ${advice ? `<p class="heatmap-advice">${advice}</p>` : '<p class="heatmap-advice">配置 DeepSeek 峰谷分时价后，这里会显示空闲时段占比和预计节省。</p>'}
    `;
  }

  /* ========================================================================
     Session table
     ======================================================================== */

  function getTableData() {
    const start = getRangeStart();
    let bucket = null;
    if (state.selectedBucket) {
      bucket = buildBuckets().find((item) => item.key === state.selectedBucket) ?? null;
      if (!bucket) state.selectedBucket = null;
    }
    let rows = getSessionViews(start, getRangeEndIdx(), state.model, bucket, state.account, state.sessionType, state.workspace);

    const query = state.search.trim().toLowerCase();
    if (query) {
      rows = rows.filter((session) =>
        session.title.toLowerCase().includes(query) ||
        session.id.toLowerCase().includes(query) ||
        session.modelName.toLowerCase().includes(query) ||
        session.accountLabel.toLowerCase().includes(query) ||
        session.workspaceName.toLowerCase().includes(query) ||
        session.sessionTypeLabel.toLowerCase().includes(query),
      );
    }

    const sorters = {
      date: (session) => session.timestamp,
      total: (session) => session.total,
      input: (session) => session.input,
      output: (session) => session.output,
      cacheHit: (session) => session.cacheHit,
    };
    const sorter = sorters[state.sortKey] || sorters.date;
    const direction = state.sortDir === 'asc' ? 1 : -1;

    return [...rows].sort((a, b) => {
      const diff = sorter(a) - sorter(b);
      if (diff !== 0) return diff * direction;
      return b.timestamp - a.timestamp;
    });
  }

  function tableRowHtml(session) {
    const accountTitle = session.modelDetails?.length
      ? session.modelDetails.map((detail) => `${detail.accountName} · ${detail.model}`).join('、')
      : session.accountLabel;
    return `
      <tr data-session-row="${session.id}">
        <td class="session-title-cell">
          <button type="button" class="session-title-btn" data-session-open="${session.id}" aria-label="查看会话详情：${escapeHtml(session.title)}">
            <span>${escapeHtml(session.title)}</span>
            <svg class="row-open" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11 11 3M5 3h6v6"></path></svg>
          </button>
          <span class="session-id">${escapeHtml(session.id)} <span class="session-workspace">· ${escapeHtml(session.workspaceName)}</span></span>
        </td>
        <td>
          <span class="model-stack">
            <span class="model-chip">${escapeHtml(session.modelName)}</span>
            <span class="account-chip" title="${escapeHtml(accountTitle)}">${escapeHtml(session.accountLabel)}</span>
            ${session.sessionType === 'main' ? '' : `<span class="kind-chip">${escapeHtml(session.sessionTypeLabel)}</span>`}
          </span>
        </td>
        <td class="num"><span class="date-cell">${escapeHtml(fmtDateTime(session.timestamp))}</span></td>
        <td class="num" data-label="总量">${formatInteger(session.total)}</td>
        <td class="num muted-num" data-label="输入">${formatInteger(session.input)}</td>
        <td class="num muted-num" data-label="输出">${formatInteger(session.output)}</td>
        <td class="num" data-label="缓存命中">
          <span class="cache-cell" aria-label="缓存命中率 ${formatPercent(session.cacheHit)}">
            <span class="cache-mini" aria-hidden="true"><span style="width:${Math.min(100, session.cacheHit * 100).toFixed(1)}%"></span></span>
            ${formatPercent(session.cacheHit)}
          </span>
        </td>
      </tr>
    `;
  }

  function renderTable() {
    const rows = getTableData();
    const totalCount = rows.length;
    const pageCount = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
    state.page = Math.min(pageCount, Math.max(1, state.page));
    const startIndex = (state.page - 1) * PAGE_SIZE;
    const pageRows = rows.slice(startIndex, startIndex + PAGE_SIZE);
    const tbody = $('#sessionBody');
    const meta = $('#tableMeta');
    const pagination = $('#tablePagination');
    const searchInput = $('#sessionSearch');
    const exportButton = $('#exportBtn');

    if (searchInput && searchInput.value !== state.search) searchInput.value = state.search;
    if (exportButton) exportButton.disabled = totalCount === 0;
    const sortSelect = $('#sortSelect');
    if (sortSelect && sortSelect.value !== state.sortKey) sortSelect.value = state.sortKey;
    const sortDirButton = $('#sortDirBtn');
    if (sortDirButton) {
      sortDirButton.dataset.dir = state.sortDir;
      const nextDirLabel = state.sortDir === 'desc' ? '当前降序，点击切换为升序' : '当前升序，点击切换为降序';
      sortDirButton.setAttribute('aria-label', nextDirLabel);
      sortDirButton.title = nextDirLabel;
    }

    $$('#tablePanel thead th[data-sort-col]').forEach((header) => {
      const key = header.dataset.sortCol;
      header.setAttribute('aria-sort', key === state.sortKey ? (state.sortDir === 'asc' ? 'ascending' : 'descending') : 'none');
    });

    const activeBucket = state.selectedBucket
      ? buildBuckets().find((bucket) => bucket.key === state.selectedBucket)
      : null;
    const bucketChip = activeBucket
      ? `<button type="button" class="filter-chip" data-action="clear-bucket" title="移除会话表的日期范围筛选"><span>${escapeHtml(bucketFilterLabel(activeBucket, getBucketSize(state.range) > 1))}</span><span class="chip-x" aria-hidden="true">×</span></button>`
      : '';

    meta.innerHTML = `
      <span class="table-meta-count"><strong>${totalCount}</strong> 个会话</span>
      <span class="table-meta-dot" aria-hidden="true">·</span>
      <span>点击会话标题查看详情</span>
      ${bucketChip}
    `;

    if (!pageRows.length) {
      const filtersActive = state.search.trim().length > 0 || state.account !== 'all' || state.model !== 'all' || state.selectedBucket !== null;
      tbody.innerHTML = `
        <tr class="table-empty-row">
          <td class="table-empty" colspan="7">
            <div class="empty-art" aria-hidden="true">
              <svg viewBox="0 0 40 40" width="36" height="36" fill="none" stroke="currentColor" stroke-width="1.7">
                <circle cx="18" cy="18" r="9.5"></circle>
                <path d="m25 25 7 7M14.5 18h7"></path>
              </svg>
            </div>
            <p class="empty-title">${filtersActive ? '没有找到匹配的会话' : '当前范围内暂无会话用量'}</p>
            <p class="empty-text">${filtersActive ? '试试换个关键词，或清除日期与模型筛选。' : '在 DSH 会话产生 Token 用量后，会话会出现在这里。'}</p>
            ${filtersActive ? '<button type="button" class="btn secondary" data-action="clear-all-table">清除筛选</button>' : ''}
          </td>
        </tr>
      `;
    } else {
      tbody.innerHTML = pageRows.map(tableRowHtml).join('');
    }

    pagination.innerHTML = totalCount > 0
      ? `
        <div class="pagination-count">显示 ${startIndex + 1}–${Math.min(startIndex + PAGE_SIZE, totalCount)} · 共 ${totalCount} 条</div>
        <div class="pagination-controls">
          <button type="button" class="page-btn" data-page-step="-1" aria-label="上一页" ${state.page <= 1 ? 'disabled' : ''}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.8 3.2 5 8l4.8 4.8"></path></svg>
          </button>
          <span class="page-indicator" aria-label="第 ${state.page} 页，共 ${pageCount} 页">${state.page} / ${pageCount}</span>
          <button type="button" class="page-btn" data-page-step="1" aria-label="下一页" ${state.page >= pageCount ? 'disabled' : ''}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6.2 3.2 11 8l-4.8 4.8"></path></svg>
          </button>
        </div>
      `
      : `
        <div class="pagination-count">共 0 条</div>
        <div class="pagination-controls">
          <button type="button" class="page-btn" aria-label="上一页" disabled>‹</button>
          <span class="page-indicator">1 / 1</span>
          <button type="button" class="page-btn" aria-label="下一页" disabled>›</button>
        </div>
      `;

    const live = $('#tableLive');
    if (live) {
      const sortLabels = { date: '时间', total: '总量', input: '输入', output: '输出', cacheHit: '缓存命中' };
      const sortLabel = sortLabels[state.sortKey] || '时间';
      const dirLabel = state.sortDir === 'asc' ? '升序' : '降序';
      live.textContent = totalCount === 0
        ? '当前没有符合条件的会话。'
        : `显示 ${startIndex + 1} 到 ${Math.min(startIndex + PAGE_SIZE, totalCount)}，共 ${totalCount} 个会话，第 ${state.page} 页，共 ${pageCount} 页；按${sortLabel}${dirLabel}排序。`;
    }
  }

  /* ========================================================================
     Session drawer
     ======================================================================== */

  function buildTurnChart(session) {
    const width = 386;
    const height = 112;
    const left = 3;
    const right = 3;
    const top = 8;
    const bottom = 22;
    const plotHeight = height - top - bottom;
    const count = session.turns.length;
    const slot = (width - left - right) / Math.max(count, 1);
    const barWidth = Math.max(4, Math.min(24, slot * 0.58));
    const maxTurn = Math.max(...session.turns.map((turn) => turn.total), 1);
    const scaleMax = niceCeil(maxTurn);

    const bars = session.turns.map((turn, index) => {
      const segments = SERIES.filter((series) => (turn.usage[series.field] || 0) > 0);
      const x = left + slot * index + (slot - barWidth) / 2;
      let consumed = 0;
      const shapes = segments.map((series, segIndex) => {
        const value = turn.usage[series.field] || 0;
        const segHeight = (value / scaleMax) * plotHeight;
        const isTop = segIndex === segments.length - 1;
        const bottomY = top + plotHeight - consumed;
        const fullTop = bottomY - segHeight;
        consumed += segHeight;
        const gap = isTop ? 0 : 0.9;
        const drawTop = fullTop + gap;
        const drawHeight = Math.max(0.7, segHeight - gap);
        if (isTop) {
          return `<path d="${roundedTopPath(x, drawTop, barWidth, drawHeight, Math.min(3, barWidth / 2))}" fill="var(${series.varName})"></path>`;
        }
        return `<rect x="${x.toFixed(2)}" y="${drawTop.toFixed(2)}" width="${barWidth.toFixed(2)}" height="${drawHeight.toFixed(2)}" fill="var(${series.varName})"></rect>`;
      }).join('');
      const label = escapeHtml(String(turn.label ?? (index + 1)));
      return `<g><title>第 ${label} 轮 · ${formatInteger(turn.total)} tokens</title>${shapes}</g>`;
    }).join('');

    const labelIndexes = count <= 1
      ? [0]
      : Array.from(new Set([0, Math.floor((count - 1) / 2), count - 1]));
    const labels = labelIndexes.map((index) => {
      const x = left + slot * (index + 0.5);
      const label = escapeHtml(String(session.turns[index].label ?? (index + 1)));
      return `<text class="axis-label" x="${x.toFixed(2)}" y="${height - 6}" text-anchor="middle">${label}</text>`;
    }).join('');
    const turnScope = session.allTurnCount && session.allTurnCount > count
      ? `最近 ${count} 轮，共 ${session.allTurnCount} 轮`
      : `共 ${count} 轮`;

    return `
      <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="逐轮用量柱状图，${turnScope}，最高一轮 ${formatInteger(maxTurn)} tokens">
        ${bars}
        <line class="axis-base" x1="${left}" x2="${width - right}" y1="${top + plotHeight}" y2="${top + plotHeight}"></line>
        ${labels}
      </svg>
    `;
  }

  function sessionFamilyFor(session) {
    const views = getCurrentSessionViews();
    const viewById = new Map(views.map((view) => [view.id, view]));
    const childrenByParent = new Map();
    for (const candidate of ALL_SESSIONS) {
      if (!candidate.parentSession) continue;
      if (!childrenByParent.has(candidate.parentSession)) childrenByParent.set(candidate.parentSession, []);
      childrenByParent.get(candidate.parentSession).push(candidate);
    }
    const children = [];
    const walk = (sessionId, depth) => {
      for (const child of childrenByParent.get(sessionId) || []) {
        if (children.length >= 20) return;
        const view = viewById.get(child.id);
        if (view) children.push({ view, depth });
        walk(child.id, depth + 1);
      }
    };
    walk(session.id, 0);
    return {
      parent: session.parentSession ? viewById.get(session.parentSession) || null : null,
      parentId: session.parentSession,
      children,
    };
  }

  function renderDrawer(session) {
    const root = $('#sessionDrawer');
    const usage = session.usage;
    const total = session.total;
    const maxTurn = Math.max(...session.turns.map((turn) => turn.total), 0);
    const mixBar = SERIES.map((series) => {
      const value = usage[series.field] || 0;
      const share = total > 0 ? (value / total) * 100 : 0;
      return share > 0 ? `<span style="--swatch: var(${series.varName}); width:${share.toFixed(2)}%"></span>` : '';
    }).join('');
    const mixRows = SERIES.map((series) => {
      const value = usage[series.field] || 0;
      const share = total > 0 ? value / total : 0;
      return `
        <div class="drawer-mix-row">
          <span class="drawer-mix-label"><span class="swatch" style="--swatch: var(${series.varName})" aria-hidden="true"></span>${series.label}</span>
          <strong>${formatInteger(value)}</strong>
          <span class="pct">${formatPercent(share)}</span>
        </div>
      `;
    }).join('');

    const allUnpriced = session.sampleCount > 0 && session.unpricedCount === session.sampleCount;
    const costState = !PRICING_ENABLED ? '未配置' : allUnpriced ? '当前模型未定价' : '部分未配置';
    const costFootnote = !PRICING_ENABLED
      ? '未配置模型单价。在插件配置中填写 prices（每百万 tokens 的人民币单价）后显示费用估算。'
      : allUnpriced
        ? '当前会话涉及的模型均未配置单价；在插件配置中填写 prices 后显示费用估算。'
        : '当前范围包含未配置单价的模型，费用估算不完整。';

    let costMarkup = '';
    if (session.costBreakdown) {
      const breakdown = session.costBreakdown;
      const costRows = [
        ['未缓存输入', usage.uncachedInputTokens, breakdown.uncachedInput],
        ['缓存读取', usage.cacheReadTokens, breakdown.cacheRead],
        ['缓存写入', usage.cacheWriteTokens, breakdown.cacheWrite],
        ['输出', usage.outputTokens, breakdown.output],
      ].map(([label, tokens, cost]) => `
        <div class="drawer-cost-row">
          <span>${label} · ${formatInteger(tokens)}</span>
          <strong>${formatMoney(cost)}</strong>
        </div>
      `).join('');
      costMarkup = `
        <div class="drawer-cost-list">
          ${costRows}
          <div class="drawer-cost-row total"><span>估算合计</span><strong>${formatMoney(session.cost)}</strong></div>
        </div>
        <p class="drawer-footnote">按插件配置的单价估算（人民币，每百万 tokens）；实际账单以模型供应商为准。</p>
      `;
    } else {
      costMarkup = `
        <div class="drawer-cost-list">
          <div class="drawer-cost-row total"><span>费用估算</span><strong>${costState}</strong></div>
        </div>
        <p class="drawer-footnote">${costFootnote}</p>
      `;
    }

    const modelTitle = session.modelDetails?.length
      ? session.modelDetails.map((detail) => `${detail.accountName} · ${detail.model}`).join('、')
      : session.modelName;
    const accountTitle = session.accountIds?.length
      ? session.accountIds.map((id) => accountDisplayName(id)).join('、')
      : session.accountLabel;
    const turnNote = session.allTurnCount > session.turns.length
      ? `最近 ${session.turns.length} 轮，共 ${session.allTurnCount} 轮`
      : '每根柱 = 一轮';
    const turnTableRows = session.turns.map((turn) => `
      <tr>
        <td>${escapeHtml(String(turn.label ?? '—'))}</td>
        <td>${formatInteger(turn.usage.uncachedInputTokens)}</td>
        <td>${formatInteger(turn.usage.cacheReadTokens)}</td>
        <td>${formatInteger(turn.usage.cacheWriteTokens)}</td>
        <td>${formatInteger(turn.usage.outputTokens)}</td>
        <td>${formatInteger(turn.total)}</td>
      </tr>
    `).join('');
    const turnTable = `
      <details class="chart-data drawer-chart-data">
        <summary>查看逐轮数据</summary>
        <div class="data-table-wrap">
          <table class="data-table">
            <caption class="sr-only">逐轮 Token 用量数据，${escapeHtml(turnNote)}</caption>
            <thead><tr><th scope="col">轮次</th><th scope="col">未缓存输入</th><th scope="col">缓存读取</th><th scope="col">缓存写入</th><th scope="col">输出</th><th scope="col">合计</th></tr></thead>
            <tbody>${turnTableRows}</tbody>
          </table>
        </div>
      </details>
    `;
    const family = sessionFamilyFor(session);
    const familyMarkup = family.parent || family.children.length
      ? `<section class="drawer-section drawer-family">
          <h3 class="drawer-section-title">关联会话 <span>RELATED SESSIONS</span></h3>
          ${family.parent ? `<button type="button" class="family-session" data-session-open="${escapeHtml(family.parent.id)}"><span class="family-tag">父会话</span><span class="family-title">${escapeHtml(family.parent.title)}</span><span class="family-value">${formatInteger(family.parent.total)}</span></button>` : ''}
          ${family.children.map(({ view, depth }) => `<button type="button" class="family-session" style="--family-depth:${depth}" data-session-open="${escapeHtml(view.id)}"><span class="family-tag">${escapeHtml(view.sessionTypeLabel)}</span><span class="family-title">${escapeHtml(view.title)}</span><span class="family-value">${formatInteger(view.total)}</span></button>`).join('')}
        </section>`
      : '';

    root.innerHTML = `
      <div class="drawer-topbar">
        <span class="drawer-kicker">SESSION DETAIL · 会话详情</span>
        <button type="button" class="drawer-close" data-action="close-drawer" aria-label="关闭会话详情" title="关闭（Esc）">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"></path></svg>
        </button>
      </div>
      <div class="drawer-body">
        <h2 class="drawer-title" id="drawerTitle">${escapeHtml(session.title)}</h2>
        <div class="drawer-meta">
          <span class="account-chip workspace-chip" title="${escapeHtml(session.cwd || '会话没有记录工作目录')}">${escapeHtml(session.workspaceName)}</span>
          <span class="kind-chip">${escapeHtml(session.sessionTypeLabel)}</span>
          <span class="model-chip" title="${escapeHtml(modelTitle)}">${escapeHtml(session.modelName)}</span>
          <span class="account-chip" title="${escapeHtml(accountTitle)}">${escapeHtml(session.accountLabel)}</span>
          <span title="最近一次有用量记录的时间">${escapeHtml(fmtFullDateTime(session.timestamp))}</span>
        </div>

        <div class="drawer-total-card">
          <div class="drawer-total-label">TOTAL TOKENS · 总用量</div>
          <div class="drawer-total"><span>${formatInteger(total)}</span><span class="unit">tokens</span></div>
          <div class="drawer-total-exact">${formatInteger(total)} tokens · ${session.turnCount} 个有用量轮次</div>
        </div>
        ${familyMarkup}

        <section class="drawer-section">
          <h3 class="drawer-section-title">用量构成 <span>COMPOSITION</span></h3>
          <div class="drawer-mix-bar" aria-hidden="true">${mixBar}</div>
          <div class="drawer-mix-list">${mixRows}</div>
        </section>

        <section class="drawer-section">
          <h3 class="drawer-section-title">逐轮用量 <span>PER TURN</span></h3>
          <div class="drawer-chart">${buildTurnChart(session)}</div>
          <div class="drawer-chart-foot"><span>${turnNote} · 底部为输入、顶部为输出</span><span>峰值 ${formatInteger(maxTurn)}</span></div>
          ${turnTable}
          <dl class="drawer-stats">
            <div class="drawer-stat"><dt>平均每轮</dt><dd>${formatInteger(total / Math.max(session.turnCount, 1))}</dd></div>
            <div class="drawer-stat"><dt>会话时长</dt><dd>${fmtDuration(session.durationSeconds)}</dd></div>
            <div class="drawer-stat"><dt>缓存命中率</dt><dd>${formatPercent(session.cacheHit)}</dd></div>
            <div class="drawer-stat"><dt>会话开始</dt><dd>${fmtTime(session.createdAt)}</dd></div>
          </dl>
        </section>

        <section class="drawer-section">
          <h3 class="drawer-section-title">费用估算 <span>ESTIMATED COST</span></h3>
          ${costMarkup}
        </section>

        <div class="drawer-footer-meta">会话 ID · ${escapeHtml(session.id)}<br>工作目录 · ${escapeHtml(session.cwd || '未记录')}<br>开始时间 · ${escapeHtml(isoDateTime(session.createdAt))}<br>最近用量时间 · ${escapeHtml(isoDateTime(session.timestamp))}</div>
      </div>
    `;
  }

  function openDrawer(session, opener) {
    if (!session) return;
    state.drawerId = session.id;
    state.drawerOpener = opener || root.activeElement || null;
    state.drawerSession = session;
    renderDrawer(session);

    const drawer = $('#sessionDrawer');
    const scrim = $('#drawerScrim');
    drawer.hidden = false;
    scrim.hidden = false;
    $('#pageShell').inert = true;
    app.classList.add('drawer-open');
    fitNumberElements();
    requestAnimationFrame(() => {
      drawer.querySelector('[data-action="close-drawer"]')?.focus({ preventScroll: true });
    });
  }

  function openSessionDrawer(sessionId, opener, useBucketFilter) {
    const raw = ALL_SESSIONS.find((session) => session.id === sessionId);
    if (!raw) return;
    const start = getRangeStart();
    const bucket = useBucketFilter && state.selectedBucket
      ? buildBuckets().find((item) => item.key === state.selectedBucket) ?? null
      : null;
    const samples = raw.samples.filter((sample) =>
      sample.dayIndex >= start &&
      sample.dayIndex <= getRangeEndIdx() &&
      sampleMatchesFilters(sample, state.model, state.account, state.sessionType, state.workspace) &&
      (!bucket || (sample.dayIndex >= bucket.startIdx && sample.dayIndex <= bucket.endIdx)),
    );
    const view = buildSessionView(raw, samples, state.model);
    if (view) openDrawer(view, opener);
  }

  function closeDrawer() {
    if (!state.drawerId) return;
    const sessionId = state.drawerId;
    const opener = state.drawerOpener;
    state.drawerId = null;
    state.drawerOpener = null;
    state.drawerSession = null;
    const drawer = $('#sessionDrawer');
    const scrim = $('#drawerScrim');
    const shell = $('#pageShell');
    drawer.hidden = true;
    scrim.hidden = true;
    shell.inert = false;
    app.classList.remove('drawer-open');
    if (opener && opener.isConnected) {
      opener.focus({ preventScroll: true });
    } else {
      const fallback = $(`[data-session-open="${sessionId}"]`);
      fallback?.focus({ preventScroll: true });
    }
  }

  /* ========================================================================
     Export, theme, toast, focus helpers
     ======================================================================== */

  function exportCsv() {
    const rows = getTableData();
    if (!rows.length) return;
    const headers = [
      '会话ID', '标题', '账号', '模型', '最近用量时间', '会话开始时间', '总Token',
      '未缓存输入', '缓存读取', '缓存写入', '输出',
      '缓存命中率', '有用量轮次', '估算费用(CNY)', '工作区', '会话类型', '父会话',
    ];
    const quote = (value) => `"${String(value).replace(/"/g, '""')}"`;
    const lines = rows.map((session) => [
      session.id,
      session.title,
      session.accountIds.map((id) => accountDisplayName(id)).join('、'),
      session.modelIds.map((key) => MODEL_BY_ID[key]?.name || key).join('、'),
      isoDateTime(session.timestamp),
      isoDateTime(session.createdAt),
      Math.round(session.total),
      session.usage.uncachedInputTokens,
      session.usage.cacheReadTokens,
      session.usage.cacheWriteTokens,
      session.usage.outputTokens,
      `${(session.cacheHit * 100).toFixed(1)}%`,
      session.turnCount,
      session.cost !== null ? session.cost.toFixed(4) : '',
      session.workspaceName,
      session.sessionTypeLabel,
      session.parentSession || '',
    ].map(quote).join(','));
    const csv = `\uFEFF${[headers.map(quote).join(','), ...lines].join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `token-lens-usage-${rangeSlug()}-${dateKey(TODAY)}.csv`;
    app.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast(`已导出 ${rows.length} 个会话`);
  }

  function downloadTextFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    app.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function reportFilterLabels() {
    return {
      account: state.account === 'all' ? '全部账号' : accountDisplayName(state.account),
      model: state.model === 'all' ? '全部模型' : modelName(state.model),
      workspace: state.workspace === 'all' ? '全部工作区' : workspaceDisplayName(state.workspace),
      sessionType: state.sessionType === 'all' ? '全部会话' : sessionTypeLabel(state.sessionType),
    };
  }

  function buildReportData() {
    const days = getCurrentDays();
    const previousDays = getPreviousDays();
    const samples = getCurrentSamples();
    const previousSamples = getPreviousSamples();
    const agg = aggregate(samples);
    const previousAgg = aggregate(previousSamples);
    const usage = agg.usage;
    const previousUsage = previousAgg.usage;
    const total = totalTokensOf(usage);
    const previousTotal = totalTokensOf(previousUsage);
    const views = getCurrentSessionViews();
    const topSessions = [...views].sort((left, right) => right.total - left.total).slice(0, 10).map((session) => ({
      id: session.id,
      title: session.title,
      workspace: session.workspaceName,
      kind: session.sessionTypeLabel,
      account: session.accountLabel,
      model: session.modelName,
      tokens: session.total,
      input: session.input,
      output: session.output,
      cost: session.cost,
      cacheHit: session.cacheHit,
      timestamp: session.timestamp,
    }));
    const slots = new Map();
    for (const sample of samples) {
      const date = new Date(sample.t);
      const key = `${date.getDay()}:${date.getHours()}`;
      const current = slots.get(key) || { weekday: WEEKDAYS[date.getDay()], hour: date.getHours(), tokens: 0 };
      current.tokens += sample.total;
      slots.set(key, current);
    }
    const topSlots = Array.from(slots.values()).sort((left, right) => right.tokens - left.tokens).slice(0, 5);
    const reports = {
      schema: 'token-lens-report@1',
      generatedAt: Date.now(),
      dataGeneratedAt: DATA_META.generatedAt,
      range: {
        mode: state.rangeMode,
        label: rangeTitle(),
        phrase: rangePhrase(),
        start: dateKey(days[0].date),
        end: dateKey(days[days.length - 1].date),
        days: state.range,
        previousStart: previousDays.length ? dateKey(previousDays[0].date) : null,
        previousEnd: previousDays.length ? dateKey(previousDays[previousDays.length - 1].date) : null,
      },
      filters: reportFilterLabels(),
      totals: {
        tokens: total,
        input: inputTokensOf(usage),
        output: usage.outputTokens,
        cacheRead: usage.cacheReadTokens,
        cacheWrite: usage.cacheWriteTokens,
        cacheHit: cacheHitOf(usage),
        cost: PRICING_ENABLED ? agg.cost : null,
        unpricedSamples: agg.unpricedCount,
        sessions: agg.sessionCount,
        turns: agg.turns,
        activeDays: agg.activeDays,
        previousTokens: previousTotal,
        change: makeChange(total, previousTotal),
        previousCost: PRICING_ENABLED ? previousAgg.cost : null,
      },
      accounts: getAccountStats().filter((entry) => state.account === 'all' || entry.id === state.account),
      models: getModelStats().filter((entry) => state.model === 'all' || entry.id === state.model),
      workspaces: getWorkspaceStats().filter((entry) => state.workspace === 'all' || entry.id === state.workspace),
      sessionTypes: getSessionTypeStats().filter((entry) => state.sessionType === 'all' || entry.id === state.sessionType),
      budget: getBudgetState(),
      topSlots,
      topSessions,
    };
    return reports;
  }

  function reportMarkdown(report) {
    const esc = (value) => String(value ?? '—').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    const money = (value) => (value === null || value === undefined ? '—' : formatMoney(value));
    const filters = report.filters;
    const lines = [
      '# Token Lens 使用报告',
      '',
      `- 生成时间：${isoDateTime(report.generatedAt)}`,
      `- 时间范围：${report.range.label}（${report.range.start} 至 ${report.range.end}，共 ${report.range.days} 天）`,
      `- 对比周期：${report.range.previousStart || '—'} 至 ${report.range.previousEnd || '—'}`,
      `- 筛选：${filters.account} / ${filters.model} / ${filters.workspace} / ${filters.sessionType}`,
      '',
      '## 总览',
      '',
      '| 指标 | 值 |',
      '| --- | ---: |',
      `| 总 Token | ${formatInteger(report.totals.tokens)} |`,
      `| 输入 Token | ${formatInteger(report.totals.input)} |`,
      `| 输出 Token | ${formatInteger(report.totals.output)} |`,
      `| 缓存命中率 | ${formatPercent(report.totals.cacheHit)} |`,
      `| 估算费用 | ${money(report.totals.cost)} |`,
      `| 有用量会话 | ${report.totals.sessions} |`,
      `| 较上期变化 | ${report.totals.change.text} |`,
      '',
    ];
    const section = (title, headers, rows) => {
      lines.push(`## ${title}`, '', `| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`);
      for (const row of rows) lines.push(`| ${row.map(esc).join(' | ')} |`);
      lines.push('');
    };
    if (report.accounts.length) {
      section('账号', ['账号', 'Token', '占比', '费用', '会话'], report.accounts.map((entry) => [entry.name, formatInteger(entry.total), formatPercent(entry.share), money(entry.cost), entry.sessions]));
    }
    if (report.models.length) {
      section('模型', ['账号', '模型', 'Token', '占比', '费用', '会话'], report.models.map((entry) => [entry.accountName, entry.name, formatInteger(entry.total), formatPercent(entry.share), money(entry.cost), entry.sessions]));
    }
    if (report.workspaces.length) {
      section('工作区', ['工作区', 'Token', '占比', '费用', '会话'], report.workspaces.map((entry) => [entry.name, formatInteger(entry.total), formatPercent(entry.share), money(entry.cost), entry.sessions]));
    }
    if (report.sessionTypes.length) {
      section('会话来源', ['来源', 'Token', '占比', '费用', '会话'], report.sessionTypes.map((entry) => [entry.label, formatInteger(entry.total), formatPercent(entry.share), money(entry.cost), entry.sessions]));
    }
    if (report.budget && !report.budget.unavailable && report.budget.rows?.length) {
      lines.push(`## 本月预算（${report.budget.monthLabel}）`, '');
      for (const row of report.budget.rows) {
        lines.push(`- ${row.label}：${row.costComplete ? formatMoney(row.spent) : `≥ ${formatMoney(row.spent)}`} / ${formatMoney(row.budget)}（${formatPercent(row.percent)}）${row.forecast !== null ? `，月末预测 ${formatMoney(row.forecast)}` : ''}`);
      }
      lines.push('');
    }
    if (report.topSlots.length) {
      lines.push('## 使用时段 Top', '');
      for (const slot of report.topSlots) lines.push(`- ${slot.weekday} ${pad2(slot.hour)}:00：${formatInteger(slot.tokens)} tokens`);
      lines.push('');
    }
    if (report.topSessions.length) {
      section('Top 会话', ['会话', '工作区', '来源', '账号', '模型', 'Token', '费用'], report.topSessions.map((session) => [session.title, session.workspace, session.kind, session.account, session.model, formatInteger(session.tokens), money(session.cost)]));
    }
    lines.push('> 费用为按配置单价和汇率估算的人民币金额，实际账单以模型供应商为准。峰谷价未计法定节假日。');
    lines.push('');
    return lines.join('\n');
  }

  function exportReport(format) {
    const report = buildReportData();
    if (!report.totals.tokens && !report.totals.sessions) {
      showToast('当前筛选下没有可导出的用量');
      return;
    }
    const filename = `token-lens-report-${rangeSlug()}-${dateKey(TODAY)}.${format === 'json' ? 'json' : 'md'}`;
    if (format === 'json') {
      downloadTextFile(filename, `${JSON.stringify(report, null, 2)}\n`, 'application/json;charset=utf-8');
    } else {
      downloadTextFile(filename, `${reportMarkdown(report)}\n`, 'text/markdown;charset=utf-8');
    }
    showToast(`已导出 ${format === 'json' ? 'JSON' : 'Markdown'} 报告`);
  }

  function currentSettingsObject() {
    return {
      prices: JSON.parse(JSON.stringify(PRICES)),
      usdToCny: USD_TO_CNY,
      autoRefreshSeconds,
      budgets: {
        monthly: BUDGETS.monthly || 0,
        accounts: { ...(BUDGETS.accounts || {}) },
      },
      aliases: {
        accounts: { ...(DATA_META.aliases?.accounts || {}) },
        workspaces: { ...(DATA_META.aliases?.workspaces || {}) },
      },
    };
  }

  function setSettingsError(message) {
    const error = $('#settingsError');
    if (!error) return;
    error.textContent = message || '';
    error.hidden = !message;
  }

  function openSettingsDialog() {
    const dialog = $('#settingsDialog');
    if (!dialog) return;
    const textarea = $('#settingsTextarea');
    if (textarea) textarea.value = JSON.stringify(currentSettingsObject(), null, 2);
    setSettingsError('');
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute('open', '');
    }
    requestAnimationFrame(() => textarea?.focus({ preventScroll: true }));
  }

  function closeSettingsDialog() {
    const dialog = $('#settingsDialog');
    if (!dialog) return;
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
    else dialog.removeAttribute('open');
    setSettingsError('');
  }

  function fillOfficialPrices() {
    const textarea = $('#settingsTextarea');
    if (!textarea) return;
    let data;
    try {
      data = JSON.parse(textarea.value || '{}');
    } catch {
      data = currentSettingsObject();
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) data = currentSettingsObject();
    data.prices = JSON.parse(JSON.stringify(OFFICIAL_PRICE_PRESET.prices));
    data.usdToCny = OFFICIAL_PRICE_PRESET.usdToCny;
    textarea.value = JSON.stringify(data, null, 2);
    setSettingsError('');
    textarea.focus({ preventScroll: true });
  }

  async function saveSettingsFromDialog() {
    const textarea = $('#settingsTextarea');
    if (!textarea) return;
    if (!saveSettingsRpc) {
      setSettingsError('当前 DSH 不支持在页面内保存设置；请编辑插件配置。');
      return;
    }
    let data;
    try {
      data = JSON.parse(textarea.value);
    } catch (error) {
      setSettingsError(`设置不是有效的 JSON：${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      setSettingsError('设置必须是一个 JSON 对象。');
      return;
    }
    setSettingsError('');
    const button = $('[data-action="save-settings"]');
    if (button) {
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
    }
    let result;
    try {
      result = await saveSettingsRpc(data);
    } catch (error) {
      result = { ok: false, error: { message: error instanceof Error ? error.message : String(error) } };
    }
    if (button) {
      button.disabled = false;
      button.removeAttribute('aria-busy');
    }
    if (!result || result.ok !== true) {
      setSettingsError(`保存失败：${result?.error?.message || '未知错误'}`);
      return;
    }
    if (data.autoRefreshSeconds !== undefined) setAutoRefreshSeconds(data.autoRefreshSeconds);
    closeSettingsDialog();
    showToast('设置已保存，Token Lens 正在重新加载…');
    window.setTimeout(() => {
      if (!disposed) refreshData(true);
    }, 800);
  }

  function loadAutoRefreshPreference() {
    try {
      const raw = Number(window.localStorage.getItem(AUTO_REFRESH_STORAGE_KEY));
      if ([0, 15, 30, 60].includes(raw)) autoRefreshSeconds = raw;
    } catch {
      // Local storage can be unavailable in private or locked-down contexts.
    }
  }

  function syncAutoRefreshControl() {
    const select = $('#autoRefreshSelect');
    if (select) select.value = String(autoRefreshSeconds);
  }

  function scheduleAutoRefresh() {
    if (autoRefreshTimer) window.clearInterval(autoRefreshTimer);
    autoRefreshTimer = 0;
    if (!(autoRefreshSeconds > 0)) return;
    autoRefreshTimer = window.setInterval(() => {
      if (disposed || !uiReady || state.drawerId || requestController) return;
      const overlay = $('#rangeOverlay');
      if (overlay && !overlay.hidden) return;
      const dialog = $('#settingsDialog');
      if (dialog?.open) return;
      refreshData(true);
    }, autoRefreshSeconds * 1000);
  }

  function setAutoRefreshSeconds(value) {
    const seconds = [0, 15, 30, 60].includes(Number(value)) ? Number(value) : 0;
    autoRefreshSeconds = seconds;
    try {
      window.localStorage.setItem(AUTO_REFRESH_STORAGE_KEY, String(seconds));
    } catch {
      // Preference simply falls back to this mounted instance.
    }
    scheduleAutoRefresh();
  }

  function showToast(message) {
    const toast = $('#toast');
    if (!toast) return;
    window.clearTimeout(toastTimer);
    toast.textContent = message;
    toast.classList.add('is-visible');
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 3200);
  }

  function applyPendingFocus() {
    if (!state.focusAfter) return;
    const selector = state.focusAfter;
    state.focusAfter = null;
    const target = $(selector);
    if (target) target.focus({ preventScroll: true });
  }

  function finalizeRender(options = {}) {
    if (options.chartFocus && state.focusChartAfterRender) {
      state.focusChartAfterRender = false;
      const chart = $('#trendChart');
      if (chart) chart.focus({ preventScroll: true });
    }
    applyPendingFocus();
    fitNumberElements();
  }

  function fitNumberToBox(container, targetSelector, minSize) {
    const target = targetSelector ? container.querySelector(targetSelector) : container;
    if (!target) return;
    target.style.fontSize = '';
    if (!container.clientWidth) return;
    let size = Number.parseFloat(getComputedStyle(target).fontSize) || 16;
    let attempts = 0;
    while (container.scrollWidth > container.clientWidth + 0.5 && size > minSize && attempts < 80) {
      size = Math.max(minSize, size - 0.5);
      target.style.fontSize = `${size}px`;
      attempts += 1;
    }
  }

  function fitNumberElements() {
    if (!uiReady) return;
    const groups = [
      ['.hero-total', '.hero-number', 18],
      ['.kpi-value-wrap', '.kpi-value', 10.5],
      ['.hero-fact-value', null, 10.5],
      ['.signal-value', null, 12],
      ['.model-value-wrap', '.model-value', 10.5],
      ['.workspace-main', '.workspace-value', 10.5],
      ['.drawer-total', 'span:first-child', 14],
    ];
    for (const [containerSelector, targetSelector, minSize] of groups) {
      for (const container of $$(containerSelector)) {
        fitNumberToBox(container, targetSelector, minSize);
      }
    }
  }

  /* ========================================================================
     State mutations & rendering
     ======================================================================== */

  function renderAll() {
    renderToolbar();
    renderHero();
    renderKpis();
    renderBudgetPanel();
    renderTrendPanel();
    renderMixPanel();
    renderModelPanel();
    renderSignalPanel();
    renderWorkspacePanel();
    renderHeatmapPanel();
    renderTable();
    fitNumberElements();
  }

  function resetScope(options = {}) {
    const { keepBucket = false } = options;
    if (!keepBucket) state.selectedBucket = null;
    state.hoverIndex = null;
    state.page = 1;
    state.sliceHover = null;
    state.focusAfter = null;
    state.focusChartAfterRender = false;
  }

  function showRangeOverlay(days, label = '') {
    const overlay = $('#rangeOverlay');
    if (!overlay) return;
    const text = $('#rangeOverlayText');
    if (text) {
      text.textContent = label
        ? `正在读取${label}的用量…首次读取更长范围可能需要一些时间，当前视图会在加载完成后更新。`
        : `正在读取最近 ${days} 天用量…首次读取更长范围可能需要一些时间，当前视图会在加载完成后更新。`;
    }
    const shell = $('#pageShell');
    if (shell) shell.inert = true;
    overlay.hidden = false;
    requestAnimationFrame(() => {
      overlay.querySelector('.range-overlay-card')?.focus({ preventScroll: true });
    });
  }

  function hideRangeOverlay() {
    const overlay = $('#rangeOverlay');
    if (overlay) overlay.hidden = true;
    const shell = $('#pageShell');
    if (shell) shell.inert = false;
  }

  function setRangePickerError(message) {
    const error = $('#rangePickerError');
    if (!error) return;
    error.textContent = message || '';
    error.hidden = !message;
  }

  function syncRangeInputs() {
    const { start, end } = currentRangeDates();
    const monthInput = $('#monthInput');
    const startInput = $('#rangeStartInput');
    const endInput = $('#rangeEndInput');
    const earliest = DAYS[0]?.date || TODAY;
    if (monthInput) {
      monthInput.min = dateKey(earliest).slice(0, 7);
      monthInput.max = dateKey(TODAY).slice(0, 7);
      monthInput.value = state.rangeMonth || dateKey(TODAY).slice(0, 7);
    }
    if (startInput) {
      startInput.min = dateKey(earliest);
      startInput.max = dateKey(TODAY);
      startInput.value = dateKey(start);
    }
    if (endInput) {
      endInput.min = dateKey(earliest);
      endInput.max = dateKey(TODAY);
      endInput.value = dateKey(end);
    }
    setRangePickerError('');
  }

  function parseInputDate(key) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(key || ''));
    if (!match) return null;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
    if (Number.isNaN(date.getTime()) || dateKey(date) !== key) return null;
    return startOfDay(date);
  }

  function resolveDateWindow(startKey, endKey) {
    const startDate = parseInputDate(startKey);
    const endDate = parseInputDate(endKey);
    if (!startDate || !endDate) return { error: '请输入有效的起止日期。' };
    if (startDate > endDate) return { error: '开始日期不能晚于结束日期。' };
    const startIdx = DAYS.findIndex((day) => day.key === startKey);
    const endIdx = DAYS.findIndex((day) => day.key === endKey);
    if (startIdx < 0 || endIdx < 0) {
      return { error: `请选择数据窗口内的日期（${dateKey(DAYS[0].date)} 至 ${dateKey(TODAY)}）。` };
    }
    const length = endIdx - startIdx + 1;
    if (length > 90) return { error: '自定义日期范围最长 90 天。' };
    if (startIdx - length < 0) {
      return { error: '起始日期太早，缺少前一个等长周期的数据；请选择更近的日期。' };
    }
    return {
      startIdx,
      endIdx,
      length,
      required: requiredWindowDaysForWindow(startIdx, endIdx),
      start: startDate,
      end: endDate,
    };
  }

  function resolveMonthWindow(monthKey) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(monthKey || ''));
    if (!match) return { error: '请选择有效的自然月。' };
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (month < 1 || month > 12) return { error: '请选择有效的自然月。' };
    const first = new Date(year, month - 1, 1);
    if (first > TODAY) return { error: '不能查看未来月份。' };
    const last = new Date(year, month, 0);
    const end = last > TODAY ? TODAY : last;
    const resolved = resolveDateWindow(dateKey(first), dateKey(end));
    if (resolved.error) return resolved;
    return { ...resolved, monthKey };
  }

  function applyRangeState(mode, range, endIdx = null, monthKey = null) {
    state.rangeMode = mode;
    state.range = range;
    state.rangeEndIdx = endIdx;
    state.rangeMonth = monthKey;
    setRangePickerError('');
    const picker = $('#rangePicker');
    if (picker) picker.open = false;
  }

  async function setRange(range) {
    if (state.rangeMode === 'preset' && state.range === range && state.rangeEndIdx === null) return;
    const hadBucket = state.selectedBucket !== null;
    const required = requiredWindowDaysForWindow(DAYS.length - range, DAYS.length - 1);

    if ((DATA_META.windowDays || 0) >= required) {
      applyRangeState('preset', range);
      resetScope();
      renderAll();
      if (hadBucket) showToast('时间范围已切换，已清除会话表的日期筛选');
      return;
    }

    showRangeOverlay(range);
    const result = await fetchSnapshot(false, required, false);
    hideRangeOverlay();
    const trigger = $(`#rangeGroup [data-range="${range}"]`);
    if (result?.aborted) {
      trigger?.focus({ preventScroll: true });
      return;
    }
    if (!result || result.ok !== true) {
      trigger?.focus({ preventScroll: true });
      showToast(`无法加载最近 ${range} 天用量：${result?.error?.message || '未知错误'}`);
      return;
    }
    try {
      buildDataModel(result.value);
      applyRangeState('preset', range);
      resetScope();
      mountDashboard(`#rangeGroup [data-range="${range}"]`);
    } catch (error) {
      trigger?.focus({ preventScroll: true });
      showToast(`无法加载最近 ${range} 天用量：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async function applyResolvedRange(resolved, mode, monthKey = null) {
    const hadBucket = state.selectedBucket !== null;
    const apply = () => {
      applyRangeState(mode, resolved.length, resolved.endIdx, monthKey);
      resetScope();
    };
    if ((DATA_META.windowDays || 0) >= resolved.required) {
      apply();
      renderAll();
      if (hadBucket) showToast('时间范围已切换，已清除会话表的日期筛选');
      return true;
    }
    showRangeOverlay(resolved.length, '所选日期范围');
    const result = await fetchSnapshot(false, resolved.required, false);
    hideRangeOverlay();
    if (result?.aborted) return false;
    if (!result || result.ok !== true) {
      const message = `无法加载所选日期范围用量：${result?.error?.message || '未知错误'}`;
      const picker = $('#rangePicker');
      if (picker) picker.open = true;
      setRangePickerError(message);
      showToast(message);
      return false;
    }
    try {
      buildDataModel(result.value);
      apply();
      mountDashboard('.range-picker-btn');
      return true;
    } catch (error) {
      const message = `无法加载所选日期范围用量：${error instanceof Error ? error.message : String(error)}`;
      setRangePickerError(message);
      showToast(message);
      return false;
    }
  }

  async function applyMonthSelection() {
    const resolved = resolveMonthWindow($('#monthInput')?.value || '');
    if (resolved.error) {
      setRangePickerError(resolved.error);
      return;
    }
    setRangePickerError('');
    await applyResolvedRange(resolved, 'month', resolved.monthKey);
  }

  async function applyCustomSelection() {
    const resolved = resolveDateWindow($('#rangeStartInput')?.value || '', $('#rangeEndInput')?.value || '');
    if (resolved.error) {
      setRangePickerError(resolved.error);
      return;
    }
    setRangePickerError('');
    await applyResolvedRange(resolved, 'custom', null);
  }

  function setModelFilter(modelId) {
    state.model = modelId;
    resetScope({ keepBucket: true });
    renderAll();
  }

  function setAccountFilter(accountId) {
    if (accountId !== 'all' && !ACCOUNTS.some((account) => account.id === accountId)) accountId = 'all';
    state.account = accountId;
    if (state.model !== 'all' && accountId !== 'all' && MODEL_BY_ID[state.model]?.provider !== accountId) {
      state.model = 'all';
    }
    resetScope({ keepBucket: true });
    renderAll();
  }

  function setWorkspaceFilter(workspaceId) {
    if (workspaceId !== 'all' && !WORKSPACES.some((workspace) => workspace.id === workspaceId)) workspaceId = 'all';
    state.workspace = workspaceId;
    resetScope({ keepBucket: true });
    renderAll();
  }

  function setSessionTypeFilter(sessionType) {
    if (!SESSION_TYPES.some((entry) => entry.id === sessionType)) sessionType = 'all';
    state.sessionType = sessionType;
    resetScope({ keepBucket: true });
    renderAll();
  }

  function changePage(step) {
    const pages = Math.max(1, Math.ceil(getTableData().length / PAGE_SIZE));
    state.page = Math.min(pages, Math.max(1, state.page + step));
    renderTable();
  }

  /* ========================================================================
     Event wiring
     ======================================================================== */

  function onDocumentClick(event) {
    const element = event.target instanceof Element ? event.target : null;
    if (!element) return;

    if (element.closest('#refreshBtn')) {
      refreshData();
      return;
    }

    if (element.closest('#settingsBtn') || element.closest('[data-action="open-settings"]')) {
      openSettingsDialog();
      return;
    }

    if (element.closest('[data-action="close-settings"]')) {
      closeSettingsDialog();
      return;
    }

    if (element.closest('[data-action="fill-official-prices"]')) {
      fillOfficialPrices();
      return;
    }

    if (element.closest('[data-action="save-settings"]')) {
      saveSettingsFromDialog();
      return;
    }

    if (element.id === 'settingsDialog') {
      closeSettingsDialog();
      return;
    }

    if (element.closest('[data-action="cancel-range-load"]')) {
      if (requestController) requestController.abort();
      return;
    }

    const retryButton = element.closest('[data-action="retry-load"]');
    if (retryButton) {
      loadInitial();
      return;
    }

    const rangeSummary = element.closest('#rangePicker > summary');
    if (rangeSummary) {
      const picker = rangeSummary.closest('#rangePicker');
      if (picker && !picker.open) syncRangeInputs();
      return;
    }

    const applyMonthButton = element.closest('[data-action="apply-month"]');
    if (applyMonthButton) {
      applyMonthSelection();
      return;
    }

    const applyCustomButton = element.closest('[data-action="apply-custom-range"]');
    if (applyCustomButton) {
      applyCustomSelection();
      return;
    }

    const rangeButton = element.closest('#rangeGroup [data-range]');
    if (rangeButton) {
      setRange(Number(rangeButton.dataset.range));
      return;
    }

    const trendButton = element.closest('[data-trend-mode]');
    if (trendButton) {
      const mode = trendButton.dataset.trendMode;
      if (mode !== state.trendMode) {
        state.trendMode = mode;
        state.hoverIndex = null;
        if (event.detail === 0) state.focusAfter = `[data-trend-mode="${mode}"]`;
        renderTrendPanel();
        finalizeRender();
      }
      return;
    }

    const trendMetricButton = element.closest('[data-trend-metric]');
    if (trendMetricButton) {
      const metric = trendMetricButton.dataset.trendMetric;
      if (metric !== state.trendMetric && (metric === 'tokens' || (metric === 'cost' && PRICING_ENABLED))) {
        state.trendMetric = metric;
        state.hoverIndex = null;
        if (event.detail === 0) state.focusAfter = `[data-trend-metric="${metric}"]`;
        renderTrendPanel();
        finalizeRender();
      }
      return;
    }

    const compareToggle = element.closest('[data-action="toggle-compare"]');
    if (compareToggle) {
      state.comparePrevious = !state.comparePrevious;
      state.hoverIndex = null;
      if (event.detail === 0) state.focusAfter = '[data-action="toggle-compare"]';
      renderTrendPanel();
      finalizeRender();
      return;
    }

    const legendButton = element.closest('[data-series-toggle]');
    if (legendButton) {
      const key = legendButton.dataset.seriesToggle;
      if (toggleSeries(key)) {
        if (event.detail === 0) state.focusAfter = `[data-series-toggle="${key}"]`;
        renderTrendPanel();
        finalizeRender();
      }
      return;
    }

    const sliceButton = element.closest('.mix-row[data-slice], .donut-seg[data-slice]');
    if (sliceButton) {
      toggleSlice(sliceButton.dataset.slice);
      return;
    }

    const modelMetricButton = element.closest('[data-model-metric]');
    if (modelMetricButton) {
      const metric = modelMetricButton.dataset.modelMetric;
      if (metric !== state.modelMetric) {
        state.modelMetric = metric;
        if (event.detail === 0) state.focusAfter = `[data-model-metric="${metric}"]`;
        renderModelPanel();
        finalizeRender();
      }
      return;
    }

    const accountButton = element.closest('[data-account-filter]');
    if (accountButton) {
      const accountId = accountButton.dataset.accountFilter;
      const nextAccount = state.account === accountId && accountId !== 'all' ? 'all' : accountId;
      if (nextAccount !== state.account) setAccountFilter(nextAccount);
      if (event.detail === 0) {
        const target = nextAccount === 'all' ? $('#accountSelect') : $(`[data-account-filter="${accountId}"]`);
        target?.focus({ preventScroll: true });
      }
      return;
    }

    const modelButton = element.closest('[data-model-filter]');
    if (modelButton) {
      const modelId = modelButton.dataset.modelFilter;
      const nextModel = state.model === modelId ? 'all' : modelId;
      setModelFilter(nextModel);
      if (event.detail === 0) {
        const target = $(`[data-model-filter="${modelId}"]`);
        target?.focus({ preventScroll: true });
      }
      return;
    }

    const sessionTypeButton = element.closest('[data-session-type-filter]');
    if (sessionTypeButton) {
      const typeId = sessionTypeButton.dataset.sessionTypeFilter;
      const nextType = state.sessionType === typeId && typeId !== 'all' ? 'all' : typeId;
      if (nextType !== state.sessionType) setSessionTypeFilter(nextType);
      if (event.detail === 0) {
        const target = nextType === 'all' ? $('#sessionTypeSelect') : $(`[data-session-type-filter="${typeId}"]`);
        target?.focus({ preventScroll: true });
      }
      return;
    }

    const workspaceButton = element.closest('[data-workspace-filter]');
    if (workspaceButton) {
      const workspaceId = workspaceButton.dataset.workspaceFilter;
      const nextWorkspace = state.workspace === workspaceId ? 'all' : workspaceId;
      if (nextWorkspace !== state.workspace) setWorkspaceFilter(nextWorkspace);
      if (event.detail === 0) {
        const target = nextWorkspace === 'all' ? $('#workspaceSelect') : $(`[data-workspace-filter="${CSS.escape(workspaceId)}"]`);
        target?.focus({ preventScroll: true });
      }
      return;
    }

    const workspaceExpand = element.closest('[data-workspace-expand]');
    if (workspaceExpand) {
      const workspaceId = workspaceExpand.dataset.workspaceExpand;
      state.expandedWorkspace = state.expandedWorkspace === workspaceId ? null : workspaceId;
      renderWorkspacePanel();
      if (event.detail === 0) {
        const target = $$('[data-workspace-expand]').find((button) => button.dataset.workspaceExpand === workspaceId);
        target?.focus({ preventScroll: true });
      }
      return;
    }

    const clearModel = element.closest('[data-action="clear-model"]');
    if (clearModel) {
      setModelFilter('all');
      if (event.detail === 0) $('#modelSelect')?.focus({ preventScroll: true });
      return;
    }

    const clearWorkspace = element.closest('[data-action="clear-workspace"]');
    if (clearWorkspace) {
      setWorkspaceFilter('all');
      if (event.detail === 0) $('#workspaceSelect')?.focus({ preventScroll: true });
      return;
    }

    const sortDirToggle = element.closest('#sortDirBtn');
    if (sortDirToggle) {
      state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
      state.page = 1;
      renderTable();
      return;
    }

    const sortButton = element.closest('[data-sort]');
    if (sortButton) {
      const key = sortButton.dataset.sort;
      if (state.sortKey === key) state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
      else {
        state.sortKey = key;
        state.sortDir = 'desc';
      }
      state.page = 1;
      renderTable();
      return;
    }

    const pageButton = element.closest('[data-page-step]');
    if (pageButton) {
      const step = Number(pageButton.dataset.pageStep);
      changePage(step);
      if (event.detail === 0) {
        const preferred = $(`[data-page-step="${step}"]:not(:disabled)`);
        const fallback = $('[data-page-step]:not(:disabled)');
        (preferred || fallback)?.focus({ preventScroll: true });
      }
      return;
    }

    const clearBucket = element.closest('[data-action="clear-bucket"]');
    if (clearBucket) {
      state.selectedBucket = null;
      state.hoverIndex = null;
      renderTrendPanel();
      renderTable();
      if (event.detail === 0) $('#sessionSearch')?.focus({ preventScroll: true });
      return;
    }

    const clearAll = element.closest('[data-action="clear-all-table"]');
    if (clearAll) {
      state.search = '';
      state.selectedBucket = null;
      state.hoverIndex = null;
      state.account = 'all';
      state.model = 'all';
      state.workspace = 'all';
      state.sessionType = 'all';
      state.page = 1;
      const searchInput = $('#sessionSearch');
      if (searchInput) searchInput.value = '';
      renderAll();
      searchInput?.focus({ preventScroll: true });
      return;
    }

    const topSession = element.closest('.top-session[data-session-open]');
    if (topSession) {
      openSessionDrawer(topSession.dataset.sessionOpen, topSession, false);
      return;
    }

    const exportButton = element.closest('#exportBtn');
    if (exportButton) {
      exportCsv();
      return;
    }

    if (element.closest('#reportMdBtn')) {
      exportReport('md');
      return;
    }

    if (element.closest('#reportJsonBtn')) {
      exportReport('json');
      return;
    }

    const closeButton = element.closest('[data-action="close-drawer"]');
    if (closeButton) {
      closeDrawer();
      return;
    }

    if (element.id === 'drawerScrim') {
      closeDrawer();
      return;
    }

    const openButton = element.closest('[data-session-open]');
    if (openButton) {
      openSessionDrawer(openButton.dataset.sessionOpen, openButton, Boolean(openButton.closest('#sessionBody')));
      return;
    }

    const row = element.closest('tr[data-session-row]');
    if (row) {
      openSessionDrawer(row.dataset.sessionRow, row.querySelector('.session-title-btn'), true);
    }
  }

  function onDocumentKeydown(event) {
    if (event.key === 'Escape' && !state.drawerId) {
      const picker = $('#rangePicker');
      if (picker?.open) {
        event.preventDefault();
        picker.open = false;
        picker.querySelector('summary')?.focus({ preventScroll: true });
        return;
      }
    }
    if (event.key === 'Escape' && state.drawerId) {
      event.preventDefault();
      closeDrawer();
      return;
    }

    if (event.key === 'Tab' && state.drawerId) {
      const drawer = $('#sessionDrawer');
      const focusable = Array.from(drawer.querySelectorAll('button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])'))
        .filter((element) => element.offsetParent !== null);
      if (!focusable.length) {
        event.preventDefault();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && root.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && root.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  }

  function onAppChange(event) {
    const target = event.target;
    if (target instanceof Element && target.id === 'accountSelect') {
      setAccountFilter(target.value);
    }
    if (target instanceof Element && target.id === 'modelSelect') {
      setModelFilter(target.value);
    }
    if (target instanceof Element && target.id === 'workspaceSelect') {
      setWorkspaceFilter(target.value);
    }
    if (target instanceof Element && target.id === 'sessionTypeSelect') {
      setSessionTypeFilter(target.value);
    }
    if (target instanceof Element && target.id === 'autoRefreshSelect') {
      setAutoRefreshSeconds(target.value);
    }
    if (target instanceof Element && target.id === 'sortSelect') {
      state.sortKey = target.value;
      state.sortDir = 'desc';
      state.page = 1;
      renderTable();
    }
  }

  function onAppInput(event) {
    const target = event.target;
    if (target instanceof Element && target.id === 'sessionSearch') {
      state.search = target.value;
      state.page = 1;
      renderTable();
    }
    if (target instanceof Element && ['monthInput', 'rangeStartInput', 'rangeEndInput'].includes(target.id)) {
      setRangePickerError('');
    }
  }

  function syncHostTheme() {
    const dark = document.body.hasAttribute('data-ds-dark-theme') ||
      document.documentElement.getAttribute('data-theme') === 'dark';
    app.dataset.tlTheme = dark ? 'dark' : 'light';
    app.dataset.platform = document.documentElement.getAttribute('data-platform') || '';
  }

  function updateDataMeta() {
    const meta = $('#dataMeta');
    if (!meta) return;
    const at = new Date(DATA_META.generatedAt || Date.now());
    meta.textContent = `更新于 ${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
    let title = '来自本机 DSH 会话日志的聚合结果';
    if (DATA_META.stats?.durationMs !== undefined) {
      title += ` · 聚合用时 ${(DATA_META.stats.durationMs / 1000).toFixed(1)} 秒`;
    }
    if (DATA_META.windowDays > 0) title += ` · 已加载 ${DATA_META.windowDays} 天数据窗口`;
    if (DATA_META.warnings > 0) title += ` · ${DATA_META.warnings} 个会话读取失败`;
    meta.title = title;

    const warning = $('#dataWarning');
    if (warning) {
      if (DATA_META.warnings > 0) {
        warning.hidden = false;
        warning.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5 21.2 19.5H2.8L12 3.5Z"></path><path d="M12 9v4.6M12 16.7v.1"></path></svg><span><strong>有 ${DATA_META.warnings} 个会话未能读取</strong>，当前统计可能不完整。</span>`;
      } else {
        warning.hidden = true;
        warning.textContent = '';
      }
    }
  }

  function setRefreshState(loading) {
    const button = $('#refreshBtn');
    if (!button) return;
    button.disabled = loading;
    button.classList.toggle('is-loading', loading);
    button.setAttribute('aria-busy', loading ? 'true' : 'false');
  }

  function stopResizeObserver() {
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }
  }

  function mountDashboard(focusSelector = null) {
    app.innerHTML = template;
    compactViewport = isCompactViewport();
    stopResizeObserver();
    const trendPanel = $('#trendPanel');
    if ('ResizeObserver' in window && trendPanel) {
      resizeObserver = new ResizeObserver(() => scheduleChartRedraw());
      resizeObserver.observe(trendPanel);
    }
    uiReady = true;
    renderAll();
    updateDataMeta();
    syncAutoRefreshControl();
    scheduleAutoRefresh();
    if (focusSelector) {
      $(focusSelector)?.focus({ preventScroll: true });
    }
  }

  function showLoadingState(days = state.range) {
    stopResizeObserver();
    uiReady = false;
    app.innerHTML = `
      <div class="tl-state" role="status" aria-live="polite">
        <span class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 40 40" width="40" height="40" focusable="false">
            <rect width="40" height="40" rx="12" fill="currentColor"></rect>
            <circle cx="19.5" cy="20.5" r="9" fill="none" stroke="var(--accent)" stroke-width="2.2"></circle>
            <path d="M19.5 11.5a9 9 0 0 1 8.7 6.7" fill="none" stroke="var(--ink)" stroke-width="2.2" stroke-linecap="round"></path>
            <circle cx="28" cy="11.2" r="2.8" fill="var(--accent)"></circle>
          </svg>
        </span>
        <h1 class="tl-state-title">Token Lens</h1>
        <div class="tl-spinner" aria-hidden="true"></div>
        <p class="tl-state-text">正在读取最近 ${days} 天的本机 DSH 会话用量…</p>
        <p class="tl-state-sub">按所需时间范围读取会话日志；首次读取较长的范围会多花一些时间，同一范围随后会使用短缓存。</p>
      </div>
    `;
  }

  function showErrorState(message) {
    stopResizeObserver();
    uiReady = false;
    app.innerHTML = `
      <div class="tl-state" role="alert">
        <span class="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 40 40" width="40" height="40" focusable="false">
            <rect width="40" height="40" rx="12" fill="currentColor"></rect>
            <circle cx="19.5" cy="20.5" r="9" fill="none" stroke="var(--accent)" stroke-width="2.2"></circle>
            <path d="M19.5 11.5a9 9 0 0 1 8.7 6.7" fill="none" stroke="var(--ink)" stroke-width="2.2" stroke-linecap="round"></path>
            <circle cx="28" cy="11.2" r="2.8" fill="var(--accent)"></circle>
          </svg>
        </span>
        <h1 class="tl-state-title">Token Lens 无法加载用量</h1>
        <p class="tl-state-error">${escapeHtml(message || '未能读取用量数据')}</p>
        <p class="tl-state-sub">请确认 DSH 会话服务正常后重试。</p>
        <button class="btn secondary" type="button" data-action="retry-load">重新加载</button>
      </div>
    `;
  }

  async function fetchSnapshot(refresh, windowDays, showLoading) {
    if (showLoading) showLoadingState(state.range);
    if (requestController) requestController.abort();
    const controller = new AbortController();
    requestController = controller;
    let result;
    try {
      result = await rpcCall(refresh === true, windowDays, controller.signal);
    } catch (error) {
      if (controller.signal.aborted || disposed) return { aborted: true };
      result = { ok: false, error: { message: error instanceof Error ? error.message : String(error) } };
    }
    if (requestController === controller) requestController = null;
    if (disposed) return { aborted: true };
    return result;
  }

  async function loadInitial() {
    const result = await fetchSnapshot(false, 65, true);
    if (result?.aborted) return;
    if (!result || result.ok !== true) {
      showErrorState(result?.error?.message || '未能读取用量数据');
      return;
    }
    try {
      buildDataModel(result.value);
      mountDashboard();
    } catch (error) {
      showErrorState(error instanceof Error ? error.message : String(error));
    }
  }

  async function refreshData(silent = false) {
    if (!uiReady) {
      loadInitial();
      return;
    }
    const button = $('#refreshBtn');
    if (button && button.disabled) return;
    setRefreshState(true);
    const result = await fetchSnapshot(true, requiredWindowDays(), false);
    if (result?.aborted) {
      setRefreshState(false);
      return;
    }
    if (!result || result.ok !== true) {
      setRefreshState(false);
      showToast(`刷新失败：${result?.error?.message || '未知错误'}`);
      return;
    }
    try {
      if (state.drawerId) closeDrawer();
      buildDataModel(result.value);
      resetScope();
      renderAll();
      updateDataMeta();
      if (!silent) showToast('用量数据已刷新');
    } catch (error) {
      showToast(`刷新失败：${error instanceof Error ? error.message : String(error)}`);
    }
    setRefreshState(false);
  }

  app.addEventListener('click', onDocumentClick);
  app.addEventListener('keydown', onDocumentKeydown);
  app.addEventListener('change', onAppChange);
  app.addEventListener('input', onAppInput);

  syncHostTheme();
  themeObserver = new MutationObserver(syncHostTheme);
  themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] });
  themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-platform'] });

  loadAutoRefreshPreference();
  loadInitial();

  return () => {
    disposed = true;
    if (requestController) requestController.abort();
    if (themeObserver) themeObserver.disconnect();
    if (resizeObserver) resizeObserver.disconnect();
    if (redrawFrame) cancelAnimationFrame(redrawFrame);
    window.clearTimeout(toastTimer);
    if (autoRefreshTimer) window.clearInterval(autoRefreshTimer);
    app.remove();
    styleEl.remove();
  };
}
