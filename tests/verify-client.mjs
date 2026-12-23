import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  makeUnpricedSnapshot,
  PRICES,
  scaledSnapshot,
  withPrices,
  samplesInRange,
  sumSamples,
  samplesForSession,
  windowedSnapshot,
  withSettings,
} from './fixtures.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const require = createRequire(import.meta.url);
let playwrightPath;
for (const candidate of [process.env.PLAYWRIGHT_CORE, 'playwright-core'].filter(Boolean)) {
  try {
    playwrightPath = require.resolve(candidate);
    break;
  } catch {
    // Try the next candidate.
  }
}
if (!playwrightPath) {
  throw new Error('Install devDependencies first (npm install), or set PLAYWRIGHT_CORE to a playwright-core installation.');
}
const { chromium } = require(playwrightPath);

const appJs = fs.readFileSync(path.join(root, 'src/client/app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'src/client/styles.css'), 'utf8');
const template = fs.readFileSync(path.join(root, 'src/client/template.html'), 'utf8');
const themeFixtures = path.join(here, 'fixtures', 'dsh-theme');
const baseTheme = fs.readFileSync(path.join(themeFixtures, 'dsh-theme-base.css'), 'utf8');
const designTheme = fs.readFileSync(path.join(themeFixtures, 'dsh-theme-design-platform.css'), 'utf8');
const snapshot = makeUnpricedSnapshot();
const priced = withPrices(snapshot, { complete: true });
const partiallyPriced = withPrices(snapshot, { complete: false });
const bigSnapshot = withPrices(scaledSnapshot(snapshot, 20000), { complete: true });
const extremeSnapshot = withPrices(scaledSnapshot(snapshot, 1e9), { complete: true });
const budgetSnapshot = withSettings(priced, {
  budgets: { monthly: 0.5, accounts: { zai: 0.01 } },
  usdToCny: 6.706,
  aliases: { accounts: { zai: 'Z.AI 备用' }, workspaces: { '/Users/demo/projects/deepseek-harness': '主线项目' } },
});
const timeOfUseSnapshot = withSettings(snapshot, {
  usdToCny: 7,
  prices: {
    ...PRICES,
    'other-model': {
      currency: 'USD', uncachedInput: 2, cacheRead: 0.2, cacheWrite: 2, output: 8,
      offPeak: { uncachedInput: 1, cacheRead: 0.1, cacheWrite: 1, output: 4 },
    },
  },
});

const report = [];
const consoleErrors = [];
let failed = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function fmtInteger(value) {
  return Math.round(value).toLocaleString('en-US');
}
function fmtPercent(fraction) {
  return `${(Math.max(0, fraction) * 100).toFixed(1)}%`;
}
async function step(name, fn) {
  try {
    await fn();
    report.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (error) {
    failed += 1;
    report.push({ name, ok: false, error: error.message });
    console.log(`FAIL  ${name}\n      ${error.message.split('\n')[0]}`);
  }
}
function track(page, label) {
  page.on('console', (message) => { if (message.type() === 'error') consoleErrors.push(`${label} console: ${message.text()}`); });
  page.on('pageerror', (error) => consoleErrors.push(`${label} pageerror: ${error.message}`));
}

const browser = await chromium.launch({ headless: true, channel: 'chrome' });
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  timezoneId: 'Asia/Shanghai',
  locale: 'zh-CN',
  acceptDownloads: true,
});

async function newPage(label) {
  const page = await context.newPage();
  track(page, label);
  await page.setContent('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body><div id="host"></div></body></html>');
  await page.addStyleTag({ content: baseTheme + '\n' + designTheme });
  await page.addStyleTag({ content: 'html,body{margin:0;padding:0;height:100%;} #host{display:block;width:1440px;height:1000px;overflow:hidden;}' });
  await page.addScriptTag({ content: appJs });
  return page;
}

async function mount(page, options = {}) {
  const initial = options.initial ?? snapshot;
  await page.evaluate(({ initial, refresh, css, template, initialDelay, refreshDelay, initialError, rangeSnapshot, rangeDelay, rangeError, saveSettingsError }) => {
    window.__rpc = {
      initial,
      refresh: refresh ?? initial,
      initialDelay: initialDelay || 0,
      refreshDelay: refreshDelay || 0,
      initialError: initialError || null,
      refreshError: null,
      rangeSnapshot: rangeSnapshot ?? null,
      rangeDelay: rangeDelay || 0,
      rangeError: rangeError || null,
      saveSettingsError: saveSettingsError || null,
    };
    window.__calls = [];
    window.__settingsCalls = [];
    const host = document.getElementById('host');
    const shadow = host.attachShadow({ mode: 'open' });
    window.__shadow = shadow;
    window.__dispose = mountTokenLens(shadow, {
      css,
      template,
      saveSettings: async (settings) => {
        window.__settingsCalls.push(settings);
        if (window.__rpc.saveSettingsError) return { ok: false, error: { message: window.__rpc.saveSettingsError } };
        return { ok: true, value: { saved: Object.keys(settings) } };
      },
      call: async (doRefresh, windowDays, signal) => {
        window.__calls.push({ refresh: Boolean(doRefresh), windowDays });
        const cfg = window.__rpc;
        let delay = doRefresh ? cfg.refreshDelay : cfg.initialDelay;
        if (!doRefresh && windowDays > 65 && cfg.rangeSnapshot) delay = cfg.rangeDelay;
        if (delay) {
          await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, delay);
            const onAbort = () => {
              clearTimeout(timer);
              reject(new DOMException('Aborted', 'AbortError'));
            };
            if (signal?.aborted) onAbort();
            else signal?.addEventListener('abort', onAbort, { once: true });
          });
        }
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        if (doRefresh) {
          if (cfg.refreshError) return { ok: false, error: { message: cfg.refreshError } };
          return { ok: true, value: cfg.refresh };
        }
        if (windowDays > 65) {
          if (cfg.rangeError) return { ok: false, error: { message: cfg.rangeError } };
          if (cfg.rangeSnapshot) return { ok: true, value: cfg.rangeSnapshot };
        }
        if (cfg.initialError) return { ok: false, error: { message: cfg.initialError } };
        return { ok: true, value: cfg.initial };
      },
    });
  }, {
    initial,
    refresh: options.refresh,
    css,
    template,
    initialDelay: options.initialDelay,
    refreshDelay: options.refreshDelay,
    initialError: options.initialError,
    rangeSnapshot: options.rangeSnapshot,
    rangeDelay: options.rangeDelay,
    rangeError: options.rangeError,
    saveSettingsError: options.saveSettingsError,
  });
}
async function waitReady(page) {
  await page.waitForSelector('.hero-total', { timeout: 10_000 });
  await page.waitForTimeout(900);
}
const appAttr = (page, name) => page.evaluate((attribute) => {
  const app = document.getElementById('host').shadowRoot.querySelector('.tl-app');
  return app?.getAttribute(attribute);
}, name);
const heroNumber = (page) => page.locator('.hero-number').innerText();
const kpiValues = (page) => page.locator('.kpi .kpi-value').allInnerTexts();
const kpiNotes = (page) => page.locator('.kpi .kpi-note').allInnerTexts();

