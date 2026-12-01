# 构建历程：从"WebServer 拿不到"到 AI 无头操控 FlexSim

> 一份完整的工程日志。记录 2026-12-01 这一天里，我们如何从"照教程装不上 WebServer"一路挖到 FlexSim 引擎内部，最终造出这套 MCP 服务器。所有结论都来自实机实测，踩过的坑原样保留，供后来者少走弯路。

## 0. 缘起

课程项目想让 AI（Claude / DeepSeek Harness）通过 MCP 操控 FlexSim 做离散事件仿真实验。现成的开源方案 [fateedit/flexsim-mcp](https://github.com/fateedit/flexsim-mcp) 思路完美，但它的依赖链是：

```
AI → mcp-server.cjs → FlexSim WebServer(独立安装包) → 模型内 handler
```

问题出在中间那环：**FlexSim WebServer 是独立安装包，必须从 FlexSim 账户下载**。

## 1. 第一阶段：考据——WebServer 到底在哪？

课程环境是学校发放的 FlexSim 2022 中文版（本地离线安装）。围绕"能不能从安装包里把 WebServer 抠出来"，我们做了一轮彻底考据：

- **翻遍五本官方手册**（2020/2022/2023/2024/2026，从 Autodesk 官方 CDN 下载离线文档包解出）：
  2020 到 2026 的手册写着同一句话——
  "The WebServer has its own installer which can be downloaded from within your FlexSim Account."
  **没有任何一个版本把 WebServer 打进主安装包**。社区流传的"新版自带"说法不成立。
- **解剖 2026 安装包**：776MB 的 WiX Burn 引导包。用 WiX 官方反编译器 `dark.exe -x` 解出 AttachedContainer，得到 776.8MB 的 `FlexSim_x64.msi`；再翻 MSI 的字符串池（`!_StringData`）逐名核对——**无任何 webserver/flexsimserver 文件**。
- 期间学会了两个可复用的手艺：
  - MSI 文件普查：`7zz e msi '!_StringData'` 提取字符串池直接搜文件名单
  - FlexSim 自有格式解剖：`flexsimtree XX.0` 头 + offset 72 的 gzip 负载，`gzip.decompress(data[72:])` 即得完整模型树

结论：**WebServer 路线在无账户环境死路一条**。转向 FlexSim 官方文档里记载的其他"外部控制"机制。

## 2. 第二阶段：官方脚本机制的七连败

手册《Controlling FlexSim Externally》列了三条路，我们挨个试：

1. **`startuppreload.txt` 启动钩子**：确实在启动时执行（能写文件），但跑在**环境初始化之前**——`model()` 还是空的，建对象全部落空。后来靠系统控制台的报错 `FlexScript exception: MAIN:/project/events/OnStartApp/initialize environment` 实锤了这一时序。
2. **`/scriptpath` 模型打开时执行脚本**：试了十几种开关组合（GUI/nogui、正反斜杠、真 .fsm 模型），**始终不触发**，弃用。
3. **进程内加载 flexsim.dll（FlexSimPy 的思路）**：确实可行——`LoadLibraryExW + LOAD_WITH_ALTERED_SEARCH_PATH` 加载成功，`FlexSimApplication::getInstance/initialize` 导出齐全，但 `initialize` 在纯 Python 宿主里报 `lc_flexinit failed`（FlexNet 许可证初始化失败），换个宿主解题成本太高，暂时搁置。

这阶段最大的教训：**"命令没报错"不等于"事情发生了"**——期间我们造的十几个"成功"标记，最后被用户一眼看穿：3D 视图里空空如也。凡是验证，必须看到状态变化，不能只看脚本没崩。

## 3. 第三阶段：控制台大发现

在 flexsim.dll 的字符串表里翻启动开关时，我们看到了一组命令名：`nogui | flexscriptconsole | scriptpath | runscript …`，其中还有一个提示语：

```
Enter a flexscript command:
```

**FlexScript 控制台模式！** 试之：

```bash
flexsim.exe 空白模型.fsm /maintenance nogui_flexscriptconsole < 命令.txt > 输出.txt
```

- 模型正常加载 ✓
- stdin 每行一条 FlexScript 语句，逐条执行 ✓
- 每条命令回显 `> 0`（状态码，成功=0；但**不回显返回值**）
- 数据可以用 `fileopen/fpt/fpf/fileclose` 写文件带出来 ✓

这就是缺了两个月的那座桥。而且它是**存量引擎功能**，任何 FlexSim 2022+ 都有。

## 4. 第四阶段：语法狩猎

控制台能用之后，真正的难点是"每件事到底该用哪条命令"。老式文件脚本和富文法各有各的脾气，一个参数不对整批静默报废。逐个攻破：

| 需求 | 最终真相 |
|---|---|
| 创建对象 | `createinstance(node("/fixedresources/Source", library()), model())`；`?Source` 只是类标记，`createcopy` 复制出来是空壳 |
| 对象命名 | 默认名是本地化的（中文版："发生器1"），用 `setname(node, "S1")` 改成 ASCII |
| 对象参数 | **参数是代码节点不是数字**：`interarrivaltime` 默认内容是 `return exponential(0,10,getstream(current));`。改参数 = `setnodestr(getvarnode(...),"return 1;")` + `switch_flexscript` + `buildnodeflexscript` |
| 跑仿真 | 控制台没有消息循环，`go()` 空转；用 `for(...){step();}` 手动步进（每步一个事件≈一个实体） |
| 读统计 | `getstat(obj, "Output", 2)` —— **flag=2 才是 STAT_CURRENT**（flag 0 返回 FLT_MAX 哨兵，1 是最小值） |
| 存档 | `savebyname(model(), "xxx.fsm")`，产出标准模型文件，GUI 可开 |

验证方式也随之升级：每个说法都要求"读回来"或"解剖文件"级别证据。例如参数是否生效——把保存的 .fsm 解压，在 `interarrivaltime` 字符串旁找到了 IEEE 双精度 `1.0` 的字节；统计是否正确——产线跑完做质量守恒对账。

最终演示：

```
发生器(间隔1) → 暂存区 → 处理器(加工4) → 吸收器
500 步步进后：产出 359 / 流入 359 / 存量 323 / 处理器 进36 出35 / 吸收器收货 35
359 = 323(排队) + 36(进机器) = 323 + 35(完成) + 1(在制)  ✓ 质量守恒
```

用户打开模型按"运行"，亲眼看到实体一个个流出——"直观看到效果"达成。

## 5. 第五阶段：MCP 工程化——四大坑

把控制台封装成 MCP 服务器（15 工具、stdio JSON-RPC、零依赖）时，又踩了四个新坑：

1. **stdout 管道灌满会冻结 FlexSim**：Node 里用 busy-wait 等响应文件时事件循环被阻塞，控制台的 ~64KB stdout 管道一满，引擎直接卡死。→ 全面 async/await，持续排空 stdout。
2. **文件接口单开限制**：`createinstance` 内部要用文件接口；如果此时响应文件还开着（"同一时刻只能开一个文件"），整批命令静默失败。→ 动作命令裸发，响应标记单独发一批。
3. **启动静默期**：spawn 后 12 秒内往 stdin 写东西会污染控制台解析器。→ 先 sleep 再说话。
4. **YAML/转义连环坑**：MATLAB 格式串吃转义符、批处理中文路径、DSH 配置里 YAML 双引号标量折叠反斜杠……→ 所有路径正斜杠，所有写文件 `printf('%s')`。

集测结果（Claude 桌面版与 DSH 自带 Node 各跑一遍）：

```
建 S1/Q1/P1/K1 → 四条连线 → 参数注入 → reset → 500 步
S1.Output=359  Q1.In=359/323  P1.In=36/Out=35  K1.In=35  → 存盘 → 关会话
EXITCODE=0，与手工实验数据一字不差
```

## 6. 可复用的经验清单

给任何"让 AI 操控桌面软件"的后来者：

1. 官方文档的"developer/external control"章节先读透，藏宝图通常在那里
2. 二进制里的字符串表是金矿——命令名、开关、错误信息全会说话
3. "没报错 ≠ 成功"：验证要下沉到状态层（读回值、解压存盘文件）
4. 一次只改一个变量，探针脚本用独立"渐进标记文件"定位死点
5. GUI 软件的控制通道一定要先确认**消息循环**是否存在——异步运行和同步步进的适用场景不同
6. 管道模式下 stdout 必须持续消费，任何语言都一样
7. 路径一律正斜杠（Shell/YAML/JS 三层转义会连杀三次）
8. 本地化软件的对象默认名可能是母语，按名寻址前先改名
9. 参数系统要区分"存档层"和"运行时层"——有的写入只进文件不生效
10. 用户的眼睛是最快的调试器：让他看一眼 3D 视图，抵十轮脚本实验

## 7. 谢幕

从"WebServer 装不上"到"自研 MCP 服务器全绿"，一天之内。最深的感触是：**看起来死路的地方，往往只是还没找对官方的一个开关**。FlexScript 控制台在那里躺了很多年，只是没人把它接出来。

—— 2026-12-01
