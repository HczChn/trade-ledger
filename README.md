# TradeLedger · 外贸收付款台账

给外贸小公司用的收付款台账 / 迷你 ERP：按项目记收付款、跟进应收应付、看结汇与盈亏。不用服务器，不用数据库软件，一个 Cloudflare 账号就能跑起来，全免费额度内够用。

![TradeLedger 宣传图](promo.webp)

> 图上所有客户名、金额均为虚构的演示数据，与任何真实业务无关。

## 功能

- **工作台**：收款 / 付款 / 待收款 / 待付款四张卡片、本位币结余、待收付总览、到期提醒（7 天内到期与已逾期）、项目列表、快捷记账。
- **资金流水**：流水明细、收付款时间线、成本明细、回收站、客户汇总、缺凭证、结汇记录；粘贴导入、PayPal 对账单导入、CSV 导出。
- **报表分析**：项目收支汇总、项目盈亏、收款统计（月度柱状图：12 根彩虹柱 + 累计折线 + 年总数徽章；按季度 / 按年 / 按客户国家 / 按产品名称，带自动总结）、应收账龄分析、汇率损益（参考口径）、客户汇总、结汇记录。
- **档案与备份**：项目档案管理、缺凭证、回收站、完整备份 / 导入备份、自动快照备份（每次保存自动快照，保留最近 30 份，含凭证原件）、改动记录。
- **结汇管理**：美元收款分待结汇 / 已结汇 / 不结汇（持有）三种状态；已结汇按实际结汇价折算，同笔汇款多笔分摊；手续费与汇率自动算出。
- **登录**：Google 账号登录，只允许配置的一个邮箱进入；登录凭证只存在浏览器本地，刷新后自动保持登录。

## 部署步骤

需要：一个 Cloudflare 账号（免费版即可）、一个 Google Cloud 项目（免费）、Node.js 与 Wrangler。

```bash
git clone https://github.com/HczChn/trade-ledger.git
cd trade-ledger
npm install -g wrangler
```

### 1. 建 D1 数据库并建表

```bash
wrangler d1 create trade-ledger
# 把返回的 database_id 填进 wrangler.toml
wrangler d1 execute trade-ledger --file=schema.sql
```

### 2. 创建 Google OAuth 客户端

Google Cloud 控制台 → APIs & Services → Credentials → 创建“Web application”类型 OAuth 客户端：

- Authorized JavaScript origins：填你的 Pages 域名，例如 `https://trade-ledger.pages.dev`（部署后换成你自己的域名）。
- 记下 Client ID。

### 3. 填配置

- `wrangler.toml`：填 `database_id`、`GOOGLE_CLIENT_ID`（上一步的 Client ID）、`ALLOWED_EMAIL`（只允许登录的邮箱，例如 `you@example.com`）。
- `index.html` 顶部：填 `CONFIG.googleClientId`，须与 `GOOGLE_CLIENT_ID` 一致。

两个地方都要填，缺一不可；`GOOGLE_CLIENT_ID` 或 `ALLOWED_EMAIL` 未配置时，所有登录都会被拒绝，Worker 日志里会说明原因。

### 4. 部署

```bash
wrangler pages deploy . --project-name trade-ledger
```

部署完成后打开分配的 `https://trade-ledger.pages.dev` 域名（或绑定的自定义域名），用 `ALLOWED_EMAIL` 的 Google 账号登录即可。首次登录后账本为空，先新建项目，再记流水。

环境变量也可以在 Cloudflare 控制台（Pages 项目 → Settings → Environment variables）里设置，会覆盖 `wrangler.toml` 里的 `[vars]`。

## 数据口径

- **本位币（CNY）口径**：已结汇美元按实际结汇人民币计入，每笔汇款只计一次；待结汇与持有未结汇（不结汇）的美元不折算进结余，单独列示；美元付款不折算。
- **待收款** = 订单总额 − 累计已收（同币种）；**待付款** = 采购总额 − 累计已付（同币种）。订单 / 采购总额留空表示不跟踪。
- **参考汇率**：未结汇美元的参考折算用 Frankfurter 免费接口（`api.frankfurter.dev`，无需 key），页面上注明“含参考折算”与汇率日期；拉取失败时不折算、不编造。
- **汇率损益**：参考口径，不计入账面结余。已实现差异 = 实际结汇人民币 − 按收款当日参考汇率折算的人民币；未实现浮动 = 当前参考价折算 − 收款当日参考价折算。历史汇率取不到的显示“—”。
- **应收账龄**：待结汇美元按收款日期到今天分档（0–30 / 31–60 / 61–90 / 90 天以上）；持有未结汇不计入账龄；待收款没有约定到期日，不编账龄。
- **银行手续费**：只自动算出（汇款总额 − 实际到账），不单独记一笔账，避免重复计算。

## 本地测试

```bash
node --test tests/worker.test.mjs
node tests/pw/frontend.test.mjs   # 需要 Playwright，见 tests/pw/package.json
```

测试用的是合成演示数据，不含任何真实客户与真实金额。后端测试 11 个用例，前端测试 303 项检查（含月度图 21 项）。

## 协议

MIT License，见 [LICENSE](LICENSE)。
