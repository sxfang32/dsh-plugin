const DAY = 86_400_000;

const u = (uncachedInputTokens, cacheReadTokens, cacheWriteTokens, outputTokens) => ({
  uncachedInputTokens,
  cacheReadTokens,
  cacheWriteTokens,
  outputTokens,
});

const PROVIDER = {
  'deepseek-chat': 'deepseek-official',
  'deepseek-reasoner': 'deepseek-official',
  'other-model': 'zai',
};

function at(daysAgo, hour = 12, minute = 0) {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  date.setDate(date.getDate() - daysAgo);
  return date.getTime();
}

function sample(daysAgo, turn, step, model, usage, hour = 12) {
  return {
    t: at(daysAgo, hour),
    turn,
    step,
    provider: PROVIDER[model] ?? 'test',
    model,
    usage,
  };
}

export function totalOf(usage) {
  return usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens;
}

export function scaledSnapshot(snapshot, factor) {
  const copy = structuredClone(snapshot);
  for (const session of copy.sessions) {
    for (const sample of session.samples) {
      for (const field of ['uncachedInputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'outputTokens']) {
        sample.usage[field] = Math.round(sample.usage[field] * factor);
      }
    }
  }
  return copy;
}

export function makeUnpricedSnapshot() {
  const now = Date.now();
  const sessions = [
    {
      id: 'session-alpha',
      title: '修复 Token 面板',
      createdAt: at(1, 8),
      lastEventAt: at(0, 11),
      origin: null,
      cwd: '/Users/demo/projects/deepseek-harness',
      samples: [
        sample(0, 1, 1, 'deepseek-chat', u(1000, 500, 50, 100), 9),
        sample(1, 1, 2, 'deepseek-chat', u(300, 0, 0, 30), 15),
        { ...sample(0, 2, 1, 'deepseek-reasoner', u(2000, 800, 20, 200), 10), provider: 'zai' },
      ],
    },
    {
      id: 'session-beta',
      title: '分析缓存命中率',
      createdAt: at(0, 7),
      lastEventAt: at(0, 8),
      origin: 'subagent',
      parentSession: 'session-alpha',
      cwd: '/Users/demo/projects/deepseek-harness',
      samples: [
        sample(0, 1, 1, 'deepseek-reasoner', u(4000, 3000, 0, 400), 8),
      ],
    },
    {
      id: 'session-gamma',
      title: '旧模型会话',
      createdAt: at(20, 11),
      lastEventAt: at(20, 12),
      origin: 'side',
      cwd: '/Users/demo/projects/starpolaris',
      samples: [sample(20, 1, 1, 'other-model', u(50000, 20000, 1000, 5000), 12)],
    },
    {
      id: 'session-delta',
      title: '上期会话',
      createdAt: at(40, 11),
      lastEventAt: at(40, 12),
      origin: null,
      cwd: '/Users/demo/projects/starpolaris',
      samples: [sample(40, 1, 1, 'deepseek-chat', u(2000, 1000, 0, 100), 12)],
    },
    {
      id: 'session-epsilon',
      title: '更早会话',
      createdAt: at(70, 11),
      lastEventAt: at(70, 12),
      origin: null,
      cwd: '/Users/demo/projects/deepseek-harness',
      samples: [sample(70, 1, 1, 'deepseek-reasoner', u(7000, 700, 70, 700), 12)],
    },
    {
      id: 'session-zeta',
      title: '对比期会话',
      createdAt: at(100, 11),
      lastEventAt: at(100, 12),
      origin: null,
      cwd: '/Users/demo/projects/archive',
      samples: [sample(100, 1, 1, 'deepseek-chat', u(500, 0, 0, 50), 12)],
    },
    {
      id: 'session-window-outside',
      title: '窗口外会话',
      createdAt: at(200, 11),
      lastEventAt: at(200, 12),
      origin: null,
      samples: [sample(200, 1, 1, 'deepseek-chat', u(9, 9, 9, 9), 12)],
    },
  ];

  for (let index = 1; index <= 9; index += 1) {
    const daysAgo = index;
    sessions.push({
      id: `session-page-${String(index).padStart(2, '0')}`,
      title: `分页会话 ${String(index).padStart(2, '0')}`,
      createdAt: at(daysAgo, 10),
      lastEventAt: at(daysAgo, 11),
      origin: null,
      cwd: '/Users/demo/projects/starpolaris',
      samples: [sample(daysAgo, 1, 1, 'deepseek-chat', u(90, 10, 0, 0), 11)],
    });
  }

  const longTurns = [];
  for (let turn = 1; turn <= 20; turn += 1) {
    longTurns.push(sample(0, turn, 1, 'deepseek-chat', u(7, 0, 0, 3), 11));
  }
  sessions.push({
    id: 'session-long',
    title: '长对话 · 20 轮',
    createdAt: at(0, 6),
    lastEventAt: at(0, 11),
    origin: null,
    cwd: '/Users/demo/projects/deepseek-harness',
    samples: longTurns,
  });

  return {
    version: 1,
    generatedAt: now,
    historyDays: 185,
    pricingEnabled: false,
    prices: {},
    providerNames: {
      'deepseek-official': 'DeepSeek API',
      zai: 'Z.AI',
    },
    usdToCny: null,
    budgets: { monthly: 0, accounts: {} },
    aliases: { accounts: {}, workspaces: {} },
    sessions,
    warnings: [],
    stats: { durationMs: 321, listed: sessions.length, candidates: sessions.length, read: sessions.length, readFailed: 0 },
  };
}

export const PRICES = {
  'deepseek-chat': { uncachedInput: 2, cacheRead: 0.2, cacheWrite: 2, output: 8 },
  'deepseek-reasoner': { uncachedInput: 4, cacheRead: 0.4, cacheWrite: 4, output: 16 },
  'other-model': { uncachedInput: 10, cacheRead: 1, cacheWrite: 10, output: 30 },
};

export function withPrices(snapshot, { complete = true } = {}) {
  const prices = { ...PRICES };
  if (!complete) delete prices['other-model'];
  return {
    ...snapshot,
    generatedAt: snapshot.generatedAt + 5_000,
    pricingEnabled: true,
    prices,
  };
}

export function withSettings(snapshot, settings = {}) {
  return {
    ...snapshot,
    ...(settings.budgets ? { budgets: settings.budgets } : {}),
    ...(settings.aliases ? { aliases: settings.aliases } : {}),
    ...(settings.usdToCny !== undefined ? { usdToCny: settings.usdToCny } : {}),
    ...(settings.prices !== undefined ? { prices: settings.prices, pricingEnabled: true } : {}),
  };
}

export function windowedSnapshot(snapshot, windowDays) {
  const cutoff = Date.now() - windowDays * DAY;
  return {
    ...snapshot,
    historyDays: windowDays,
    sessions: snapshot.sessions
      .map((session) => ({ ...session, samples: session.samples.filter((entry) => entry.t >= cutoff) }))
      .filter((session) => session.samples.length > 0),
  };
}

export function samplesInRange(snapshot, { days = 30, model = 'all', account = 'all', now = Date.now() } = {}) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const end = today.getTime() + DAY - 1;
  const start = today.getTime() - (days - 1) * DAY;
  const samples = [];
  for (const session of snapshot.sessions) {
    for (const entry of session.samples) {
      if (entry.t < start || entry.t > end) continue;
      if (model !== 'all' && entry.model !== model) continue;
      if (account !== 'all' && entry.provider !== account) continue;
      samples.push({ ...entry, sessionId: session.id });
    }
  }
  return samples;
}

export function sumSamples(samples) {
  const usage = u(0, 0, 0, 0);
  for (const entry of samples) {
    usage.uncachedInputTokens += entry.usage.uncachedInputTokens;
    usage.cacheReadTokens += entry.usage.cacheReadTokens;
    usage.cacheWriteTokens += entry.usage.cacheWriteTokens;
    usage.outputTokens += entry.usage.outputTokens;
  }
  return { usage, total: totalOf(usage), count: samples.length };
}

export function samplesForSession(snapshot, id, { days = 30, model = 'all', account = 'all' } = {}) {
  return samplesInRange(snapshot, { days, model, account }).filter((entry) => entry.sessionId === id);
}
