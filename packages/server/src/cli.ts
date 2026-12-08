import { runServerCommand, terminalIo } from '@tnega/cli/server-command'
import { virga, type VirgaOptions } from './index.js'

const USAGE = `virga: tnega's server with the super-agent Desk

Usage: virga server <command>

Every \`tnega server\` command works here (init, start, deploy, user, invite,
pair) with the same settings (server.env). \`start\` also mounts the Desk.
Settings it reads: VIRGA=off, VIRGA_SOURCES=slack,feishu|lark.
`

/** `virga server …`: tnega's server command, with the Desk mounted on \`start\`. */
export async function main(argv: readonly string[], options: VirgaOptions = {}): Promise<number> {
  const [command, ...rest] = argv
  if (command !== 'server') {
    process.stdout.write(USAGE)
    return command === undefined || command === 'help' || command === '--help' ? 0 : 2
  }
  try {
    return await runServerCommand(rest, terminalIo(), process.env, { extensions: [virga(options)] })
  } catch (error) {
    process.stdout.write(`error: ${error instanceof Error ? error.message : String(error)}\n`)
    return 2
  }
}
