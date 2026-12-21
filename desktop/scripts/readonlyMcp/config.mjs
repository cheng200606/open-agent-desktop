import { fileURLToPath } from 'node:url'

const server = fileURLToPath(new URL('./server.mjs', import.meta.url))
const config = {
  mcpServers: {
    'OpenAgent Readonly': {
      type: 'stdio',
      command: process.execPath,
      args: ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', server]
    }
  }
}
process.stdout.write(`${JSON.stringify(config, null, 2)}\n`)
