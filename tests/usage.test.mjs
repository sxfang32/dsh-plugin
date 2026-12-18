import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAY_MS,
  HISTORY_DAYS,
  buildSnapshot,
  foldSessionUsage,
  normalizePrices,
  normalizeUsage,
  rateFor,
  usageFromEvent,
  usageTotal,
} from '../src/host/usage.js';

const usage = (input, output, cacheRead = 0, cacheWrite = 0) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: cacheRead,
  cacheWriteTokens: cacheWrite,
});

const header = (provider, model) => ({
  type: 'request/header',
  time: 1_000,
  data: { header: { config: { provider, model } } },
});

const usageChunk = (u) => ({ type: 'chunk', chunk: { type: 'usage', usage: u } });

test('normalizeUsage maps DSH TokenUsage buckets and rejects malformed values', () => {
  assert.deepEqual(normalizeUsage(usage(120, 30, 80, 10)), {
    uncachedInputTokens: 120,
    cacheReadTokens: 80,
    cacheWriteTokens: 10,
    outputTokens: 30,
  });
  assert.deepEqual(normalizeUsage({ inputTokens: 10, outputTokens: 5 }), {
    uncachedInputTokens: 10,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 5,
  });
  assert.equal(normalizeUsage({ inputTokens: -1, outputTokens: 5 }), null);
  assert.equal(normalizeUsage({ inputTokens: 1, outputTokens: Number.NaN }), null);
  assert.equal(normalizeUsage(null), null);
  assert.equal(usageTotal(normalizeUsage(usage(100, 20, 50, 5))), 175);
});

test('foldSessionUsage replaces a streaming attempt with the durable message of the same step', () => {
  const events = [
    header('deepseek', 'deepseek-chat'),
    {
      type: 'assistant/attempt',
      time: 2_000,
      data: { turn: 1, step: 1, stream: [usageChunk(usage(1_000, 100, 800, 50))] },
    },
    {
      type: 'assistant/message',
      time: 3_000,
      data: {
        turn: 1,
        step: 1,
        message: { source: { provider: 'deepseek', model: 'deepseek-chat' } },
        stream: [usageChunk(usage(1_200, 200, 900, 80))],
        usage: usage(1_200, 200, 900, 80),
      },
    },
    { type: 'session/title', time: 3_100, data: { title: '排查投影缓存' } },
  ];
  const folded = foldSessionUsage(events);
  assert.equal(folded.samples.length, 1);
  assert.equal(folded.title, '排查投影缓存');
  assert.equal(folded.lastEventAt, 3_100);
  assert.deepEqual(folded.samples[0], {
    t: 3_000,
    turn: 1,
    step: 1,
    provider: 'deepseek',
    model: 'deepseek-chat',
    usage: { uncachedInputTokens: 1_200, cacheReadTokens: 900, cacheWriteTokens: 80, outputTokens: 200 },
  });
});

test('foldSessionUsage adds a retried attempt instead of replacing the first one', () => {
  const events = [
    header('deepseek', 'deepseek-reasoner'),
    {
      type: 'assistant/message',
      time: 2_000,
      data: { turn: 1, step: 1, message: { source: {} }, stream: [], usage: usage(100, 10) },
    },
    { type: 'llm/retry-started', time: 2_500, data: { turn: 1, step: 1 } },
    {
      type: 'assistant/message',
      time: 3_000,
      data: { turn: 1, step: 1, message: { source: {} }, stream: [], usage: usage(200, 20) },
    },
  ];
  const folded = foldSessionUsage(events);
  assert.equal(folded.samples.length, 2);
  assert.deepEqual(folded.samples.map((sample) => usageTotal(sample.usage)), [110, 220]);
  assert.deepEqual(folded.samples.map((sample) => sample.provider), ['deepseek', 'deepseek']);
  assert.deepEqual(folded.samples.map((sample) => sample.model), ['deepseek-reasoner', 'deepseek-reasoner']);
});

test('foldSessionUsage falls back to the last streamed usage chunk and ignores bad explicit usage', () => {
  const fallback = {
    type: 'assistant/attempt',
    time: 2_000,
    data: {
      turn: 1,
      step: 1,
      stream: [usageChunk(usage(50, 5)), { type: 'chunk', chunk: { type: 'text-delta', text: 'hi' } }, usageChunk(usage(70, 7))],
    },
  };
  assert.deepEqual(usageFromEvent(fallback), {
    uncachedInputTokens: 70,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 7,
  });
  const invalidExplicit = {
    type: 'assistant/message',
    time: 2_000,
    data: {
      turn: 1,
      step: 1,
      usage: { inputTokens: -5, outputTokens: 1 },
      message: { source: {} },
      stream: [usageChunk(usage(70, 7))],
    },
  };
  assert.equal(usageFromEvent({
    ...invalidExplicit,
  }), null);
  assert.equal(foldSessionUsage([fallback, invalidExplicit]).samples.length, 1);
});

