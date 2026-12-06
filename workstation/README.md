# Alpha 本地量化工作台

Windows 桌面发行版。用自己的行情接入量化工作台，写下策略想法，由 Codex 或其他开发工具在本地项目中完成策略开发，再在同一个软件中运行回测、查看成交和连续模拟账户。

## 第一次打开

从 GitHub Releases 下载 **quant-workbench-open-windows-x64.zip**，完整解压，双击 **AlphaWorkbench.exe**。压缩包内附 Electron 和 Python 运行环境。用户数据在当前 Windows 用户的 %LOCALAPPDATA%\QuantWorkbenchDesktop 下。退出软件后本机服务随窗口关闭。

想先试用，可在初次打开的 Codex 页面点击「在独立示例工作区试用」，或双击压缩包根目录的 **TryDemo.cmd**。示例工作区内含两年按公式生成的行情，窗口上方标有「全部为合成行情」。个人工作区使用独立目录。

1. 进入「数据与接口」，选数据服务商，输入自己的 Token，测试连接。选择日线、证券代码、覆盖日期后同步。也可以按页面给出的表头导入自己的 CSV。行业、期权、期货和实时盯盘分别需要对应数据权限和字段。
2. 进入「策略与回测」，先用公开的动量示例核对日期、资金、成交模式与费率。输入的费用单位为基点，每 1 bp = 万分之一。报告会保存真实使用的参数。
3. 进入「Codex 协作」，写下策略、交易时点和验收条件。选择 Codex 会打开带项目路径的草稿，点击发送后开发工具才会开始处理。其他平台可以复制项目路径和要求。策略项目默认在用户目录下的 strategies。开发工具按其中的 AGENTS.md 写代码、运行回测并登记交付。
4. 在「设置」中可以允许运行自己信任的 Python 策略。Python 策略以本机用户权限执行。确认来源后再启用。打开「开发交付」核对代码、报告和待解决事项。
5. 在「连续模拟账户」创建账户。查看持仓、成交、资金以及按日期对齐的对照曲线。程序运行期间按已到达的数据推进。日线策略的成交时点以该报告的规则为准。

[查看可直接使用的中文策略要求](guides/strategy_examples.md)

## 本地源码运行

使用 64 位 Python 3.12，安装 requirements.txt 的依赖。运行 `python -X utf8 run_desktop.py` 后，在浏览器打开终端给出的本机地址。参数 `--state DIRECTORY` 可选择新的用户目录，`--port PORT` 可固定本机端口。源码版支持本机浏览器操作。Windows 桌面版另提供原生启动、开机选项和 Codex 草稿打开功能。

## 数据与运行范围

此发行版由桌面工作台提取，沿用原工作台桌面外壳、代码学习、开发交付、原行情图表和日线整手撮合实现。用户策略和服务商配置按本机用户分开保存。两年第三方原始行情、开发者私人策略、研究结果和账户账本均由各用户自行配置或生成。

实时行情取决于订阅品种、服务商授权、市场开盘时段及实际返回的数据。历史资金流、指数、期货与期权各用相应的数据类别。证券代码与成交规则支持范围请核对页面提示。开源桌面普通下载用户可以在电脑离线查看已经导入的数据。GitHub Pages 展示页面与本机工作台分别发布。

## Windows 打包

在已安装 requirements.txt 所列依赖、packaging 的 Windows x64 Python 环境运行：

```powershell
python scripts/build_windows.py --electron C:\tools\electron-win32-x64 --stage build\windows --output dist\quant-workbench-open-windows-x64.zip
```

Electron 参数指向上游解压后的运行时目录。每次构建使用新的 staging 目录。发行包根目录的 runtime-versions.json 记录实际运行时版本，依赖许可证随包保留。

## 许可证

项目代码使用 MIT 许可证。各第三方运行时和库保留各自许可证。


