# 在本机开发量化策略

这个文件夹是用户的策略项目。先阅读本次 requests 目录里指定的任务和工作区根目录的 connection.json。连接文件记录当前运行的软件地址。数据源令牌由用户在软件中设置。程序只需要访问本机 API 和本目录。用户的账户、行情库和服务商凭据无需发送给模型。

## 写策略

在此目录新建易区分的策略 ID。策略文件名与 ID 一致。已有示例 example-momentum.json，可复制为新的策略文件。支持 momentum、reversal、low_volatility、trend 和自定义 Python 信号。例如保存 my-rule.json：

```json
{"id":"my-rule","name":"自定义趋势","signal":{"kind":"python","file":"my-rule.py"},"top_n":3,"rebalance_sessions":5}
```

同目录的 my-rule.py 示例：

```python
def score(history):
    ordered = history.sort_values(["symbol", "date"])
    recent = ordered.groupby("symbol").tail(5)
    return {symbol: bars.close.iloc[-1] / bars.close.iloc[0] - 1
            for symbol, bars in recent.groupby("symbol") if len(bars) == 5}
```

history 包含截至决策日的数据。先核对标的、日期、停牌与缺口。自定义 Python 在用户电脑上执行，请让用户在设置中启用受信任的本地策略。不要自动修改此设置。

## 验证与交付

通过 connection.json 中的 base_url 访问接口。GET /api/research/strategies 查看已登记策略。用 POST /api/research/backtests 执行回测，传入 strategy_id、start、end、initial_cash、commission_bps、minimum_commission、slippage_bps、stamp_bps、transfer_bps、execution_mode。每 1 bp 为万分之一。把费用、复权和成交假设写明。若数据覆盖不足，向用户说明并记录阻塞。

保存 POST 返回的报告 id，再用 GET /api/research/reports/{id} 核对报告、收益、回撤与交易明细。向 POST /api/workbench/codex/deliveries 提交 JSON 字段 request_id、title、summary、strategy_id、report_id、blockers（字符串列表）。report_id 必须是这次实际运行返回的 id。若没有跑过回测，省略 report_id，保留阻塞原因。用于修复任务时可省略 strategy_id。如使用其他开发平台也沿用相同接口。仅在用户要求的范围内修改文件，不覆盖用户原策略。

## 分钟策略与修复项目

需要分钟策略时在清单内写 "timeframe":"minute"，signal 使用 kind:"python"、file 和 lookback。score(history) 只能看到已到达的历史分钟；返回 None 保持当前目标，返回空字典表示目标现金。分钟条的时间标签、信号可见时点与保守执行报价分别记录，仅读取已完成的分钟。报告与交付沿用相同的服务接口。具体可用的数据列和成交约束以安装版本中 research_rules.py 和 engine_minute.py 为准。

如果任务是排查软件问题，本次交接会打开可编辑的独立源码目录。可将代码文件和测试报告登记到交付，向交付接口附加 files 数组，例如 [{"root":"development","path":"workbench/market.py","label":"修改后的行情模块"}]。策略项目中的独立验证资料放在 artifacts 子目录，用 root:"artifacts" 登记。可以通过 thread_id 填入当前平台提供的真实 Codex 会话 UUID，继续讨论时即可回到该会话。
