import readline from 'node:readline'

const send = (payload) => process.stdout.write(`${JSON.stringify(payload)}\n`)
const tools = [
  {
    name: 'word_count',
    description: '统计文本的字符数与行数'
  }
]

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let msg
  try {
    msg = JSON.parse(trimmed)
  } catch {
    return
  }
  if (msg.id === undefined) return
  try {
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, serverInfo: { name: 'cli-word-count', version: '0.1.0' } } })
    } else if (msg.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: msg.id, result: { tools } })
    } else if (msg.method === 'tools/call') {
      const name = msg.params?.name
      if (name !== 'word_count') {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Unknown tool: ${name}` } })
        return
      }
      const text = typeof msg.params?.arguments?.text === 'string' ? msg.params.arguments.text : ''
      const result = {
        characters: [...text].length,
        lines: text ? text.split(/\r?\n/).length : 0
      }
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result } })
    } else if (msg.method === 'shutdown') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} })
      process.exit(0)
    } else {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Unknown method: ${msg.method}` } })
    }
  } catch (error) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } })
  }
})