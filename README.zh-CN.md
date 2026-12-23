# Token Lens · DSH Token 用量观测

> **Token Lens 是 DeepSeek Harness 的原生 Token 用量仪表盘，统计你本机会话里真实发生的 Token 消耗。**
> 把本机 DSH 会话日志里真实的 Token 用量变成一张可读、可筛选、可下钻的仪表盘。

[English](README.md) | **简体中文**

[![License: MIT](https://img.shields.io/badge/license-MIT-3BA08E.svg)](LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.3.0--rc.3-blue.svg)](https://github.com/deepseek-ai/deepseek-harness)

![Token Lens 浅色主题预览（示例数据）](docs/screenshots/token-lens-light.png)

<details>
<summary>深色主题预览</summary>

![Token Lens 深色主题预览（示例数据）](docs/screenshots/token-lens-dark.png)

</details>

> 预览图是用本仓库 `src/client` 填入示例数据与示例单价后渲染的，不是真实 DSH 窗口截图；安装到 DSH 后，界面由宿主原生主题、侧边栏和主面板槽位承载。

## 为什么是 Token Lens

DSH 自带的用量视图能告诉你当前会话用了多少；Token Lens 想回答的是更长时间尺度的问题：**最近 30/90 天，哪些工作区、会话、模型、来源、时间和 Token 类型吃掉了最多的量？** 所有数字都来自本机 DSH 的真实会话日志，没有演示数据，也没有内置虚构价格。

- **入口**：安装后，DSH 左侧栏出现「Token 用量」（英文界面：Token usage），点击打开完整仪表盘。
- **时间范围**：7 / 30 / 90 天、自然月，或自定义起止日期（185 天数据窗口内，自定义最长 90 天）；统一与前一个等长周期比较。
- **整页筛选**：账号、模型、工作区、会话来源（主会话 / 子代理 / 侧会话与回滚）可组合，筛选同样作用于会话详情抽屉。
- **Hero 总览**：总 Token、较前一个等长周期、日均、单日峰值、有用量会话数，以及可悬停或键盘读数的「消耗节奏」折线。
- **KPI 与本月预算**：输入 Token、输出 Token、缓存命中率、估算费用；可选自然月总预算与按账号预算，显示已用/剩余、月末预测，并在 80% / 100% 时提醒。
- **趋势**：堆叠 / 累计切换、Token / 费用指标切换、可选上期虚线对比、图例显隐、键盘遍历和点击日期柱筛会话表。日期柱筛选**只**影响表格，不会改掉上方总量。
- **用量构成**：未缓存输入、缓存读取、缓存写入、输出的环图，可聚焦某一类型。
- **账号（provider 路由）**：账号筛选与按账号汇总；同一模型通过不同 provider 路由调用会分开统计；模型行、表格、CSV 和详情都显示账号，跨账号会话用 `+N` 标注。
- **工作区与会话来源**：按会话记录的工作目录（`cwd`）汇总、排行工作区，可展开查看各工作区 Top 会话；按 DSH `origin` 区分主会话、子代理与侧会话/回滚；详情抽屉显示工作区、来源、父会话和可点击的子代理关联会话。
- **模型用量**：Token / 费用视角切换、按账号汇总的胶囊按钮、带账号标签的模型行；点击模型或账号聚焦整页。
- **使用时段**：当前筛选下的星期 × 小时热力图与 Top 时段；配置 DeepSeek 分时价后，显示空闲时段 Token 占比和相对全高峰价的估算节省。
- **会话表与报告**：搜索（标题、ID、模型、账号、工作区、来源）、排序、分页、带工作区/来源列的 CSV、Markdown 月报、JSON 报告，以及可选 15 / 30 / 60 秒自动刷新。
- **会话详情**：逐轮用量图（附可展开数据表）、构成、统计、费用拆分和关联会话树；长会话展示最近 16 轮并标出总轮数。
- **页面内设置**：设置对话框可编辑模型单价、`usdToCny`、预算、账号别名与工作区别名；可一键填入带日期的官方参考价，校验 JSON 后通过 DSH config editor 保存。
- **可访问性**：语义化标题、键盘操作、焦点陷阱/归还、抽屉背景 `inert`、`aria-live` 表格结果提示、可展开的逐轮数据表；支持 `prefers-reduced-motion`。
- **原生主题**：所有样式消费 DSH `--dsw-*` 变量并跟随宿主的明暗主题；强调绿色统一为 `#3BA08E`，用于图表和标记。页面运行在 Shadow DOM 中，不使用 iframe，也不会把样式泄漏到宿主。
- **所有 Token 数字都是带千分位逗号的完整整数**（例如 `9,534,330`），不使用 K/M/B；金额为人民币两位小数。长数字会在卡片、标题或坐标轴内自动缩放，避免被裁切；整体版式适配 DSH 主面板，保持紧凑。

## 安装

要求：**DSH 0.3.0-rc.3**（`engines.dsh: ^0.3.0-rc.3`）。Token Lens 以 Git 仓库形式分发，不依赖 npm 发布。

### 方式 A：从 GitHub 安装（推荐）

在 DSH 的 **插件管理页 → Add plugin** 中填入 Git 地址：

```text
github:sxfang32/dsh-plugin
```

或者在终端使用 DSH CLI（`desktop` 是 Desktop 应用 profile，Web 安装常见的是 `web`）：

```bash
dsh plugin --profile desktop add github:sxfang32/dsh-plugin
```

安装后请确认 `token-lens` 插件处于启用状态；侧边栏出现「Token 用量」即可使用。如果 DSH 客户端尚未刷新，重新打开或刷新 DSH 窗口。

### 方式 B：本地源码安装

```bash
git clone https://github.com/sxfang32/dsh-plugin.git
dsh plugin --profile desktop add /absolute/path/to/dsh-plugin
```

### 更新与移除

```bash
# 查看已安装 bundle / 插件状态
dsh plugin --profile desktop list
```

更新 Git 安装时，建议在 Git 地址后固定完整 commit：

```text
github:sxfang32/dsh-plugin#<40-char-commit>
```

卸载插件会移除侧边栏入口，不会删除你的 DSH 会话日志。如果之前配置过模型单价覆盖，请按 DSH 的配置方式清理。

## 数据是怎么来的

Host 入口是 `index.js`，纯聚合逻辑在 `src/host/usage.js`。只通过 DSH 已公开的服务读取本机数据：

1. `ctx.sessionController.list({}, signal)` 获取当前可见会话摘要；跳过 `blank` 会话，以及摘要已明确为零用量的会话。
2. 对候选会话调用 `ctx.sessionQuery.observeSession(id, { projectionMode: 'none' })`；读取事件后**立即**折叠成用量样本并释放 observation；最多 5 个并发。
3. 折叠规则与 DSH `tokenUsage` 投影一致：
   - 用量样本来自 `assistant/attempt`、`assistant/message` 事件；`assistant/message.data.usage` 优先，否则取 `stream` 中最后一个 `usage` chunk。
   - 同一 `turn/step` 的新样本替换旧样本；`llm/retry-started` 命中当前 `turn/step` 时关闭替换槽，所以重试样本会累加而不是替换。
   - 模型归属优先 `assistant/message.message.source` 的 provider/model，否则取最近一次 `request/header`。
4. 每个样本按**事件时间**映射到浏览器本地时区的自然日，不按会话创建日期归并；会话标题取最新 `session/title` 事件。
5. 数据窗口按需加载：覆盖所选范围、前一个等长周期、配置预算时的本月起点，再加少量时区边界余量（最多最近 185 天）。

字段口径：

- 输入 Token = 未缓存输入 + 缓存读取 + 缓存写入
- 输出 Token = 输出
- 总量 = 输入 + 输出
- 缓存命中率 = 缓存读取 / 输入 Token
- 轮次 = 当前范围与模型筛选下，有结算用量的不同 `turn` 数（缺失 `turn` 时退回 `step`）

### 加载方式与边界

- 默认 30 天视图只读取最近 65 天内有更新的会话；切换到更大范围时在页面内原地加载（可取消，失败保留原视图）。
- 快照按数据窗口缓存 20 秒；如果已有更宽窗口则直接复用。刷新按钮会强制重读当前范围。
- 不会长期保留完整原始日志；读取时立即折叠。
- 某个会话读取失败会记录为 warning，页面显示可见提醒（统计可能不完整），其余会话照常显示。
- “今天”是未走完的本地自然日；日均按整个范围天数计算，因此当天视图的日均通常偏低。
- 只统计当前可见会话；子代理/侧会话若在可见列表中，其用量会计入，且每个样本只计一次。模型筛选下，跨模型会话只累计所选模型的样本。
- **账号**是指会话事件中记录的 provider 路由（`provider` 字段）。DSH 不记录一次调用实际使用了哪把原始 API key，因此不同 provider 路由（例如 `deepseek-official` 与 `zai`）可以分开，而同一路由下轮换多把 key 无法区分。显示名优先使用 DSH 的 provider 列表（如 DeepSeek API、Z.AI），并为常见 provider 提供回退别名。

## 隐私与安全

- 页面**不访问网络**，不上传会话内容；全部聚合在本机完成。
- Host 的 `connection.rpc.handle('/token-lens', …)` 仅接受 `peer.principal.kind === 'owner'`；其他调用方会收到 `token-lens/forbidden`。
- 会话和事件只读；Token Lens 不会重命名、删除或发送会话。只有你在设置对话框里明确点击保存时，才会通过 DSH config editor 写入 Token Lens 自己的配置。
- 页面数据只包含会话标题、时间戳、模型/提供方标识和用量桶——不包含消息正文。
- 页面运行在 Shadow DOM 中，生命周期由 React slot 组件管理；卸载时会取消请求、移除观察者并清空资源。

## 可选：配置模型单价

**默认不启用费用估算**，没有内置“演示单价”。未配置时费用 KPI 显示 `—`，模型面板的“费用”视角禁用，详情抽屉说明费用未配置。配置后会显示估算费用、缓存节省、模型费用视角和逐项费用拆分。

单价单位为 **人民币 / 每百万 tokens**；键可以是裸模型 id 或 `provider/model`（后者优先）。在当前 DSH 中，可通过 profile 的 `cordis.patch.yml` 覆盖 bundle 行 `token-lens` 的配置（不同 DSH 版本的配置界面可能不同）：

```yaml
# 示例：不是内置价格；使用前请核对当前官方价
# 示例：不是内置价格；使用前请核对当前官方价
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

**支持固定价、峰谷分时价与美元换算。** 每个模型通常每个 Token 桶一个价；价格条目还可以设置 `currency: "USD"`（按 `usdToCny` 换算）以及 `offPeak` 价表。存在 `offPeak` 时，按 DeepSeek 的北京时间时段：工作日 09:00–12:00、14:00–18:00 为高峰，其余为空闲；未计法定节假日，因此仍是估算。[docs/pricing.example.yml](docs/pricing.example.yml) 是按 2026-12-18 官方公开价整理的日期化示例（DeepSeek 高峰+空闲价；Z.AI 美元价、`usdToCny: 6.706`）。设置对话框的「填入官方参考价」会载入同一份带日期的预设，保存前仍请核对当前官方价和自己的套餐。预算按人民币自然月；账号、工作区别名只影响显示。这些字段都放在同一个 `token-lens` 配置里，也可以在设置对话框中编辑。

- 四个字段必须同时存在且为非负数；缺失或非法的模型视为未定价。
- 部分模型定价时费用 KPI 标注“部分模型未配置单价”，只累加已定价样本；未定价模型显示 `—`，不会显示成 `¥0.00`。
- 详情中若会话包含未定价样本，会明确说明费用不完整。
- 费用只基于上述 Token 桶与配置的单价，不包含订阅、最低消费、折扣，也不会拉取实时汇率；实际账单以供应商为准。

## 开发

运行时文件：

- `index.js`：Host 入口，注册用量 RPC
- `src/host/usage.js`：纯函数聚合（可单独测试）
- `src/client/{template.html,styles.css,app.js,entry.js}`：Client 源
- `client.js`：由 `scripts/build-client.mjs` 生成的单文件 Client bundle
- `locale/{zh,en}.json`、`icon.svg`：插件管理器展示元数据

```bash
npm install            # 安装测试用 playwright-core
npm run build          # 重新生成 client.js
npm test               # Host 聚合与 RPC 单元测试（21 项）
npm run test:ui        # 组件级交互检查（26 项，需要本机 Chrome）
node --check index.js && node --check client.js
```

`tests/verify-client.mjs` 使用无头 Chrome 在 Shadow DOM 挂载环境中直接跑 `src/client/app.js`，以模拟 RPC + 示例快照检查加载/重试、真实数据聚合、筛选、图表、表格、抽屉、定价、工作区、会话来源、预算、分时费用、CSV/报告导出、主题、按需加载与容器响应式；它使用 `tests/fixtures/dsh-theme` 中的 DSH 原生主题变量作为测试夹具，**不是**在安装后的 DSH 中进行的端到端 UI 验证。`tests/*.test.mjs` 覆盖 Host 折叠、模型归属、窗口、按范围加载、owner 权限检查、缓存、设置编辑和错误。

本仓库不存放真实用户会话数据；测试使用合成 fixture。

## 已知限制

- 当前版本已经通过 Host 单元测试、Client 组件检查和本地预览验证；如果你发现真实 DSH 窗口中的布局或交互问题，欢迎提 Issue 或 PR。
- 90 天视图首次读取需要扫描最近 185 天有更新的会话；在历史很多的本地环境里可能需要十余秒（当前版本没有持久化按会话明细索引）。30 天视图通常只需约 0.3 秒（取决于硬件与语料）。
- 最大数据窗口 185 天，界面最大范围 90 天；更早历史不显示。
- 页面文案目前以中文为主；侧边栏标签与插件元数据提供中英文。
- 费用是可选、用户配置的估算，不是账单。
- 账号按 provider 路由区分；同一 provider 路由下使用多把 API key，或在 DSH 之外产生的用量，无法区分。
- 没有 `usage` 事件的旧日志不会凭空估算。
- 面向 DSH `0.3.0-rc.3`；DSH 升级后需按 `engines.dsh` 重新检查兼容性。

## License

[MIT](LICENSE) © 2026 sxfang32

Token Lens 是社区项目，不是 DeepSeek 官方产品。
