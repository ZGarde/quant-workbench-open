# 与策略工作台协作

在本独立项目目录中工作。先确认用户的股票池、信号日期、成交时点、费用和资金。用中文解释规则，在数据覆盖和策略表达能力内给出可执行版本。

## 交付方案

方案为 UTF-8 JSON。保存到本目录 `strategy-proposal.json` 后，本机用户可在「AI 策略协作」点击读取；也可手工导入。默认的四个字段如下。

```json
{"cash":100000,"lookback":20,"topN":5,"intervalWeeks":1}
```

`cash` 是 1,000 至 10,000,000 的整数元，`lookback` 为 5 至 60 个交易日，`topN` 为 1 至 8，`intervalWeeks` 为 1 至 4 周。信号使用收盘信息，下一周首个可用交易日开盘调仓。在一条已有策略上修改时保留其余参数。股票回测支持主板整手的长期持仓组合。需要未实现的品种、交易规则或信息源时，说明具体限制，让用户决定是否开发扩展。

自定义策略可以增加 `rule`。其 `score` 是指标，`direction` 为 `asc` 或 `desc`，`filters` 依次筛选。每个指标写成 `{"metric":"maGapPct","days":20}`。支持区间涨跌幅 `returnPct`、收盘相对均线的百分比偏离 `maGapPct`、日涨跌幅的样本标准差 `volatilityPct`，窗口为 2 至 120 天。筛选条件以百分点为单位，可选 >、>=、<、<=。自定义策略的指标窗口由 rule 单独管理。看 [低波动示例](examples/low-volatility.json)。合格股票不足目标数量时保留剩余现金。

## 执行和核验

- 可使用 MCP 工具 `get_strategy_guide`、`check_strategy`、`run_backtest`。后两者使用 `strategy` 对象，并可传 `costs`。运行工具还接受可选的 `feed` 文件名以及 `range`，如 `{"start":"2025-01-03","end":"2025-12-31"}`。省略行情源则使用合成样本。
- 费用对象示例为 `{"commissionBps":3,"minCommission":5,"transferBps":0.1,"stampBps":5,"slippageBps":5}`。`minCommission` 单位元，其他字段是基点。输入 0 表示这一项为零。
- 无 MCP 客户端时可用 `node agent.cjs --run strategy-proposal.json [costs.json] [feed.csv]`，其中 CSV 必须位于独立项目的 feeds 目录。Windows 发行包可直接使用 `runtime/node.exe` 替代 node。
- 报告中心可读取实际执行后返回的编号、行情及引擎摘要、费用和成交。向用户明确哪些规则成功实现、使用哪套行情、何时成交、是否已运行。仅写入 JSON 时，状态是“提案已生成”。
- 超过声明式规则的需求可以在这个开源项目内扩展 `strategy-kit.js` 与引擎，补充测试并验证时序与旧策略兼容。保留用户原有策略、运行结果和账户。
