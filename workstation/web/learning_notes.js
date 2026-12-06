export const notes = {
  "run_desktop.py": {purpose:"桌面程序先启动本机服务，再连接已确认归属的端口。", steps:[
    ["def main():","启动入口","读取独立的用户目录并绑定本机端口。","让每位用户的策略、账户和密钥保存在自己的电脑上。","从桌面打开程序。",5]
  ]},
  "workbench.collab.py": {purpose:"将自然语言要求交给用户选择的开发工具，并核对策略交付。", steps:[
    ["def register(app, state):","协作接口","注册本机协作请求、交付和回执接口。","交付状态来自已保存的代码和真实运行报告。","完成策略开发后查看顶部的开发交付。",4]
  ]}
  ,
  "workbench.research_rules.py": {purpose:"先校验清单，再用可见数据计算信号。",steps:[
    ["def validate_rule(data):","检查策略清单","核对策略 ID、信号类型、观察窗口和持股数。","策略库和回测共同使用这些约束。","把一条规则另存为新策略时，先核对 ID 和股票池。",8]
  ]},
  "workbench.engine_minute.py": {purpose:"检查分钟条可见后能否模拟成交。",steps:[
    ["def execution(row, side, cfg, prefix=''):","检验分钟成交条件","买入和卖出都要读取实际 OHLC 与成交量额。","分钟内最优报价和排队顺序无法仅靠 K 线还原。","当下一根分钟缺失时，检查成交表中是否正确跳过。",10]
  ]},
  "workbench.research.py": {purpose:"追踪策略配置如何随每次报告保存。",steps:[
    ["def backtest(state, data):","开始回测","读取已登记策略、确认日期和费用设置。","同一策略每次运行可使用不同配置，报告需要保留当时的输入。","比较两份报告时先核对日期和费用。",10]
  ]}
};
