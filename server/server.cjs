#!/usr/bin/env node
/**
 * flexsim-console-mcp — MCP server for FlexSim via the built-in FlexScript console.
 *
 * AI client <-(stdio JSON-RPC)-> this server <-(pipes)-> flexsim.exe /maintenance nogui_flexscriptconsole
 *
 * Works WITHOUT the FlexSim WebServer: the console mode is a stock engine feature —
 * it loads a model and executes FlexScript statements from stdin, line by line.
 *
 * Requires: FlexSim 2022+ (tested on the Chinese build), Node.js >= 18, Windows.
 *
 * Environment variables:
 *   FLEXSIM_EXE        full path to flexsim.exe (default: standard 2022 install path)
 *   FLEXSIM_MODEL      default model path (or pass model to flexsim_new_session)
 *   FLEXSIM_RESP_DIR   scratch dir for response files (default: <tmp>/flexsim-console-mcp)
 *   FLEXSIM_DEBUG_LOG  optional file to mirror the console's raw stdout/stderr
 *
 * Implementation constraints (learned the hard way, see docs/JOURNEY.md):
 *   1. The console's stdout pipe MUST be drained continuously (full pipe = frozen engine)
 *      → everything here is async; no busy-waiting.
 *   2. FlexSim's file interface allows one open file at a time → action batches and
 *      response-marker batches are sent separately.
 *   3. Give the engine ~12s after spawn before writing to stdin.
 *   4. Results come back via response files; the console only echoes status codes.
 */
'use strict'

const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')
const readline = require('readline')

// ---------------------------------------------------------------- config
const EXE =
  process.env.FLEXSIM_EXE ||
  'C:\\Program Files\\FlexSim 2022 Update 1\\program\\flexsim.exe'
const PROGRAM_DIR = path.dirname(EXE)
const DEFAULT_MODEL = process.env.FLEXSIM_MODEL || ''
const RESP_DIR =
  process.env.FLEXSIM_RESP_DIR || path.join(os.tmpdir(), 'flexsim-console-mcp')
const DEBUG_LOG = process.env.FLEXSIM_DEBUG_LOG || ''

fs.mkdirSync(RESP_DIR, { recursive: true })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const log = (...a) => process.stderr.write('[flexsim-console-mcp] ' + a.join(' ') + '\n')
const sendRpc = (obj) => process.stdout.write(JSON.stringify(obj) + '\n')

let proc = null
let consoleReady = false
let msgId = 0

