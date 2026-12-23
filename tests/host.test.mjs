import test from 'node:test';
import assert from 'node:assert/strict';
import { apply } from '../index.js';

const usage = (input, output, cacheRead = 0, cacheWrite = 0) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: cacheRead,
  cacheWriteTokens: cacheWrite,
});

function makeHarness({ items, logs, listError, providers, configEditor } = {}) {
  const handles = [];
  const reads = [];
  const disposed = [];
  const scope = {
    connection: {
      rpc: {
        handle(channel, handler) {
          handles.push({ channel, handler });
          return Promise.resolve();
        },
      },
    },
  };
  const ctx = {
    fiber: { entry: { id: 'token-lens' } },
    sessionController: {
      async list() {
        if (listError) throw listError;
        return { items: items ?? [] };
      },
    },
    sessionQuery: {
      async observeSession(id, options) {
        assert.equal(options.projectionMode, 'none');
        assert.ok(options.signal, 'observeSession should receive the request signal');
        reads.push(id);
        if (logs?.[id] instanceof Error) throw logs[id];
        const log = logs?.[id];
        return {
          session: log.session,
          events: log.events,
          [Symbol.dispose]() {
            disposed.push(id);
          },
        };
      },
    },
    get(name) {
      if (name === 'llm' && providers !== undefined) {
        return { listProviders: async () => providers };
      }
      if (name === 'configEditor') return configEditor;
      return undefined;
    },
    inject(deps, callback) {
      assert.deepEqual(deps, ['connection', 'webServer']);
      callback(scope);
    },
  };
  return { ctx, handles, reads, disposed };
}

function summary(id, extra = {}) {
  return {
    sessionId: id,
    updatedAt: Date.now(),
    blank: false,
    projections: {
      values: {
        tokenUsage: { uncachedInputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
      },
    },
    ...extra,
  };
}

function log(id, time, input = 1_000, output = 100) {
  return {
    session: { id, createdAt: time - 1_000 },
    events: [
      { type: 'request/header', time: time - 800, data: { header: { config: { provider: 'deepseek', model: 'deepseek-chat' } } } },
      { type: 'assistant/message', time, data: { turn: 1, step: 1, message: { source: { provider: 'deepseek', model: 'deepseek-chat' } }, stream: [], usage: usage(input, output) } },
      { type: 'session/title', time: time + 10, data: { title: `会话 ${id}` } },
    ],
  };
}

const owner = { principal: { kind: 'owner' } };
const signal = () => new AbortController().signal;

test('apply registers /token-lens RPC and returns a snapshot for owner', async () => {
  const now = Date.now();
  const { ctx, handles } = makeHarness({
    items: [summary('s1')],
    logs: { s1: log('s1', now - 1_000) },
  });
  apply(ctx, { prices: {} });
  assert.equal(handles.length, 1);
  assert.equal(handles[0].channel, '/token-lens');
  const result = await handles[0].handler('summary', {}, signal(), owner);
  assert.equal(result.ok, true);
  assert.equal(result.value.version, 1);
  assert.equal(result.value.sessions.length, 1);
  assert.equal(result.value.sessions[0].id, 's1');
  assert.equal(result.value.sessions[0].title, '会话 s1');
  assert.equal(result.value.sessions[0].samples.length, 1);
  assert.equal(result.value.sessions[0].samples[0].usage.inputTokens, undefined);
  assert.equal(result.value.sessions[0].samples[0].usage.uncachedInputTokens, 1_000);
  assert.equal(result.value.stats.listed, 1);
  assert.equal(result.value.pricingEnabled, false);
});

test('non-owner, unknown methods, and missing owner principals are rejected without reading logs', async () => {
  const { ctx, handles, reads } = makeHarness({ items: [summary('s1')], logs: { s1: log('s1', Date.now() - 100) } });
  apply(ctx, {});
  const handler = handles[0].handler;
  for (const peer of [{ principal: { kind: 'guest' } }, { principal: { kind: 'remote' } }, undefined, null]) {
    const result = await handler('summary', {}, signal(), peer);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'token-lens/forbidden');
  }
  const unknown = await handler('other', {}, signal(), owner);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, 'token-lens/unknown-method');
  assert.equal(reads.length, 0);
});

