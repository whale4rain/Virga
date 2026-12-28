import { runServerCommand, terminalIo } from '@tnega/cli/server-command'
import { virga, type VirgaOptions } from './index.js'

const USAGE = `virga: tnega's server with the super-agent Desk

Usage: virga server <command>

The \`tnega server\` commands init, start, user, invite and pair work here with
the same settings (server.env); \`start\` also mounts the Desk. \`deploy\` is
not offered: its image runs tnega alone. See docs/guide.md.
Settings it reads: VIRGA=off, VIRGA_SOURCES=slack,feishu|lark,mail,calendar,
VIRGA_GITHUB_API (GitHub Enterprise's REST API), VIRGA_ALLOW_PRIVATE_HOSTS=1
(mail and calendar Sources may name hosts on the server's own network).
`

/** `virga server …`: tnega's server command, with the Desk mounted on \`start\`. */
export async function main(argv: readonly string[], options: VirgaOptions = {}): Promise<number> {
  const [command, ...rest] = argv
  if (command !== 'server') {
    process.stdout.write(USAGE)
    return command === undefined || command === 'help' || command === '--help' ? 0 : 2
  }
  if (rest[0] === 'deploy') {
    process.stdout.write('error: virga server deploy is not offered yet: tnega\'s image runs tnega alone, without the Desk. Run `virga server start` on the host (docs/guide.md).\n')
    return 2
  }
  try {
    return await runServerCommand(rest, terminalIo(), process.env, { extensions: [virga(options)] })
  } catch (error) {
    process.stdout.write(`error: ${error instanceof Error ? error.message : String(error)}\n`)
    return 2
  }
}