// ---------------------------------------------------------------- session
function spawnSession(modelPath) {
  if (proc) return { already: true }
  const model = modelPath || DEFAULT_MODEL
  if (!model) throw new Error('未指定模型：请传 model 参数，或设置环境变量 FLEXSIM_MODEL')
  if (!fs.existsSync(model)) throw new Error('model not found: ' + model)
  if (!fs.existsSync(EXE)) {
    throw new Error('flexsim.exe not found: ' + EXE + '（请设置环境变量 FLEXSIM_EXE）')
  }
  consoleReady = false
  proc = spawn(EXE, [model, '/maintenance', 'nogui_flexscriptconsole'], {
    cwd: PROGRAM_DIR,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const mirror = (d) => {
    if (DEBUG_LOG) {
      try { fs.appendFileSync(DEBUG_LOG, d.toString('latin1')) } catch {}
    }
  }
  proc.stdout.on('data', mirror)
  proc.stderr.on('data', mirror)
  proc.on('exit', () => {
    log('session exited')
    proc = null
    consoleReady = false
  })
  log('session spawned:', model)
  return { started: true, model }
}

function killSession() {
  if (!proc) return { wasRunning: false }
  try { proc.kill() } catch {}
  proc = null
  consoleReady = false
  return { wasRunning: true }
}

async function waitReady() {
  // 静默 12 秒等模型加载（加载期间写 stdin 会污染/打崩控制台）
  await sleep(12000)
  return true
}

// ---------------------------------------------------------------- IO primitives
async function pollFile(respPath, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (fs.existsSync(respPath)) {
      let text = null
      try {
        text = fs.readFileSync(respPath, 'utf8')
      } catch {
        text = null
      }
      if (text !== null) return text
    }
    if (!proc) throw new Error('FlexSim 会话已退出')
    await sleep(120)
  }
  return null
}

const newRespPath = () => path.join(RESP_DIR, `resp_${++msgId}_${Date.now()}.txt`)

// action batch: bare commands, then a separate marker batch
async function runCommands(cmds, { timeoutMs = 30000 } = {}) {
  if (!proc) throw new Error('no active session — call flexsim_new_session first')
  if (!consoleReady) throw new Error('FlexSim 控制台尚未就绪')
  if (cmds.length) proc.stdin.write(cmds.join('\n') + '\n')
  const respPath = newRespPath()
  const escaped = respPath.replace(/\\/g, '/')
  proc.stdin.write(
    [`fileopen("${escaped}","w");`, 'fpt("__DONE__");', 'fpr();', 'fileclose();'].join('\n') + '\n'
  )
  const text = await pollFile(respPath, timeoutMs)
  try { fs.unlinkSync(respPath) } catch {}
  if (text === null || !text.includes('__DONE__')) throw new Error('timeout waiting for response file')
  return text
}

async function readValue(expr, kind) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const respPath = newRespPath()
    const escaped = respPath.replace(/\\/g, '/')
    const valCmd = kind === 'str' ? `fpt(${expr});` : `fpf(${expr});`
    proc.stdin.write(
      [`fileopen("${escaped}","w");`, valCmd, 'fpr();', 'fileclose();'].join('\n') + '\n'
    )
    const text = await pollFile(respPath, 15000)
    try { fs.unlinkSync(respPath) } catch {}
    if (text !== null) {
      const clean = text.trim()
      if (kind === 'str') return clean
      const v = parseFloat(clean)
      if (isFinite(v)) return v
    }
    await sleep(300)
  }
  return kind === 'str' ? '' : NaN
}
const readExpr = (expr) => readValue(expr, 'num')
const readStr = (expr) => readValue(expr, 'str')

// ---------------------------------------------------------------- tools
const OBJECT_TYPES = [
  'Source', 'Queue', 'Processor', 'Sink', 'Combiner', 'Separator', 'MultiProcessor',
  'Conveyor', 'Dispatcher', 'Operator', 'Transporter', 'Elevator', 'Robot',
]

const nodeRef = (name) => `node("${String(name).replace(/"/g, '')}", model())`

const TOOLS = [
  { name: 'flexsim_new_session', description: '启动 FlexSim 控制台会话（加载模型）。已存在则复用。model：模型 .fsm 路径（或环境变量 FLEXSIM_MODEL）。', inputSchema: { type: 'object', properties: { model: { type: 'string' } } } },
  { name: 'flexsim_close_session', description: '关闭当前会话。', inputSchema: { type: 'object', properties: {} } },
  { name: 'flexsim_status', description: '检查会话：返回仿真时间与模型对象数。', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'flexsim_create_object',
    description: '创建对象（' + OBJECT_TYPES.join('/') + '），命名（ASCII），返回实际名字。',
    inputSchema: { type: 'object', properties: { type: { type: 'string' }, name: { type: 'string' } }, required: ['type', 'name'] },
  },
  { name: 'flexsim_connect', description: '把 from 的输出连到 to 的输入。', inputSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] } },
  {
    name: 'flexsim_set_variable_code',
    description: '替换对象变量为自定义 FlexScript 代码并编译（interarrivaltime=到达间隔、cycletime=加工时间等）。例：code="return 1;" 或 "return exponential(0,5,getstream(current));"。修改后需 reset。',
    inputSchema: { type: 'object', properties: { object: { type: 'string' }, variable: { type: 'string' }, code: { type: 'string' } }, required: ['object', 'variable', 'code'] },
  },
  { name: 'flexsim_set_number', description: '设置对象数值变量（setvarnum，存档层）。', inputSchema: { type: 'object', properties: { object: { type: 'string' }, variable: { type: 'string' }, value: { type: 'number' } }, required: ['object', 'variable', 'value'] } },
  { name: 'flexsim_set_stoptime', description: '设置模型停止时间。', inputSchema: { type: 'object', properties: { time: { type: 'number' } }, required: ['time'] } },
  { name: 'flexsim_reset', description: '复位模型（统计清零、事件重排）。参数修改后必须复位才生效。', inputSchema: { type: 'object', properties: {} } },
  { name: 'flexsim_run_steps', description: '手动步进 N 个事件（每步约一个实体）。控制台模式没有消息循环，靠步进推进仿真。返回步进后仿真时间。', inputSchema: { type: 'object', properties: { steps: { type: 'number' } }, required: ['steps'] } },
  { name: 'flexsim_get_stat', description: '读对象统计当前值（STAT_CURRENT）。stat 用 Output/Input/Content/Staytime/State。', inputSchema: { type: 'object', properties: { object: { type: 'string' }, stat: { type: 'string' } }, required: ['object', 'stat'] } },
  { name: 'flexsim_get_time', description: '读当前仿真时间。', inputSchema: { type: 'object', properties: {} } },
  { name: 'flexsim_list_objects', description: '列出模型中的对象名字。', inputSchema: { type: 'object', properties: {} } },
  { name: 'flexsim_set_name', description: '给对象改名（ASCII）。', inputSchema: { type: 'object', properties: { object: { type: 'string' }, name: { type: 'string' } }, required: ['object', 'name'] } },
  { name: 'flexsim_save_model', description: '把当前模型保存为 .fsm（可用 GUI 打开查看）。', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
]