test('snapshot includes provider display names when the llm service is available', async () => {
  const { ctx, handles } = makeHarness({
    items: [summary('s1')],
    logs: { s1: log('s1', Date.now() - 100) },
    providers: [
      { id: 'deepseek-official', name: 'DeepSeek API' },
      { id: 'zai', name: 'Z.AI' },
      { id: 'anonymous' },
      { id: '', name: 'ignored' },
    ],
  });
  apply(ctx, {});
  const result = await handles[0].handler('summary', {}, signal(), owner);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value.providerNames, {
    'deepseek-official': 'DeepSeek API',
    zai: 'Z.AI',
    anonymous: 'anonymous',
  });
});

test('snapshots reuse a short cache and refresh=true bypasses it', async () => {
  const { ctx, handles, reads } = makeHarness({
    items: [summary('s1')],
    logs: { s1: log('s1', Date.now() - 100) },
  });
  apply(ctx, {});
  const handler = handles[0].handler;
  const first = await handler('summary', {}, signal(), owner);
  const second = await handler('summary', {}, signal(), owner);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.deepEqual(reads, ['s1']);
  const refreshed = await handler('summary', { refresh: true }, signal(), owner);
  assert.equal(refreshed.ok, true);
  assert.deepEqual(reads, ['s1', 's1']);
});

test('blank, zero-usage, and expired summaries are skipped; read failures become warnings', async () => {
  const now = Date.now();
  const old = now - 200 * 86_400_000;
  const items = [
    summary('blank', { blank: true }),
    summary('zero', { projections: { values: { tokenUsage: { uncachedInputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 } } } }),
    summary('old', { updatedAt: old }),
    summary('good'),
    summary('broken'),
  ];
  const { ctx, handles, reads } = makeHarness({
    items,
    logs: {
      blank: log('blank', now - 100),
      zero: log('zero', now - 100),
      old: log('old', old),
      good: log('good', now - 100),
      broken: new Error('log unreadable'),
    },
  });
  apply(ctx, {});
  const result = await handles[0].handler('summary', {}, signal(), owner);
  assert.equal(result.ok, true);
  assert.deepEqual(reads.sort(), ['broken', 'good']);
  assert.equal(result.value.sessions.length, 1);
  assert.equal(result.value.sessions[0].id, 'good');
  assert.equal(result.value.warnings.length, 1);
  assert.equal(result.value.warnings[0].sessionId, 'broken');
  assert.equal(result.value.warnings[0].code, 'session-read-failed');
});

test('a listing failure becomes an explicit RPC error and is not cached', async () => {
  const { ctx, handles } = makeHarness({ listError: new Error('session store unavailable') });
  apply(ctx, {});
  const result = await handles[0].handler('summary', {}, signal(), owner);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'token-lens/summary-failed');
  assert.match(result.error.message, /session store unavailable/);
});

test('rangeDays limits reads to the requested current + comparison window', async () => {
  const now = Date.now();
  const old = 70 * 86_400_000;
  const { ctx, handles, reads } = makeHarness({
    items: [summary('old', { updatedAt: now - old }), summary('recent')],
    logs: { old: log('old', now - old), recent: log('recent', now - 100) },
  });
  apply(ctx, {});
  const result = await handles[0].handler('summary', { rangeDays: 30 }, signal(), owner);
  assert.equal(result.ok, true);
  assert.equal(result.value.historyDays, 65);
  assert.equal(result.value.stats.windowDays, 65);
  assert.deepEqual(reads, ['recent']);
  assert.equal(result.value.sessions.length, 1);
  assert.equal(result.value.sessions[0].id, 'recent');
});

test('an already-cached wider window serves a narrower range request', async () => {
  const { ctx, handles, reads } = makeHarness({
    items: [summary('s1')],
    logs: { s1: log('s1', Date.now() - 100) },
  });
  apply(ctx, {});
  const wide = await handles[0].handler('summary', { rangeDays: 90 }, signal(), owner);
  assert.equal(wide.ok, true);
  assert.equal(wide.value.historyDays, 185);
  const narrow = await handles[0].handler('summary', { rangeDays: 30 }, signal(), owner);
  assert.equal(narrow.ok, true);
  assert.equal(narrow.value.historyDays, 185);
  assert.deepEqual(reads, ['s1']);
});

test('prices from config are normalized and exposed with pricingEnabled', async () => {
  const { ctx, handles } = makeHarness({ items: [summary('s1')], logs: { s1: log('s1', Date.now() - 100) } });
  apply(ctx, {
    prices: {
      'deepseek-chat': { uncachedInput: 2, cacheRead: 0.2, cacheWrite: 2, output: 8 },
    },
  });
  const result = await handles[0].handler('summary', {}, signal(), owner);
  assert.equal(result.ok, true);
  assert.equal(result.value.pricingEnabled, true);
  assert.equal(result.value.prices['deepseek-chat'].output, 8);
});


