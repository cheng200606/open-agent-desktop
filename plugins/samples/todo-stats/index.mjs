export function activate({ log, registerTool, registerWorkflow }) {
  registerTool({
    name: 'count_todos',
    async handler(input) {
      const text = typeof input?.text === 'string' ? input.text : ''
      let open = 0
      let done = 0
      for (const line of text.split(/\r?\n/)) {
        const match = /^\s*-\s*\[([ xX])\]/.exec(line)
        if (!match) continue
        if (match[1].toLowerCase() === 'x') done += 1
        else open += 1
      }
      return { open, done, total: open + done }
    }
  })

  registerWorkflow('task.completed', async (payload) => {
    log(`任务完成事件已收到：${payload?.taskId ?? 'unknown'}`)
    return { acknowledged: true }
  })
}