async function layoutOverflowReport(page) {
  return page.evaluate(() => {
    const shadow = document.getElementById('host').shadowRoot;
    const issues = [];
    for (const selector of ['.hero-total', '.hero-fact-value', '.kpi-value-wrap', '.model-value-wrap', '.signal-value', '.drawer-total']) {
      for (const element of shadow.querySelectorAll(selector)) {
        if (!element.getClientRects().length) continue;
        if (element.scrollWidth > element.clientWidth + 1) {
          issues.push(`${selector} 横向溢出 ${element.scrollWidth - element.clientWidth}px：${element.textContent.trim().slice(0, 40)}`);
        }
      }
    }
    const shell = shadow.querySelector('#pageShell');
    if (shell.scrollWidth > shell.clientWidth + 1) issues.push(`pageShell 横向溢出 ${shell.scrollWidth - shell.clientWidth}px`);
    const svg = shadow.querySelector('#trendChart');
    if (svg) {
      const width = svg.viewBox.baseVal.width;
      for (const label of svg.querySelectorAll('.axis-label')) {
        const box = label.getBBox();
        if (box.x < -0.5 || box.x + box.width > width + 0.5) issues.push(`图表刻度越界：${label.textContent}`);
      }
    }
    return issues;
  });
}

try {
  /* -------------------------------------------------------------------------- */
  await step('加载中显示原生主题的加载状态，随后呈现真实用量总览', async () => {
    const page = await newPage('loading');
    await mount(page, { initialDelay: 1200 });
    await page.waitForSelector('.tl-state .tl-spinner');
    assert((await page.locator('.tl-state-text').innerText()).includes('正在读取最近 30 天'), '缺少加载提示');
    await waitReady(page);
    const day30 = sumSamples(samplesInRange(snapshot, { days: 30 }));
    assert((await heroNumber(page)) === fmtInteger(day30.total), `30 天总量应为 ${fmtInteger(day30.total)}，实际 ${await heroNumber(page)}`);
    await page.close();
  });

  await step('页面使用宿主明暗主题，不再出现原型/演示/自带主题开关', async () => {
    const page = await newPage('theme');
    await mount(page);
    await waitReady(page);
    assert((await appAttr(page, 'data-tl-theme')) === 'light', '初始应为浅色');
    assert((await page.locator('.prototype-pill').count()) === 0, '不应存在原型标签');
    assert((await page.locator('#themeToggle').count()) === 0, '不应存在自带明暗开关');
    assert((await page.locator('.page-footer').innerText()).includes('本机 DSH 会话日志'), '页脚应说明真实数据来源');
    assert(!(await page.locator('.page-footer').innerText()).includes('演示'), '页脚不应出现演示字样');
    await page.evaluate(() => document.body.setAttribute('data-ds-dark-theme', ''));
    await page.waitForFunction(() => document.getElementById('host').shadowRoot.querySelector('.tl-app').dataset.tlTheme === 'dark');
    const cacheColor = await page.evaluate(() => {
      const app = document.getElementById('host').shadowRoot.querySelector('.tl-app');
      return getComputedStyle(app).getPropertyValue('--s-cache').trim();
    });
    assert(cacheColor === '#3BA08E', `深色缓存色应为 #3BA08E，实际 ${cacheColor}`);
    await page.evaluate(() => document.body.removeAttribute('data-ds-dark-theme'));
    await page.waitForFunction(() => document.getElementById('host').shadowRoot.querySelector('.tl-app').dataset.tlTheme === 'light');
    await page.evaluate(() => {
      document.documentElement.dataset.platform = 'darwin';
      document.documentElement.style.setProperty('--dsh-frame-top-clearance', '48px');
    });
    await page.waitForFunction(() => document.getElementById('host').shadowRoot.querySelector('.tl-app').dataset.platform === 'darwin');
    const topbarPad = await page.locator('.topbar').evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingTop));
    assert(topbarPad >= 71, `macOS 宿主窗口顶部安全间距未生效（padding-top=${topbarPad}px）`);
    await page.close();
  });

  await step('Hero、KPI 与明细来自同一份真实快照，数字为完整千分位整数', async () => {
    const page = await newPage('totals');
    await mount(page);
    await waitReady(page);
    const day30 = sumSamples(samplesInRange(snapshot, { days: 30 }));
    const input = day30.usage.uncachedInputTokens + day30.usage.cacheReadTokens + day30.usage.cacheWriteTokens;
    const cacheHit = cacheReadRatio(day30.usage);
    const values = await kpiValues(page);
    assert(values[0] === fmtInteger(input), `输入 KPI 应 ${fmtInteger(input)}，实际 ${values[0]}`);
    assert(values[1] === fmtInteger(day30.usage.outputTokens), `输出 KPI 应 ${fmtInteger(day30.usage.outputTokens)}，实际 ${values[1]}`);
    assert(values[2] === fmtPercent(cacheHit), `缓存命中率应为 ${fmtPercent(cacheHit)}，实际 ${values[2]}`);
    assert(values[3] === '—', `未配置单价时费用应为 —，实际 ${values[3]}`);
    const notes = await kpiNotes(page);
    assert(notes[3] === '未配置模型单价', `费用 KPI 应明确提示未配置，实际 ${notes[3]}`);
    assert(/^\d{1,3}(?:,\d{3})*$/.test(await heroNumber(page)), 'Hero 数字不是完整千分位整数');
    assert((await page.locator('.hero-unit').innerText()) === 'tokens', 'Hero 单位应保留 tokens');
    assert((await page.locator('[data-model-metric="cost"]').isDisabled()) === true, '未配置单价时费用切换应禁用');
    await page.close();
  });

  await step('7/30/90 天范围和模型筛选会同步更新全页总量', async () => {
    const page = await newPage('filters');
    await mount(page);
    await waitReady(page);
    const total7 = sumSamples(samplesInRange(snapshot, { days: 7 })).total;
    const total30 = sumSamples(samplesInRange(snapshot, { days: 30 })).total;
    const total90 = sumSamples(samplesInRange(snapshot, { days: 90 })).total;
    const reasoner30 = sumSamples(samplesInRange(snapshot, { days: 30, model: 'deepseek-reasoner', account: 'deepseek-official' })).total;
    await page.locator('#rangeGroup [data-range="7"]').click();
    assert((await heroNumber(page)) === fmtInteger(total7), '7 天总量不正确');
    await page.locator('#rangeGroup [data-range="90"]').click();
    assert((await heroNumber(page)) === fmtInteger(total90), '90 天总量不正确');
    await page.locator('#rangeGroup [data-range="30"]').click();
    assert((await heroNumber(page)) === fmtInteger(total30), '30 天总量不正确');
    await page.locator('#modelSelect').selectOption('deepseek-official/deepseek-reasoner');
    await page.waitForTimeout(100);
    assert((await heroNumber(page)) === fmtInteger(reasoner30), '模型筛选后总量不正确');
    const chips = await page.locator('#sessionBody .model-chip').allInnerTexts();
    assert(chips.length > 0 && chips.every((chip) => chip.trim() === 'deepseek-reasoner'), '模型筛选后的会话行应统一显示所选模型');
    assert((await page.locator('.hero-sub').innerText()).includes('deepseek-reasoner'), 'Hero 应显示模型聚焦');
    await page.locator('[data-action="clear-model"]').click();
    await page.waitForTimeout(100);
    assert((await heroNumber(page)) === fmtInteger(total30), '清除模型筛选后未恢复总量');
    await page.close();
  });

  await step('跨模型会话只计一次，表格用 +N 提示其他模型', async () => {
    const page = await newPage('multi-model');
    await mount(page);
    await waitReady(page);
    const row = page.locator('#sessionBody tr[data-session-row="session-alpha"]');
    assert((await row.count()) === 1, '多模型会话应出现在第一页');
    const chip = (await row.locator('.model-chip').innerText()).trim();
    assert(chip === 'deepseek-reasoner +1', `多模型标签应显示 deepseek-reasoner +1，实际 ${chip}`);
    const accountChip = (await row.locator('.account-chip').innerText()).trim();
    assert(accountChip === 'Z.AI +1', `跨账号会话应显示 Z.AI +1，实际 ${accountChip}`);
    await page.close();
  });

  await step('账号筛选、账号汇总与模型-账号绑定能区分 DeepSeek API 与 Z.AI', async () => {
    const page = await newPage('accounts');
    await mount(page);
    await waitReady(page);
    const zai30 = sumSamples(samplesInRange(snapshot, { days: 30, account: 'zai' }));
    const official30 = sumSamples(samplesInRange(snapshot, { days: 30, account: 'deepseek-official' })).total;
    const zaiReasoner30 = sumSamples(samplesInRange(snapshot, { days: 30, account: 'zai', model: 'deepseek-reasoner' })).total;

    const accountOptions = await page.locator('#accountSelect option').allTextContents();
    assert(accountOptions.includes('全部账号') && accountOptions.includes('DeepSeek API') && accountOptions.includes('Z.AI'), `账号筛选项不完整：${accountOptions.join(', ')}`);
    const modelOptionTexts = await page.locator('#modelSelect option').allTextContents();
    assert(modelOptionTexts.filter((label) => label === 'deepseek-reasoner').length === 2, '同名模型应分别在 DeepSeek API 与 Z.AI 下出现');

    await page.locator('#accountSelect').selectOption('zai');
    await page.waitForTimeout(140);
    assert((await heroNumber(page)) === fmtInteger(zai30.total), 'Z.AI 账号总量不正确');
    assert((await page.locator('.hero-sub').innerText()).includes('Z.AI'), 'Hero 应显示账号聚焦');
    const zaiModelOptions = await page.locator('#modelSelect option').allTextContents();
    assert(zaiModelOptions.includes('deepseek-reasoner') && zaiModelOptions.includes('other-model'), 'Z.AI 账号下应保留该账号的模型选项');
    assert(!zaiModelOptions.includes('deepseek-chat'), 'Z.AI 账号下不应出现 DeepSeek API 专用模型');
    const zaiRows = page.locator('#sessionBody tr[data-session-row]');
    assert((await zaiRows.count()) === 2, `Z.AI 账号在 30 天内应有 2 个会话，实际 ${await zaiRows.count()}`);
    const zaiChips = await page.locator('#sessionBody tr[data-session-row] .account-chip').allInnerTexts();
    assert(zaiChips.length === 2 && zaiChips.every((label) => label.trim() === 'Z.AI'), '账号筛选后表格账号标签应均为 Z.AI');

    await page.locator('#accountSelect').selectOption('all');
    await page.waitForTimeout(140);
    const pills = await page.locator('.account-filter [data-account-filter]').allInnerTexts();
    assert(pills.some((label) => label.includes('DeepSeek API')) && pills.some((label) => label.includes('Z.AI')), '模型面板应有按账号汇总的胶囊');
    const modelRows = page.locator('.model-row');
    assert((await modelRows.count()) === 4, `30 天视图应列出 4 个账号-模型组合，实际 ${await modelRows.count()}`);
    const reasonerRows = page.locator('.model-row', { hasText: 'deepseek-reasoner' });
    assert((await reasonerRows.count()) === 2, '同名模型应在模型面板按账号分两行');
    const reasonerAccounts = await reasonerRows.locator('.model-account').allInnerTexts();
    assert(reasonerAccounts.includes('DeepSeek API') && reasonerAccounts.includes('Z.AI'), '模型行应标明对应账号');

    await page.locator('[data-account-filter="deepseek-official"]').click();
    await page.waitForTimeout(140);
    assert((await page.locator('#accountSelect').inputValue()) === 'deepseek-official', '点击账号胶囊应同步账号筛选');
    assert((await heroNumber(page)) === fmtInteger(official30), 'DeepSeek API 账号总量不正确');
    assert((await page.locator('.model-row').count()) === 2, 'DeepSeek API 账号下应只显示其 2 个模型行');

    await page.locator('#accountSelect').selectOption('zai');
    await page.waitForTimeout(140);
    await page.locator('#modelSelect').selectOption('zai/deepseek-reasoner');
    await page.waitForTimeout(140);
    assert((await heroNumber(page)) === fmtInteger(zaiReasoner30), 'Z.AI 下 deepseek-reasoner 的模型筛选总量不正确');
    assert((await page.locator('#sessionBody tr[data-session-row]').count()) === 1, 'Z.AI 的 deepseek-reasoner 只应匹配 1 个会话');
    assert((await page.locator('#sessionBody .model-chip').innerText()).trim() === 'deepseek-reasoner', '账号内模型筛选应显示对应模型');
    assert((await page.locator('#sessionBody .account-chip').innerText()).trim() === 'Z.AI', '账号内模型筛选应显示 Z.AI 账号');
    await page.close();
  });

  await step('Hero 消耗节奏键盘可读取真实当日值，Esc 可关闭', async () => {
    const page = await newPage('spark');
    await mount(page);
    await waitReady(page);
    const today = sumSamples(samplesInRange(snapshot, { days: 1 })).total;
    await page.locator('#heroSpark').focus();
    await page.keyboard.press('End');
    await page.waitForTimeout(100);
    const tooltip = page.locator('#heroSparkTooltip');
    assert((await tooltip.isVisible()) === true, 'End 后应显示折线提示框');
    const text = await tooltip.innerText();
    assert(text.includes(fmtInteger(today)), `提示框应包含今日真实值 ${fmtInteger(today)}，实际 ${text}`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    assert((await tooltip.isVisible()) === false, 'Esc 后提示框应关闭');
    await page.close();
  });

  await step('日期柱筛选只作用于会话表，清除后恢复', async () => {
    const page = await newPage('bucket');
    await mount(page);
    await waitReady(page);
    const before = await heroNumber(page);
    await page.locator('#trendChart .hit-area[data-index="29"]').click();
    await page.waitForTimeout(150);
    assert((await page.locator('#tableMeta .filter-chip').count()) === 1, '点击柱后应出现日期筛选标签');
    assert((await heroNumber(page)) === before, '日期柱筛选不应改变 Hero 总量');
    const rows = await page.locator('#sessionBody tr[data-session-row]').count();
    assert(rows === 3, `今日会话应筛出 3 个，实际 ${rows}`);
    await page.locator('#tableMeta [data-action="clear-bucket"]').click();
    await page.waitForTimeout(150);
    assert((await page.locator('#tableMeta .filter-chip').count()) === 0, '清除后日期筛选标签应消失');
    assert((await page.locator('#sessionBody tr[data-session-row]').count()) === 8, '清除日期筛选后应恢复分页第一页');
    await page.close();
  });

  await step('图例可切换、环图可聚焦缓存构成，且不破坏数据', async () => {
    const page = await newPage('shape');
    await mount(page);
    await waitReady(page);
    const legend = page.locator('[data-series-toggle="cacheRead"]');
    assert((await legend.count()) === 1, '应存在缓存读取图例');
    await legend.click();
    await page.waitForTimeout(100);
    assert((await legend.getAttribute('aria-pressed')) === 'false', '点击图例后应取消该序列');
    await legend.click();
    await page.waitForTimeout(100);
    assert((await legend.getAttribute('aria-pressed')) === 'true', '再次点击图例应恢复该序列');
    const mix = page.locator('.mix-row[data-slice="cacheRead"]');
    await mix.click();
    await page.waitForTimeout(100);
    assert((await mix.getAttribute('aria-pressed')) === 'true', '点击构成行应进入聚焦');
    const opacity = await page.locator('.donut-seg[data-slice="uncachedInput"]').evaluate((el) => el.style.opacity);
    assert(opacity === '0.26', `未聚焦扇区应变淡，实际 opacity=${opacity}`);
    await mix.click();
    await page.close();
  });

  await step('累计趋势切换、表格排序与分页可用', async () => {
    const page = await newPage('table');
    await mount(page);
    await waitReady(page);
    await page.locator('[data-trend-mode="cumulative"]').click();
    assert((await page.locator('[data-trend-mode="cumulative"]').getAttribute('aria-pressed')) === 'true', '累计模式应被选中');
    await page.locator('[data-sort="total"]').click();
    await page.waitForTimeout(100);
    const first = (await page.locator('#sessionBody tr[data-session-row]').first().getAttribute('data-session-row'));
    assert(first === 'session-gamma', `按总量降序第一行应为 session-gamma，实际 ${first}`);
    const aria = await page.locator('th[data-sort-col="total"]').getAttribute('aria-sort');
    assert(aria === 'descending', `总量列应标记降序，实际 ${aria}`);
    await page.locator('[data-sort="total"]').click();
    await page.waitForTimeout(100);
    assert((await page.locator('th[data-sort-col="total"]').getAttribute('aria-sort')) === 'ascending', '第二次点击应升序');
    assert((await page.locator('.page-indicator').innerText()).includes('1 / 2'), '13 个会话应分为 2 页');
    assert((await page.locator('#sessionBody tr[data-session-row]').count()) === 8, '第一页应显示 8 行');
    await page.locator('[data-page-step="1"]').click();
    await page.waitForTimeout(100);
    assert((await page.locator('.page-indicator').innerText()).includes('2 / 2'), '应翻到第 2 页');
    assert((await page.locator('#sessionBody tr[data-session-row]').count()) === 5, '第二页应显示 5 行');
    await page.close();
  });

  await step('搜索会话、打开详情、逐轮图标注最近 16 轮并可 Esc 关闭', async () => {
    const page = await newPage('drawer');
    await mount(page);
    await waitReady(page);
    await page.locator('#sessionSearch').fill('长对话');
    await page.waitForTimeout(120);
    assert((await page.locator('#sessionBody tr[data-session-row]').count()) === 1, '搜索应只剩 1 个会话');
    const openButton = page.locator('#sessionBody [data-session-open="session-long"]');
    await openButton.click();
    await page.waitForTimeout(200);
    const drawer = page.locator('#sessionDrawer');
    assert((await drawer.isVisible()) === true, '详情抽屉应打开');
    assert((await drawer.locator('#drawerTitle').innerText()) === '长对话 · 20 轮', '详情标题不正确');
    assert((await drawer.innerText()).includes('最近 16 轮，共 20 轮'), '长会话应说明仅展示最近 16 轮');
    assert((await drawer.innerText()).includes('未配置模型单价'), '无价格时应明确费用未配置');
    assert((await page.locator('.drawer-footnote').first().innerText()).length > 0, '抽屉应显示费用说明');
    const focusBefore = await page.evaluate(() => document.getElementById('host').shadowRoot.activeElement?.getAttribute('data-action'));
    assert(focusBefore === 'close-drawer', '打开后焦点应移入抽屉关闭按钮');
    const turnDetails = page.locator('#sessionDrawer .drawer-chart-data');
    assert((await turnDetails.count()) === 1, '逐轮图应提供可展开的数据表');
    await turnDetails.locator('summary').click();
    assert((await turnDetails.locator('tbody tr').count()) === 16, '逐轮数据表应列出最近 16 轮');
    assert((await turnDetails.innerText()).includes('未缓存输入'), '逐轮数据表应包含 Token 类型列');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    assert((await drawer.isVisible()) === false, 'Esc 后抽屉应关闭');
    const restored = await page.evaluate(() => {
      const root = document.getElementById('host').shadowRoot;
      const el = root.activeElement;
      return { open: el?.getAttribute('data-session-open') || null, tag: el?.tagName || null };
    });
    assert(restored.open === 'session-long', `关闭后应把焦点还给会话按钮，实际 ${JSON.stringify(restored)}`);
    await page.close();
  });

  await step('刷新按钮请求 refresh=true，定价后可显示估算费用与部分覆盖提示', async () => {
    const page = await newPage('refresh');
    await mount(page);
    await waitReady(page);
    await page.evaluate((next) => { window.__rpc.refresh = next; }, partiallyPriced);
    await page.locator('#refreshBtn').click();
    await page.waitForFunction(() => document.getElementById('host').shadowRoot.querySelector('.kpi .kpi-note')?.textContent !== undefined);
    await page.waitForTimeout(350);
    const calls = await page.evaluate(() => window.__calls.map((call) => `${call.refresh}:${call.windowDays}`));
    assert(calls.join(',') === 'false:65,true:65', `应初始一次 + 刷新一次（rangeDays=30），实际 ${calls.join(',')}`);
    const notes = await kpiNotes(page);
    assert(notes[3] === '部分模型未配置单价', `部分定价提示不正确，实际 ${notes[3]}`);
    assert((await page.locator('[data-model-metric="cost"]').isDisabled()) === false, '配置单价后费用切换应启用');
    assert((await page.locator('#toast').innerText()).includes('用量数据已刷新'), '刷新成功应显示提示');
    await page.locator('[data-model-metric="cost"]').click();
    await page.waitForTimeout(100);
    assert((await page.locator('[data-model-metric="cost"]').getAttribute('aria-pressed')) === 'true', '费用视角应可切换');
    assert((await page.locator('.model-value').first().innerText()).startsWith('¥'), '费用视角模型值应带人民币符号');
    await page.locator('#modelSelect').selectOption('zai/other-model');
    await page.waitForTimeout(120);
    assert((await kpiValues(page))[3] === '—', '当前筛选全未定价时费用 KPI 应显示 —');
    assert((await kpiNotes(page))[3] === '当前筛选的模型未配置单价', '全未定价模型应说明未定价');
    assert((await page.locator('.model-row[data-model-filter="zai/other-model"] .model-value').innerText()) === '—', '未定价模型的费用值不应显示 ¥0.00');
    await page.locator('#modelSelect').selectOption('all');
    await page.waitForTimeout(100);
    await page.evaluate((next) => { window.__rpc.refresh = next; }, priced);
    await page.locator('#refreshBtn').click();
    await page.waitForTimeout(400);
    const completeNotes = await kpiNotes(page);
    assert(completeNotes[3] === '按模型单价估算', `全部定价提示不正确，实际 ${completeNotes[3]}`);
    await page.close();
  });

  await step('刷新失败时保留旧数据并给出可读错误提示', async () => {
    const page = await newPage('refresh-error');
    await mount(page);
    await waitReady(page);
    const before = await heroNumber(page);
    await page.evaluate(() => { window.__rpc.refreshError = '测试用读取失败'; });
    await page.locator('#refreshBtn').click();
    await page.waitForTimeout(350);
    assert((await page.locator('#toast').innerText()).includes('刷新失败：测试用读取失败'), '应显示刷新失败提示');
    assert((await heroNumber(page)) === before, '刷新失败后应保留旧数据');
    assert((await page.locator('#refreshBtn').isEnabled()) === true, '失败后刷新按钮应恢复可用');
    await page.close();
  });

  await step('初次读取失败可重试，重试成功后正常挂载', async () => {
    const page = await newPage('initial-error');
    await mount(page, { initialError: '首次读取失败' });
    await page.waitForSelector('.tl-state-error', { timeout: 5000 });
    assert((await page.locator('.tl-state-error').innerText()).includes('首次读取失败'), '应显示首次失败原因');
    assert((await page.locator('.hero-total').count()) === 0, '失败时不应挂载旧仪表盘');
    await page.evaluate(() => { window.__rpc.initialError = null; });
    await page.locator('[data-action="retry-load"]').click();
    await waitReady(page);
    assert((await heroNumber(page)) === fmtInteger(sumSamples(samplesInRange(snapshot, { days: 30 })).total), '重试后的总量不正确');
    await page.close();
  });

  await step('空快照给出零用量与空状态，不抛错', async () => {
    const page = await newPage('empty');
    const empty = { ...snapshot, sessions: [], warnings: [] };
    await mount(page, { initial: empty });
    await page.waitForSelector('.hero-total');
    await page.waitForTimeout(500);
    assert((await heroNumber(page)) === '0', '空快照 Hero 应为 0');
    assert((await page.locator('.table-empty-row').count()) === 1, '空快照应显示空表格');
    assert((await page.locator('.table-empty').innerText()).includes('当前范围内暂无会话用量'), '空数据不应显示筛选无结果文案');
    assert((await page.locator('[data-action="clear-all-table"]').count()) === 0, '空数据不应提供无效的清除筛选按钮');
    assert((await page.locator('#modelPanel .empty-text').count()) === 1, '空快照应显示无模型用量提示');
    assert((await page.locator('.top-session').count()) === 0, '空快照不应有 Top 会话');
    await page.close();
  });

  await step('定价完整时详情抽屉给出可读费用拆分，CSV 导出真实数据', async () => {
    const page = await newPage('priced');
    await mount(page, { initial: priced });
    await waitReady(page);
    const notes = await kpiNotes(page);
    assert(notes[3] === '按模型单价估算', '完整定价时 KPI 提示不正确');
    await page.locator('#sessionSearch').fill('修复 Token 面板');
    await page.waitForTimeout(120);
    await page.locator('#sessionBody [data-session-open="session-alpha"]').click();
    await page.waitForTimeout(150);
    assert((await page.locator('#sessionDrawer .drawer-cost-row').count()) === 5, '费用拆分应有 4 项 + 合计');
    assert((await page.locator('#sessionDrawer .drawer-cost-row.total strong').innerText()).startsWith('¥'), '费用合计应显示人民币金额');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(120);
    const downloadPromise = page.waitForEvent('download', { timeout: 5000 });
    await page.locator('#exportBtn').click();
    const download = await downloadPromise;
    const archivePath = await download.path();
    const csv = fs.readFileSync(archivePath, 'utf8');
    assert(download.suggestedFilename().startsWith('token-lens-usage-30d-'), `CSV 文件名不正确：${download.suggestedFilename()}`);
    assert(csv.charCodeAt(0) === 0xFEFF, 'CSV 应带 UTF-8 BOM');
    assert(csv.includes('"账号"') && csv.includes('"模型"') && csv.includes('"估算费用(CNY)"') && csv.includes('"最近用量时间"'), 'CSV 应包含账号等新表头');
    const lines = csv.replace(/^\uFEFF/, '').split(/\r\n/);
    assert(lines.length === 2, `搜索过滤后应导出 1 个会话 + 表头，实际 ${lines.length} 行`);
    assert(lines[1].includes('"修复 Token 面板"') && lines[1].includes('"深') === false, 'CSV 内容应包含会话标题');
    assert(lines[1].includes('Z.AI') && lines[1].includes('DeepSeek API'), 'CSV 应导出该会话涉及的账号');
    await page.close();
  });

  await step('工作区、会话来源筛选与关联会话可用', async () => {
    const page = await newPage('workspace');
    await mount(page);
    await waitReady(page);
    const workspaceOptions = await page.locator('#workspaceSelect option').allInnerTexts();
    assert(workspaceOptions.includes('starpolaris') && workspaceOptions.includes('deepseek-harness'), '工作区选项应来自会话的 cwd');
    await page.locator('[data-workspace-expand]').first().click();
    await page.waitForTimeout(120);
    assert((await page.locator('.workspace-top-session').count()) > 0, '展开工作区应显示 Top 会话');
    await page.locator('#workspaceSelect').selectOption('/Users/demo/projects/deepseek-harness');
    await page.waitForTimeout(150);
    const rowTexts = await page.locator('#sessionBody tr[data-session-row]').allInnerTexts();
    assert(rowTexts.length > 0 && rowTexts.every((text) => text.includes('deepseek-harness')), '工作区筛选应只留下该工作区会话');
    await page.locator('#workspaceSelect').selectOption('all');
    await page.waitForTimeout(150);
    await page.locator('#sessionTypeSelect').selectOption('subagent');
    await page.waitForTimeout(150);
    let typeRows = await page.locator('#sessionBody tr[data-session-row]').allInnerTexts();
    assert(typeRows.length === 1 && typeRows[0].includes('分析缓存命中率'), `子代理筛选应只显示子代理会话，实际 ${typeRows.length} 行`);
    await page.locator('#sessionTypeSelect').selectOption('branch');
    await page.waitForTimeout(150);
    typeRows = await page.locator('#sessionBody tr[data-session-row]').allInnerTexts();
    assert(typeRows.length === 1 && typeRows[0].includes('旧模型会话'), '侧会话筛选应显示 side 会话');
    await page.locator('#sessionTypeSelect').selectOption('all');
    await page.locator('#sessionSearch').fill('修复 Token 面板');
    await page.waitForTimeout(120);
    await page.locator('#sessionBody [data-session-open="session-alpha"]').click();
    await page.waitForTimeout(160);
    const drawerText = await page.locator('#sessionDrawer').innerText();
    assert(drawerText.includes('deepseek-harness') && drawerText.includes('主会话'), '详情应显示工作区与会话来源');
    assert(drawerText.includes('分析缓存命中率'), '主会话详情应列出关联的子代理会话');
    await page.locator('#sessionDrawer .family-session[data-session-open="session-beta"]').click();
    await page.waitForTimeout(160);
    assert((await page.locator('#drawerTitle').innerText()) === '分析缓存命中率', '点击关联会话应打开对应详情');
    await page.keyboard.press('Escape');
    await page.close();
  });

  await step('自然月、自定义日期与日期校验可用', async () => {
    const page = await newPage('date-ranges');
    await mount(page, { initial: snapshot, rangeSnapshot: snapshot });
    await waitReady(page);
    const target = await page.evaluate(() => {
      const d = new Date();
      const p = new Date(d.getFullYear(), d.getMonth() - 1, 1);
      return { key: `${p.getFullYear()}-${String(p.getMonth() + 1).padStart(2, '0')}`, label: `${p.getFullYear()} 年 ${p.getMonth() + 1} 月` };
    });
    await page.locator('#rangePicker > summary').click();
    await page.locator('#monthInput').fill(target.key);
    await page.locator('[data-action="apply-month"]').click();
    await page.waitForFunction((label) => {
      const period = document.getElementById('host').shadowRoot.querySelector('.hero-period');
      return Boolean(period && period.textContent.includes(label));
    }, target.label);
    assert((await page.locator('#rangePicker').evaluate((el) => el.open)) === false, '自然月应用后应关闭日期面板');
    assert((await page.locator('#rangeGroup [data-range="30"]').getAttribute('aria-pressed')) === 'false', '自然月不应保留旧的 30 天按钮选中态');

    const dates = await page.evaluate(() => {
      const key = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
      const now = new Date();
      const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3);
      return { start: key(start), end: key(end) };
    });
    await page.locator('#rangePicker > summary').click();
    await page.locator('#rangeStartInput').fill(dates.start);
    await page.locator('#rangeEndInput').fill(dates.end);
    await page.locator('[data-action="apply-custom-range"]').click();
    await page.waitForFunction(() => {
      const period = document.getElementById('host').shadowRoot.querySelector('.hero-period');
      return Boolean(period && period.textContent.includes('所选日期'));
    });
    assert((await page.locator('.hero-period').innerText()).includes('所选日期'), '自定义日期应更新 Hero 周期说明');

    await page.locator('#rangePicker > summary').click();
    await page.locator('#rangeStartInput').fill(dates.end);
    await page.locator('#rangeEndInput').fill(dates.start);
    await page.locator('[data-action="apply-custom-range"]').click();
    await page.waitForFunction(() => {
      const error = document.getElementById('host').shadowRoot.querySelector('#rangePickerError');
      return Boolean(error && !error.hidden && error.textContent.includes('开始日期不能晚于结束日期'));
    });
    await page.keyboard.press('Escape');
    await page.locator('#rangeGroup [data-range="30"]').click();
    await page.waitForTimeout(150);
    assert((await page.locator('.hero-period').innerText()).includes('最近 30 天'), '预设时间范围仍可恢复');
    await page.close();
  });

  await step('预算、费用趋势、上期对比、热力图与设置保存可用', async () => {
    const page = await newPage('budget-and-settings');
    await mount(page, { initial: budgetSnapshot });
    await waitReady(page);
    assert((await page.locator('#budgetAlert').isVisible()) === true, '超出预算时应显示预算提醒');
    assert((await page.locator('#budgetAlert').innerText()).includes('预算已超出'), '预算提醒应说明已超出');
    assert((await page.locator('#budgetPanel .budget-row').count()) === 2, '预算面板应显示月度总预算与账号预算');
    assert((await page.locator('#budgetPanel .budget-row--over').count()) >= 1, '超出预算的行应有状态样式');
    const budgetText = await page.locator('#budgetPanel').innerText();
    assert(budgetText.includes('月末预测') && budgetText.includes('Z.AI 备用'), '预算面板应显示月末预测与账号别名');
    assert((await page.locator('#accountSelect').innerText()).includes('Z.AI 备用'), '账号别名应进入账号筛选');
    assert((await page.locator('#workspaceSelect').innerText()).includes('主线项目'), '工作区别名应进入工作区筛选');
    assert((await page.locator('.heat-cell').count()) === 168, '时段热力图应有 7×24 个格子');
    assert((await page.locator('.heatmap-advice').innerText()).length > 0, '时段面板应有说明');

    await page.locator('[data-trend-metric="cost"]').click();
    await page.waitForTimeout(150);
    assert((await page.locator('#trendTitle').innerText()) === '费用趋势', '费用趋势切换应更新图表标题');
    assert((await page.locator('#trendMeta').innerText()).includes('¥'), '费用趋势应使用人民币格式');
    await page.locator('[data-action="toggle-compare"]').click();
    await page.waitForTimeout(150);
    assert((await page.locator('#trendChart .compare-line').count()) === 1, '对比上期应绘制虚线');
    await page.locator('#trendChart .hit-area[data-index="29"]').dispatchEvent('pointerenter');
    await page.waitForTimeout(120);
    assert((await page.locator('#chartTooltip').innerText()).includes('上期合计'), 'tooltip 应显示上期合计');
    await page.locator('#chartWrap').dispatchEvent('pointerleave');

    await page.locator('#settingsBtn').click();
    await page.waitForSelector('#settingsDialog[open]');
    const initialSettings = JSON.parse(await page.locator('#settingsTextarea').inputValue());
    assert(initialSettings.budgets.monthly === 0.5 && initialSettings.aliases.accounts.zai === 'Z.AI 备用', '设置对话框应载入当前预算与别名');
    await page.locator('[data-action="fill-official-prices"]').click();
    const preset = JSON.parse(await page.locator('#settingsTextarea').inputValue());
    assert(preset.prices['glm-5.4'].currency === 'USD' && preset.prices['deepseek-flash'].offPeak, '官方参考价应包含美元与峰谷分时字段');
    assert(preset.budgets.monthly === 0.5, '填入官方价不应清除已有预算');
    await page.locator('[data-action="save-settings"]').click();
    await page.waitForFunction(() => !document.getElementById('host').shadowRoot.querySelector('#settingsDialog')?.open);
    const saved = await page.evaluate(() => window.__settingsCalls);
    assert(saved.length === 1 && saved[0].budgets.monthly === 0.5, '保存设置应发送完整设置对象');
    assert(saved[0].prices['deepseek-v4-pro'].offPeak.output === 13.5, '保存设置应带上分时价');
    await page.close();
  });

  await step('美元单价与 DeepSeek 分时价可用于费用估算', async () => {
    const page = await newPage('time-of-use');
    await mount(page, { initial: timeOfUseSnapshot });
    await waitReady(page);
    await page.locator('#sessionSearch').fill('旧模型会话');
    await page.waitForTimeout(120);
    await page.locator('#sessionBody [data-session-open="session-gamma"]').click();
    await page.waitForTimeout(160);
    const total = await page.locator('#sessionDrawer .drawer-cost-row.total strong').innerText();
    assert(total === '¥0.51', `12:00 空闲价 + USD 7.0 应约 ¥0.51，实际 ${total}`);
    assert((await page.locator('.heatmap-advice').innerText()).includes('空闲时段'), '配置分时价后热力图应给出空闲时段提示');
    await page.keyboard.press('Escape');
    await page.close();
  });

  await step('月报 Markdown/JSON 导出与自动刷新可用', async () => {
    const page = await newPage('reports');
    await mount(page, { initial: budgetSnapshot });
    await waitReady(page);
    const markdownPromise = page.waitForEvent('download', { timeout: 5000 });
    await page.locator('#reportMdBtn').click();
    const markdownDownload = await markdownPromise;
    const markdownPath = await markdownDownload.path();
    const markdown = fs.readFileSync(markdownPath, 'utf8');
    assert(markdownDownload.suggestedFilename().startsWith('token-lens-report-30d-'), 'Markdown 报告文件名应带时间范围');
    assert(markdown.includes('# Token Lens 使用报告') && markdown.includes('## 工作区') && markdown.includes('## 本月预算'), 'Markdown 报告应包含总览、工作区与预算');
    const jsonPromise = page.waitForEvent('download', { timeout: 5000 });
    await page.locator('#reportJsonBtn').click();
    const jsonDownload = await jsonPromise;
    const report = JSON.parse(fs.readFileSync(await jsonDownload.path(), 'utf8'));
    assert(report.schema === 'token-lens-report@1', 'JSON 报告应带 schema 标识');
    assert(report.workspaces.length > 0 && report.topSessions.length > 0, 'JSON 报告应包含工作区与 Top 会话');
    assert(report.budget && report.budget.rows.length === 2, 'JSON 报告应包含预算行');
    await page.close();

    const autoPage = await newPage('auto-refresh');
    await autoPage.evaluate(() => {
      const original = window.setInterval.bind(window);
      window.__intervals = [];
      window.setInterval = (fn, ms) => {
        const id = original(fn, ms);
        window.__intervals.push({ fn, ms, id });
        return id;
      };
    });
    await mount(autoPage);
    await waitReady(autoPage);
    await autoPage.locator('#autoRefreshSelect').selectOption('15');
    await autoPage.waitForTimeout(100);
    const before = await autoPage.evaluate(() => window.__calls.length);
    const scheduled = await autoPage.evaluate(() => {
      const item = window.__intervals.filter((entry) => entry.ms === 15000).at(-1);
      if (!item) return false;
      item.fn();
      return true;
    });
    assert(scheduled, '选择 15 秒应创建自动刷新定时器');
    await autoPage.waitForFunction((count) => window.__calls.length > count, before);
    const lastCall = await autoPage.evaluate(() => window.__calls.at(-1));
    assert(lastCall.refresh === true, '自动刷新应请求 refresh=true');
    await autoPage.locator('#autoRefreshSelect').selectOption('0');
    await autoPage.close();
  });

  await step('大 Token 数在 1042px 与窄容器下不裁切，数字自动缩放', async () => {
    const page = await newPage('numeric-overflow');
    await page.evaluate(() => { document.getElementById('host').style.width = '1042px'; });
    await mount(page, { initial: bigSnapshot });
    await waitReady(page);
    for (const width of [1042, 1360, 900, 600]) {
      await page.evaluate((nextWidth) => { document.getElementById('host').style.width = `${nextWidth}px`; }, width);
      await page.waitForTimeout(500);
      const issues = await layoutOverflowReport(page);
      assert(issues.length === 0, `${width}px 大数字布局溢出：${issues.slice(0, 4).join('；')}`);
    }

    await page.evaluate(() => { document.getElementById('host').style.width = '1042px'; });
    await page.waitForTimeout(450);
    await page.locator('#trendChart .hit-area[data-index="29"]').dispatchEvent('pointerenter');
    await page.waitForTimeout(150);
    const tooltipCheck = await page.evaluate(() => {
      const shadow = document.getElementById('host').shadowRoot;
      const wrap = shadow.querySelector('#chartWrap');
      const tip = shadow.querySelector('#chartTooltip');
      if (!wrap || !tip || tip.hidden) return { shown: false };
      return {
        shown: true,
        clipped: tip.scrollWidth > tip.clientWidth + 1,
        outside: tip.getBoundingClientRect().left < wrap.getBoundingClientRect().left - 1 || tip.getBoundingClientRect().right > wrap.getBoundingClientRect().right + 1,
      };
    });
    assert(tooltipCheck.shown, '大数字下趋势图 tooltip 应可显示');
    assert(!tooltipCheck.clipped && !tooltipCheck.outside, '大数字下趋势图 tooltip 溢出');
    await page.locator('#chartWrap').dispatchEvent('pointerleave');

    await page.locator('#sessionSearch').fill('旧模型会话');
    await page.waitForTimeout(120);
    await page.locator('#sessionBody [data-session-open="session-gamma"]').click();
    await page.waitForTimeout(180);
    const drawerIssues = await layoutOverflowReport(page);
    assert(drawerIssues.length === 0, `详情抽屉大数字溢出：${drawerIssues.slice(0, 4).join('；')}`);
    await page.keyboard.press('Escape');
    await page.close();

    const extreme = await newPage('numeric-extreme');
    await extreme.evaluate(() => { document.getElementById('host').style.width = '1042px'; });
    await mount(extreme, { initial: extremeSnapshot });
    await waitReady(extreme);
    const extremeIssues = await layoutOverflowReport(extreme);
    assert(extremeIssues.length === 0, `极端大数字布局溢出：${extremeIssues.slice(0, 4).join('；')}`);
    const shrunk = await extreme.evaluate(() => ({
      kpi: document.getElementById('host').shadowRoot.querySelector('.kpi-value')?.style.fontSize || '',
    }));
    assert(shrunk.kpi !== '', '极端大数字应触发 KPI 数字自动缩小');
    await extreme.close();
  });

  await step('同一容器在 980px 与 600px 下保持可用；窄容器按周聚合', async () => {
    const page = await newPage('responsive');
    await mount(page);
    await waitReady(page);
    const desc = () => page.locator('#trendChart desc').textContent();
    await page.evaluate(() => { document.getElementById('host').style.width = '980px'; });
    await page.waitForTimeout(500);
    const overflow980 = await page.evaluate(() => {
      const shadow = document.getElementById('host').shadowRoot;
      const shell = shadow.querySelector('#pageShell');
      return shell.scrollWidth - shell.clientWidth;
    });
    assert(overflow980 <= 1, `980px 容器下出现横向溢出 ${overflow980}px`);
    assert((await desc()).includes('按日'), '980px 容器仍应按日聚合');
    assert((await page.locator('#sortSelect').isVisible()) === true, '卡片模式应提供可见的排序控件');
    await page.locator('#sortSelect').selectOption('total');
    await page.waitForTimeout(150);
    assert((await page.locator('#sessionBody tr[data-session-row]').first().getAttribute('data-session-row')) === 'session-gamma', '卡片模式按总量排序未生效');
    assert((await page.locator('#tableLive').innerText()).includes('按总量降序'), '表格结果应通过 aria-live 报告');
    assert((await page.locator('#sortDirBtn').getAttribute('aria-label')).includes('当前降序'), '排序方向按钮应说明当前方向');
    await page.locator('#sortDirBtn').click();
    await page.waitForTimeout(120);
    assert((await page.locator('#sortDirBtn').getAttribute('aria-label')).includes('当前升序'), '排序方向按钮应可切换为升序');
    await page.evaluate(() => { document.getElementById('host').style.width = '600px'; });
    await page.waitForTimeout(600);
    assert((await desc()).includes('按周'), '600px 窄容器下 30 天应按周聚合');
    await page.close();
  });

  await step('较长范围按需原地加载（可取消），失败时保留并恢复旧视图', async () => {
    const small = windowedSnapshot(snapshot, 65);
    const page = await newPage('lazy-range');
    await mount(page, { initial: small, rangeSnapshot: snapshot, rangeDelay: 250 });
    await waitReady(page);
    assert((await heroNumber(page)) === fmtInteger(sumSamples(samplesInRange(small, { days: 30 })).total), '65 天窗口的初始 30 天视图不正确');
    await page.locator('#rangeGroup [data-range="90"]').click();
    await page.waitForSelector('#rangeOverlay:not([hidden])');
    assert((await page.locator('#rangeOverlayText').innerText()).includes('最近 90 天'), '切换 90 天时应显示该范围的加载提示');
    assert((await page.locator('.hero-number').innerText()) === fmtInteger(sumSamples(samplesInRange(small, { days: 30 })).total), '加载期间应保留当前 30 天视图');
    const total90 = fmtInteger(sumSamples(samplesInRange(snapshot, { days: 90 })).total);
    await page.waitForFunction(({ expected }) => {
      const shadow = document.getElementById('host').shadowRoot;
      return shadow.querySelector('#rangeOverlay')?.hidden === true && shadow.querySelector('.hero-number')?.textContent === expected;
    }, { expected: total90 }, { timeout: 10_000 });
    await page.waitForTimeout(900);
    assert((await heroNumber(page)) === total90, '按需加载后的 90 天总量不正确');
    let calls = await page.evaluate(() => window.__calls.map((call) => `${call.refresh}:${call.windowDays}`));
    assert(calls.join(',') === 'false:65,false:185', `应按需请求 rangeDays=90，实际 ${calls.join(',')}`);
    const focused90 = await page.evaluate(() => document.getElementById('host').shadowRoot.activeElement?.getAttribute('data-range'));
    assert(focused90 === '90', `90 天加载成功后焦点应留在 90 天按钮，实际 ${focused90}`);
    await page.locator('#rangeGroup [data-range="30"]').click();
    await page.waitForTimeout(150);
    assert((await heroNumber(page)) === fmtInteger(sumSamples(samplesInRange(snapshot, { days: 30 })).total), '回到 30 天时使用了错误数据');
    await page.locator('#rangeGroup [data-range="90"]').click();
    await page.waitForTimeout(200);
    calls = await page.evaluate(() => window.__calls.map((call) => `${call.refresh}:${call.windowDays}`));
    assert(calls.length === 2, '已加载 185 天窗口后再次切到 90 天不应重复请求');
    await page.close();

    const failedPage = await newPage('lazy-range-failure');
    await mount(failedPage, { initial: small, rangeError: '90 天读取失败' });
    await waitReady(failedPage);
    const before = await heroNumber(failedPage);
    await failedPage.locator('#rangeGroup [data-range="90"]').click();
    await failedPage.waitForTimeout(350);
    assert((await failedPage.locator('#toast').innerText()).includes('无法加载最近 90 天用量：90 天读取失败'), '按需读取失败应显示明确提示');
    assert((await heroNumber(failedPage)) === before, '按需读取失败后应保留原 30 天视图');
    assert((await failedPage.locator('#rangeGroup [data-range="30"]').getAttribute('aria-pressed')) === 'true', '失败后 30 天按钮应保持选中');
    assert((await failedPage.locator('#rangeOverlay').getAttribute('hidden')) !== null, '失败后加载遮罩应隐藏');
    assert((await failedPage.locator('.tl-state').count()) === 0, '失败后不应退回全屏加载状态');
    const failedFocus = await failedPage.evaluate(() => document.getElementById('host').shadowRoot.activeElement?.getAttribute('data-range'));
    assert(failedFocus === '90', '失败后应把焦点还给 90 天按钮');
    await failedPage.close();

    const cancelPage = await newPage('lazy-range-cancel');
    await mount(cancelPage, { initial: small, rangeSnapshot: snapshot, rangeDelay: 1500 });
    await waitReady(cancelPage);
    await cancelPage.locator('#rangeGroup [data-range="90"]').click();
    await cancelPage.waitForSelector('#rangeOverlay:not([hidden])');
    await cancelPage.locator('[data-action="cancel-range-load"]').click();
    await cancelPage.waitForFunction(() => document.getElementById('host').shadowRoot.querySelector('#rangeOverlay')?.hidden === true);
    await cancelPage.waitForTimeout(150);
    assert((await heroNumber(cancelPage)) === fmtInteger(sumSamples(samplesInRange(small, { days: 30 })).total), '取消加载后应保留原 30 天视图');
    assert((await cancelPage.locator('#rangeGroup [data-range="30"]').getAttribute('aria-pressed')) === 'true', '取消加载后范围选择应保持 30 天');
    const cancelCalls = await cancelPage.evaluate(() => window.__calls.map((call) => `${call.refresh}:${call.windowDays}`));
    assert(cancelCalls.join(',') === 'false:65,false:185', `取消应只中止 90 天请求，实际 ${cancelCalls.join(',')}`);
    assert((await cancelPage.evaluate(() => document.getElementById('host').shadowRoot.activeElement?.getAttribute('data-range'))) === '90', '取消后焦点应回到 90 天按钮');
    await cancelPage.close();
  });

  await step('读取部分失败时给出可见警告，零警告时不显示', async () => {
    const page = await newPage('warnings');
    const withWarnings = {
      ...snapshot,
      warnings: [
        { code: 'session-read-failed', sessionId: 'a', message: 'unreadable' },
        { code: 'session-read-failed', sessionId: 'b', message: 'unreadable' },
      ],
    };
    await mount(page, { initial: withWarnings });
    await waitReady(page);
    const warning = page.locator('#dataWarning');
    assert((await warning.isVisible()) === true, 'warnings > 0 应显示可见警告');
    assert((await warning.innerText()).includes('有 2 个会话未能读取'), '警告应说明读取失败会话数量');
    await page.close();
    const clean = await newPage('warnings-clean');
    await mount(clean);
    await waitReady(clean);
    assert((await clean.locator('#dataWarning').isHidden()) === true, '零警告时不应显示警告条');
    await clean.close();
  });

  await step('整个流程无 console error 或未捕获页面异常', async () => {
    assert(consoleErrors.length === 0, `发现控制台错误：\n${consoleErrors.join('\n')}`);
  });
} catch (error) {
  failed += 1;
  report.push({ name: '验证脚本执行', ok: false, error: error.stack || String(error) });
  console.error(error);
} finally {
  await browser.close();
  fs.writeFileSync(path.join(here, 'client-verify-report.json'), JSON.stringify({
    checkedAt: new Date().toISOString(),
    checks: report,
    consoleErrors,
  }, null, 2));
}

function cacheReadRatio(usage) {
  const input = usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
  return input > 0 ? usage.cacheReadTokens / input : 0;
}

if (failed > 0) {
  console.error(`\n${failed} client check(s) failed; ${report.length - failed} passed.`);
  process.exit(1);
}
console.log(`\nAll ${report.length} client checks passed.`);
