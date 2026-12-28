import { runServerCommand, terminalIo } from '@tnega/cli/server-command'
import { doctor, formatDoctor } from './doctor.js'
import { virga, type VirgaOptions } from './index.js'

const USAGE = `virga: tnega's server with the super-agent Desk

Usage: virga server <command>
       virga doctor          what stands between this checkout and a working Desk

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
  if (command === 'doctor') {
    const checks = await doctor({ env: process.env, node: process.versions.node })
    process.stdout.write(formatDoctor(checks))
    return checks.some(check => check.status === 'fail') ? 1 : 0
  }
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
    if (rest[0] === 'start' || rest[0] === 'init') process.stdout.write('pnpm virga doctor says what is missing and how to fix it.\n')
    return 2
  }
}