test('a final zero sample replaces the earlier attempt and removes the session from the snapshot', () => {
  const events = [
    header('deepseek', 'deepseek-chat'),
    { type: 'assistant/attempt', time: 2_000, data: { turn: 1, step: 1, stream: [usageChunk(usage(100, 10))] } },
    { type: 'assistant/message', time: 3_000, data: { turn: 1, step: 1, usage: usage(0, 0), message: { source: {} }, stream: [] } },
  ];
  const folded = foldSessionUsage(events);
  assert.equal(folded.samples.length, 1);
  assert.equal(usageTotal(folded.samples[0].usage), 0);
  const snapshot = buildSnapshot([{ id: 's1', log: { session: { id: 's1', createdAt: 1 }, events } }], { now: 4_000 });
  assert.equal(snapshot.sessions.length, 0);
});

test('model attribution prefers message.source and otherwise uses the latest request header', () => {
  const events = [
    header('provider-a', 'model-a'),
    { type: 'assistant/attempt', time: 2_000, data: { turn: 1, step: 1, stream: [usageChunk(usage(10, 1))] } },
    {
      type: 'assistant/message',
      time: 2_100,
      data: { turn: 1, step: 2, message: { source: { provider: 'provider-b', model: 'model-b' } }, stream: [], usage: usage(20, 2) },
    },
    header('provider-c', 'model-c'),
    { type: 'assistant/attempt', time: 3_000, data: { turn: 1, step: 3, stream: [usageChunk(usage(30, 3))] } },
  ];
  const folded = foldSessionUsage(events);
  assert.equal(folded.samples.length, 3);
  assert.equal(folded.samples[0].provider, 'provider-a');
  assert.equal(folded.samples[0].model, 'model-a');
  assert.equal(folded.samples[1].provider, 'provider-b');
  assert.equal(folded.samples[1].model, 'model-b');
  assert.equal(folded.samples[2].provider, 'provider-c');
  assert.equal(folded.samples[2].model, 'model-c');
});

test('normalizePrices accepts complete non-negative tables and rateFor supports provider/model keys', () => {
  const prices = normalizePrices({
    'deepseek/deepseek-chat': { uncachedInput: 2, cacheRead: 0.2, cacheWrite: 2, output: 8 },
    'broken': { uncachedInput: 1, cacheRead: 1 },
    'negative': { uncachedInput: -1, cacheRead: 0, cacheWrite: 0, output: 1 },
    'free': { uncachedInput: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
  });
  assert.deepEqual(Object.keys(prices).sort(), ['deepseek/deepseek-chat', 'free']);
  assert.equal(rateFor(prices, 'deepseek', 'deepseek-chat').output, 8);
  assert.equal(rateFor(prices, 'x', 'missing'), undefined);
});

test('buildSnapshot keeps only the recent window, sorts by activity, and preserves integer token totals', () => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const recent = now - DAY_MS;
  const old = now - (HISTORY_DAYS + 2) * DAY_MS;
  const entries = [
    {
      id: 'old',
      log: {
        session: { id: 'old', createdAt: old },
        events: [header('deepseek', 'deepseek-chat'), { type: 'assistant/message', time: old, data: { turn: 1, step: 1, usage: usage(1_000, 100), message: { source: {} }, stream: [] } }],
      },
    },
    {
      id: 'recent',
      title: '回退标题',
      updatedAt: recent,
      log: {
        session: { id: 'recent', createdAt: recent - 5_000, origin: 'side' },
        events: [
          header('deepseek', 'deepseek-chat'),
          { type: 'assistant/message', time: recent, data: { turn: 1, step: 1, usage: usage(1_234_567, 7_890, 2_000_000, 3_210), message: { source: {} }, stream: [] } },
        ],
      },
    },
  ];
  const snapshot = buildSnapshot(entries, {
    now,
    prices: { 'deepseek-chat': { uncachedInput: 2, cacheRead: 0.2, cacheWrite: 2, output: 8 } },
    warnings: [{ code: 'example' }],
    providerNames: { 'deepseek-chat': 'DeepSeek API' },
  });
  assert.equal(snapshot.version, 1);
  assert.equal(snapshot.generatedAt, now);
  assert.equal(snapshot.historyDays, HISTORY_DAYS);
  assert.equal(snapshot.pricingEnabled, true);
  assert.equal(snapshot.warnings.length, 1);
  assert.deepEqual(snapshot.providerNames, { 'deepseek-chat': 'DeepSeek API' });
  assert.equal(snapshot.sessions.length, 1);
  const session = snapshot.sessions[0];
  assert.equal(session.id, 'recent');
  assert.equal(session.title, '回退标题');
  assert.equal(session.origin, 'side');
  assert.equal(session.samples.length, 1);
  assert.equal(usageTotal(session.samples[0].usage), 1_234_567 + 2_000_000 + 3_210 + 7_890);
  assert.ok(Number.isInteger(session.samples[0].usage.uncachedInputTokens));
});

test('buildSnapshot handles an empty corpus and disabled pricing', () => {
  const snapshot = buildSnapshot([], { now: 1_000, warnings: [] });
  assert.deepEqual(snapshot.sessions, []);
  assert.equal(snapshot.pricingEnabled, false);
  assert.deepEqual(snapshot.prices, {});
});
