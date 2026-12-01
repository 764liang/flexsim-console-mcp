# flexsim-console-mcp

> **给 FlexSim 装上一双 AI 的手——不需要 WebServer。**
> 通过 FlexSim 自带的 FlexScript 控制台，让任何 MCP 客户端（Claude Desktop / DeepSeek Harness / Cursor…）直接建模、连产线、注入参数、跑仿真、读统计、存模型。

```
AI 客户端 ←(stdio JSON-RPC 2.0)→ 本服务器 ←(管道)→ flexsim.exe /maintenance nogui_flexscriptconsole
```

- **零依赖**：纯 Node.js（≥18），不需要 npm install
- **零 WebServer**：不依赖 FlexSim WebServer 独立安装包（那个包需要 FlexSim 账户才能下载，很多课程/离线环境拿不到）
- **全流程**：15 个工具覆盖 建对象 → 连线 → 参数（任意分布代码）→ 复位 → 步进仿真 → 读统计 → 存档
- **有据可查的实测**：一条 Source(间隔1)→Queue→Processor(加工4)→Sink 产线，500 步步进后
  `产出 359 / 排队 323 / 加工中 36(完成35+在制1) / 吸收器收货 35` —— 质量守恒完全自洽

## 为什么会有这个项目

开源项目 [fateedit/flexsim-mcp](https://github.com/fateedit/flexsim-mcp) 用 FlexSim **WebServer** 实现 AI 操控 FlexSim，思路极好，但 WebServer 在 FlexSim 2022 及更早版本里是**独立安装包**（官方手册原话："The WebServer has its own installer which can be downloaded from within your FlexSim Account"），没有 FlexSim 账户就拿不到；而 2020–2026 各版本的主安装包均不包含它。

于是我们换了一条路：**FlexSim 引擎内置的 FlexScript 控制台模式**（`/maintenance flexscriptconsole`）。这个模式加载模型后从 stdin 逐行执行 FlexScript——本质上就是给 AI 开了一个"无头操作台"。本项目把它封装为 MCP 服务器。完整的探索历程（五版本手册考据、安装包解剖、语法狩猎、四大工程坑）见 [docs/JOURNEY.md](docs/JOURNEY.md)。

## 环境要求

- Windows + FlexSim **2022 或更新**（在 2022 中文版上实测）
- Node.js ≥ 18
- 一个能正常打开模型的 FlexSim 授权环境

## 快速开始

### 1. 告诉服务器 FlexSim 在哪

| 环境变量 | 说明 | 默认值 |
|---|---|---|
| `FLEXSIM_EXE` | `flexsim.exe` 完整路径 | `C:\Program Files\FlexSim 2022 Update 1\program\flexsim.exe` |
| `FLEXSIM_MODEL` | 默认模型 `.fsm` 路径 | 无（可在 `flexsim_new_session` 传 model） |
| `FLEXSIM_RESP_DIR` | 响应文件临时目录 | `<系统临时目录>/flexsim-console-mcp` |
| `FLEXSIM_DEBUG_LOG` | 可选：镜像控制台原始输出到文件（排障用） | 无 |

> 提示：准备一个空白模型（FlexSim 里新建→另存为 `.fsm`），所有实验都从它开始，保持干净。

### 2. 接入 MCP 客户端

**Claude Desktop**（`claude_desktop_config.json` 的 `mcpServers`）：

```json
"flexsim-console": {
  "command": "node",
  "args": ["D:/flexsim-console-mcp/server/server.cjs"],
  "env": {
    "FLEXSIM_EXE": "D:/YourFlexSim/program/flexsim.exe",
    "FLEXSIM_MODEL": "C:/Users/You/Documents/FlexSim Projects/blank.fsm"
  }
}
```

**DeepSeek Harness**（`~/.dsh/profiles/desktop/cordis.patch.yml`，注意路径用**正斜杠**）：

```yaml
- insert:
    - id: mcp-flexsim-console
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        serverName: flexsim-console
        transport: stdio
        command: !!js "process.env.USERPROFILE +
          '/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node.ex\
          e'"
        args:
          - "D:/flexsim-console-mcp/server/server.cjs"
        env:
          FLEXSIM_EXE: "D:/YourFlexSim/program/flexsim.exe"
          FLEXSIM_MODEL: "C:/Users/You/Documents/FlexSim Projects/blank.fsm"
        cwd: "D:/flexsim-console-mcp"
        failOnStartupError: false
        toolCallTimeoutMs: 300000
```

### 3. 自检

```bash
set FLEXSIM_EXE=D:\...\flexsim.exe
node test/test_integration.cjs
```

会完整跑一遍建产线→跑仿真→读统计→存档，最后输出 `ALL DONE`。

## 15 个工具

| 工具 | 作用 |
|---|---|
| `flexsim_new_session` | 启动会话（加载模型，约 15 秒） |
| `flexsim_close_session` | 关闭会话 |
| `flexsim_status` | 会话状态 / 仿真时间 / 对象数 |
| `flexsim_create_object` | 建对象：Source / Queue / Processor / Sink / Combiner / Separator / MultiProcessor / Conveyor / Dispatcher / Operator / Transporter / Elevator / Robot |
| `flexsim_connect` | 输出 → 输入 连线 |
| `flexsim_set_variable_code` | **参数注入**：替换变量代码并编译。`interarrivaltime`（到达间隔）、`cycletime`（加工时间）等，支持任意分布：`return exponential(0,5,getstream(current));` |
| `flexsim_set_number` | 设数值变量（存档层） |
| `flexsim_set_stoptime` | 设停止时间 |
| `flexsim_reset` | 复位（参数修改后必须） |
| `flexsim_run_steps` | 步进 N 个事件推进仿真 |
| `flexsim_get_stat` | 读统计当前值：Output / Input / Content / Staytime / State |
| `flexsim_get_time` | 读仿真时间 |
| `flexsim_list_objects` | 列对象 |
| `flexsim_set_name` | 改名（ASCII） |
| `flexsim_save_model` | 存 `.fsm` |

## 典型对话

> **你**：新建 FlexSim 会话。建一个 Source 叫 S1、Queue 叫 Q1、Processor 叫 P1、Sink 叫 K1，依次连起来。到达间隔固定 1，加工时间固定 4。复位，跑 500 步，告诉我每个对象的 Output/Input/Content。存成 D:/实验/产线1.fsm。

AI 会依次调用 15 个工具中的 10 个把你的话执行完。跑完的 `.fsm` 随时可以在 FlexSim GUI 里打开、按运行、亲眼看动画。

## 实现要点（改代码前必读）

这个项目趟过四个硬坑，全部记录在代码注释里：

1. **控制台 stdout 必须持续排空**——stdout 管道灌满 64KB 会直接冻结 FlexSim 引擎。所以整个服务器是异步的（async/await），严禁 busy-wait。
2. **FlexSim 文件接口同时只能开一个文件**——动作命令（如 `createinstance`，内部要用文件接口）不能和响应文件同时开着；响应标记必须单独一批发送。
3. **启动后要静默约 12 秒**——模型加载期间往 stdin 写东西会污染甚至打崩控制台。
4. **结果通过响应文件回传**——控制台把每条命令的执行状态回显为 `> 0`，但不回显返回值；数据要靠 `fileopen/fpt/fpf/fileclose` 写文件带出。

再加上三条使用规则：

- 对象默认名是本地化的（如中文版为"发生器1"）→ 创建时一律用 `name` 参数改成 ASCII
- 参数（interarrivaltime 等）是**代码节点**不是数字 → 用 `set_variable_code` 注入 `return 1;` 这类代码，改完必须 `reset`
- 仿真推进用 `run_steps`（控制台没有消息循环，`go()` 不会动）

更多 FlexScript 控制台的第一手命令参考（创建/参数/统计/存档的完整语法与验证方法）见 [docs/FLEXSCRIPT-CONSOLE-NOTES.md](docs/FLEXSCRIPT-CONSOLE-NOTES.md)。

## 已知限制

- 单会话（同时一个 FlexSim 实例；换模型先 close 再 new_session）
- 步进按**事件数**计（500 步 ≈ 数百个实体），不是仿真时间
- 要"看动画"请用 `save_model` 存盘后在 GUI 里运行
- 在 FlexSim 2022 中文版 + Windows 11 上实测；其他版本欢迎反馈

## 构建历程

这不是一天拍脑袋写出来的东西——从"WebServer 拿不到"到"15 工具全绿"的完整工程日志，包括五版本手册考据、安装包解剖、官方脚本机制的七连败、控制台大发现和语法狩猎，都在 [docs/JOURNEY.md](docs/JOURNEY.md)。

## License

[MIT](LICENSE)