async function callTool(name, args) {
  args = args || {}
  switch (name) {
    case 'flexsim_new_session': {
      const r = spawnSession(args.model)
      if (r.already) return '已有会话在运行；如需更换模型请先 flexsim_close_session。'
      await waitReady()
      consoleReady = true
      const t = await readExpr(`getnodenum(node("MAIN:/project/exec/time", model()))`)
      return `会话已启动：${r.model}\n仿真时间=${t}`
    }
    case 'flexsim_close_session':
      return killSession().wasRunning ? '会话已关闭' : '当前没有会话'
    case 'flexsim_status': {
      const t = await readExpr(`getnodenum(node("MAIN:/project/exec/time", model()))`)
      const n = await readExpr(`model().subnodes.length`)
      return `会话在线。仿真时间=${t}，模型子节点数=${n}`
    }
    case 'flexsim_create_object': {
      const type = String(args.type || '')
      if (!OBJECT_TYPES.includes(type)) throw new Error('不支持的类型: ' + type)
      const nm = String(args.name || '').replace(/[^\x20-\x7e]/g, '')
      if (!nm) throw new Error('name 必须是 ASCII')
      await runCommands([
        `createinstance(node("/fixedresources/${type}", library()), model());`,
        `setname(last(model()), "${nm}");`,
      ])
      const actual = await readStr(`getnodename(last(model()))`)
      return `已创建 ${type}，名字=${actual}`
    }
    case 'flexsim_connect':
      await runCommands([`objectconnect(${nodeRef(args.from)}, ${nodeRef(args.to)});`])
      return `已连接 ${args.from} -> ${args.to}`
    case 'flexsim_set_variable_code': {
      const code = String(args.code || '').replace(/"/g, '\\"')
      const v = `getvarnode(${nodeRef(args.object)}, "${args.variable}")`
      await runCommands([`setnodestr(${v}, "${code}");`, `switch_flexscript(${v}, 1);`, `buildnodeflexscript(${v});`])
      const back = await readStr(`getnodestr(${v})`)
      return `已设置 ${args.object}.${args.variable} = [${back}]\n注意：reset 后生效。`
    }
    case 'flexsim_set_number':
      await runCommands([`setvarnum(${nodeRef(args.object)}, "${args.variable}", ${Number(args.value)});`])
      return `已设置 ${args.object}.${args.variable} = ${args.value}（存档层；运行时请用 set_variable_code）`
    case 'flexsim_set_stoptime':
      await runCommands([`setnodenum(node("MAIN:/project/exec/stoptime", model()), ${Number(args.time)});`])
      return `停止时间 = ${args.time}`
    case 'flexsim_reset':
      await runCommands(['resetmodel();'])
      return '模型已复位'
    case 'flexsim_run_steps': {
      const n = Math.max(1, Math.min(200000, Number(args.steps) || 100))
      await runCommands([`for (int i = 0; i < ${n}; i++) { step(); }`], { timeoutMs: 120000 })
      const t = await readExpr(`getnodenum(node("MAIN:/project/exec/time", model()))`)
      return `已步进 ${n} 步，仿真时间=${t}`
    }
    case 'flexsim_get_stat': {
      const stat = String(args.stat || 'Output').replace(/[^\w]/g, '')
      const v = await readExpr(`getstat(${nodeRef(args.object)}, "${stat}", 2)`)
      if (!isFinite(v) || v > 3e38) return `${args.object}.${stat} = 无效（对象或统计名不存在？）`
      return `${args.object}.${stat} = ${v}`
    }
    case 'flexsim_get_time':
      return `仿真时间 = ${await readExpr(`getnodenum(node("MAIN:/project/exec/time", model()))`)}`
    case 'flexsim_list_objects': {
      const respPath = newRespPath()
      const escaped = respPath.replace(/\\/g, '/')
      proc.stdin.write(
        [
          `fileopen("${escaped}","w");`,
          'for (int i = 1; i <= model().subnodes.length; i++) { fpt(getnodename(model().subnodes[i])); fpr(); }',
          'fpt("__END__");',
          'fpr();',
          'fileclose();',
        ].join('\n') + '\n'
      )
      const text = await pollFile(respPath, 20000)
      try { fs.unlinkSync(respPath) } catch {}
      const names = (text || '').replace('__END__', '').split('\n').map((s) => s.trim()).filter(Boolean)
      return '对象列表:\n' + names.join('\n')
    }
    case 'flexsim_set_name':
      await runCommands([`setname(${nodeRef(args.object)}, "${String(args.name).replace(/"/g, '')}");`])
      return `已改名: ${args.object} -> ${args.name}`
    case 'flexsim_save_model': {
      const p = String(args.path || '').replace(/\\/g, '/').replace(/"/g, '')
      await runCommands([`savebyname(model(), "${p}");`])
      return `模型已保存: ${args.path}`
    }
    default:
      throw new Error('unknown tool: ' + name)
  }
}

// ---------------------------------------------------------------- MCP stdio loop (serialized)
let chain = Promise.resolve()
function enqueue(fn) {
  chain = chain.then(fn).catch((e) => log('handler error:', e.message))
}

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  line = line.trim()
  if (!line) return
  let msg
  try {
    msg = JSON.parse(line)
  } catch {
    sendRpc({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } })
    return
  }
  enqueue(async () => {
    if (msg.method === 'initialize') {
      sendRpc({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: (msg.params && msg.params.protocolVersion) || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'flexsim-console-mcp', version: '1.0.0' },
          instructions:
            'FlexSim 无头控制（FlexScript 控制台通道）。典型流程：flexsim_new_session → flexsim_create_object ' +
            '(Source S1 → Queue Q1 → Processor P1 → Sink K1) → flexsim_connect 串联 → flexsim_set_variable_code ' +
            '设 interarrivaltime/cycletime（代码形式，如 "return 1;"）→ flexsim_set_stoptime → flexsim_reset → ' +
            'flexsim_run_steps 步进 → flexsim_get_stat 读 Output/Input/Content → flexsim_save_model 存档。' +
            '对象名必须 ASCII；参数修改后必须 reset；仿真推进用 run_steps（控制台无消息循环）。',
        },
      })
    } else if (msg.method && msg.method.startsWith('notifications/')) {
      // ignore
    } else if (msg.method === 'tools/list') {
      sendRpc({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } })
    } else if (msg.method === 'tools/call') {
      const nm = msg.params && msg.params.name
      const args = (msg.params && msg.params.arguments) || {}
      try {
        const out = await callTool(nm, args)
        sendRpc({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: out }], isError: false } })
      } catch (e) {
        sendRpc({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: '错误: ' + e.message }], isError: true } })
      }
    } else if (msg.id !== undefined) {
      sendRpc({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not found: ' + msg.method } })
    }
  })
})

rl.on('close', () => {
  killSession()
  process.exit(0)
})

log('ready (exe:', EXE + ')')
