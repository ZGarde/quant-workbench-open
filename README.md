# Alpha 本地量化工作台

写下策略想法，让 Codex 在你自己的电脑里开发，运行回测并交付可核对的代码和报告。桌面版内置 Python 和 Electron。

[下载 Windows x64 桌面版](https://github.com/ZGarde/quant-workbench-open/releases/download/v0.2.0/quant-workbench-open-windows-x64.zip) · [桌面截图与浏览器演示](https://zgarde.github.io/quant-workbench-open/) · [使用说明和完整源码](workstation/README.md)

![Codex 协作桌面界面，使用合成数据](workstation/guides/screenshots/codex-collaboration.png)

## 开始使用

1. 解压 Windows 下载包并双击 `AlphaWorkbench.exe`。
2. 打开「数据与接口」连接自己的服务商，或导入自己已有的行情。想下载后直接试用，可双击 TryDemo.cmd 打开独立的两年合成行情工作区。
3. 打开「Codex 协作」，用中文描述策略、交易时点和验证要求。在开发工具中发送，在工作台查看交付。
4. 打开「策略与回测」核对手续费、滑点、持仓与成交，在「连续模拟账户」观察后续表现。

提供策略与回测、实时盯盘、商品期货产业链、期权行情、资金流雷达、连续模拟账户、账户走势对比、数据与接口、Codex 协作、报告中心、代码学习和设置。

[查看自然语言需求示例](workstation/guides/strategy_examples.md) · [模块、输入和验收范围](workstation/guides/features.md) · [v0.1 浏览器演示文档](browser-demo-v0.1.md)

## 源码与许可

桌面软件源码和运行说明在 [workstation](workstation/) 中。仓库根目录保留此前发布的浏览器演示。项目采用 MIT 许可证。第三方依赖各自的许可见发行包，数据授权由使用者与其服务商约定。
