#!/usr/bin/env node
/**
 * End-to-end integration test — drives the MCP server over stdio JSON-RPC.
 *
 * Prereq: set FLEXSIM_EXE (and FLEXSIM_MODEL if the engine build has no default model).
 * Run:    node test/test_integration.cjs
 *
 * Expected: builds S1→Q1→P1→K1, interval=1 / cycle=4, 500 steps, prints stats,
 * saves the model and closes the session. Exit code 0 = all good.
 */
'use strict'
const { spawn } = require('child_process')
const path = require('path')
const readline = require('readline')

const SERVER = path.join(__dirname, '..', 'server', 'server.cjs')
if (!process.env.FLEXSIM_EXE) {
  console.error('请先设置环境变量 FLEXSIM_EXE（flexsim.exe 完整路径）')
  process.exit(2)
}

const srv = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'inherit'] })
const pending = new Map()
let nextId = 1
readline.createInterface({ input: srv.stdout }).on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.id !== undefined && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
  }
})

function rpc(method, params, timeoutMs = 120000) {
  const id = nextId++
  srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout: ' + method + ' ' + ((params && params.name) || ''))), timeoutMs)
    pending.set(id, (msg) => { clearTimeout(t); resolve(msg) })
  })
}

async function callTool(name, args) {
  const msg = await rpc('tools/call', { name, arguments: args })
  if (msg.error) throw new Error(name + ' RPC error: ' + JSON.stringify(msg.error))
  const text = msg.result.content.map((c) => c.text).join('\n')
  console.log(`### ${name}${msg.result.isError ? '  [isError]' : ''}\n${text}\n`)
  if (msg.result.isError) throw new Error(name + ' -> ' + text)
  return text
}

async function main() {
  const init = await rpc('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'itest', version: '1' } })
  console.log('initialize ok:', init.result.serverInfo.name)
  srv.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  const tl = await rpc('tools/list', {})
  console.log('tools count:', tl.result.tools.length)

  await callTool('flexsim_new_session', {})
  await callTool('flexsim_create_object', { type: 'Source', name: 'S1' })
  await callTool('flexsim_create_object', { type: 'Queue', name: 'Q1' })
  await callTool('flexsim_create_object', { type: 'Processor', name: 'P1' })
  await callTool('flexsim_create_object', { type: 'Sink', name: 'K1' })
  await callTool('flexsim_connect', { from: 'S1', to: 'Q1' })
  await callTool('flexsim_connect', { from: 'Q1', to: 'P1' })
  await callTool('flexsim_connect', { from: 'P1', to: 'K1' })
  await callTool('flexsim_set_variable_code', { object: 'S1', variable: 'interarrivaltime', code: 'return 1;' })
  await callTool('flexsim_set_variable_code', { object: 'P1', variable: 'cycletime', code: 'return 4;' })
  await callTool('flexsim_set_stoptime', { time: 100 })
  await callTool('flexsim_reset', {})
  await callTool('flexsim_run_steps', { steps: 500 })
  await callTool('flexsim_get_time', {})
  await callTool('flexsim_get_stat', { object: 'S1', stat: 'Output' })
  await callTool('flexsim_get_stat', { object: 'Q1', stat: 'Input' })
  await callTool('flexsim_get_stat', { object: 'Q1', stat: 'Content' })
  await callTool('flexsim_get_stat', { object: 'P1', stat: 'Input' })
  await callTool('flexsim_get_stat', { object: 'P1', stat: 'Output' })
  await callTool('flexsim_get_stat', { object: 'K1', stat: 'Input' })
  await callTool('flexsim_list_objects', {})
  await callTool('flexsim_save_model', { path: 'D:/flexsim-mcp/McpLine.fsm' })
  await callTool('flexsim_close_session', {})
  console.log('ALL DONE')
  srv.kill()
  process.exit(0)
}

main().catch((e) => {
  console.error('TEST FAILED:', e.message)
  try { srv.kill() } catch {}
  process.exit(1)
})