test('session header metadata exposes workspace and session lineage', async () => {
  const { ctx, handles } = makeHarness({ items: [summary('s1')], logs: { s1: log('s1', Date.now() - 100) } });
  ctx.sessionQuery.observeSession = async () => ({
    header: {
      id: 's1',
      createdAt: Date.now() - 2_000,
      cwd: '/Users/demo/projects/deepseek-harness',
      parentSession: 'parent-1',
      origin: 'subagent',
      agentPreset: 'default',
    },
    events: log('s1', Date.now() - 1_000).events,
    [Symbol.dispose]() {},
  });
  apply(ctx, {});
  const result = await handles[0].handler('summary', {}, signal(), owner);
  assert.equal(result.ok, true);
  const session = result.value.sessions[0];
  assert.equal(session.cwd, '/Users/demo/projects/deepseek-harness');
  assert.equal(session.parentSession, 'parent-1');
  assert.equal(session.origin, 'subagent');
  assert.equal(session.agentPreset, 'default');
});

test('windowDays accepts larger history windows and config carries budgets, aliases and FX', async () => {
  const { ctx, handles } = makeHarness({
    items: [summary('s1')],
    logs: { s1: log('s1', Date.now() - 100) },
  });
  apply(ctx, {
    windowDays: 88,
    usdToCny: 6.706,
    budgets: { monthly: 200, accounts: { zai: 50, bad: -1 } },
    aliases: { accounts: { zai: 'Z.AI 备用' }, workspaces: { '/Users/demo/projects/deepseek-harness': '主线项目' } },
    prices: {
      'deepseek-chat': {
        uncachedInput: 2, cacheRead: 0.04, cacheWrite: 2, output: 8,
        offPeak: { uncachedInput: 1, cacheRead: 0.02, cacheWrite: 1, output: 4 },
      },
      'zai/glm-5.4': {
        currency: 'USD', uncachedInput: 1.4, cacheRead: 0.26, cacheWrite: 1.4, output: 4.4,
      },
    },
  });
  const result = await handles[0].handler('summary', { windowDays: 88 }, signal(), owner);
  assert.equal(result.ok, true);
  assert.equal(result.value.historyDays, 88);
  assert.equal(result.value.usdToCny, 6.706);
  assert.deepEqual(result.value.budgets, { monthly: 200, accounts: { zai: 50 } });
  assert.equal(result.value.aliases.accounts.zai, 'Z.AI 备用');
  assert.equal(result.value.prices['deepseek-chat'].offPeak.output, 4);
  assert.equal(result.value.prices['zai/glm-5.4'].currency, 'USD');
});

test('saveSettings validates and writes complete settings through configEditor', async () => {
  const edited = [];
  const editor = {
    async edit(entry, change) {
      assert.equal(entry.id, 'token-lens');
      edited.push(change({ prices: { old: { uncachedInput: 1, cacheRead: 0.1, cacheWrite: 1, output: 2 } } }, {}));
    },
  };
  const { ctx, handles } = makeHarness({
    items: [summary('s1')],
    logs: { s1: log('s1', Date.now() - 100) },
    configEditor: editor,
  });
  apply(ctx, {});
  const result = await handles[0].handler('saveSettings', {
    settings: {
      usdToCny: 6.706,
      budgets: { monthly: 200, accounts: { zai: 50 } },
      aliases: { accounts: { zai: 'Z.AI 备用' }, workspaces: {} },
      prices: {
        'deepseek-chat': {
          uncachedInput: 2, cacheRead: 0.04, cacheWrite: 2, output: 8,
          offPeak: { uncachedInput: 1, cacheRead: 0.02, cacheWrite: 1, output: 4 },
        },
      },
    },
  }, signal(), owner);
  assert.equal(result.ok, true);
  assert.equal(edited.length, 1);
  assert.equal(edited[0].usdToCny, 6.706);
  assert.equal(edited[0].budgets.monthly, 200);
  assert.equal(edited[0].aliases.accounts.zai, 'Z.AI 备用');
  assert.equal(edited[0].prices['deepseek-chat'].offPeak.output, 4);
  const invalid = await handles[0].handler('saveSettings', { settings: { prices: { bad: { uncachedInput: -1 } } } }, signal(), owner);
  assert.equal(invalid.ok, false);
  assert.equal(invalid.error.code, 'token-lens/invalid-prices');
});
