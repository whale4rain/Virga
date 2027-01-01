import { describe, expect, it } from 'vitest'
import { localExecutionProvider } from '@tnega/process-local'
import { terminalEnvironment } from '@tnega/terminal-local'
import { childEnvironment, terminalsWithoutServerKeys, withoutServerKeys } from '../src/child-env.js'

describe("commands without the server's keys", () => {
  it('drops key names, the database URL and any value holding a secret, keeps the rest and the request own', () => {
    const env = childEnvironment({
      PATH: '/usr/bin', HOME: '/home/a', DEEPSEEK_API_KEY: 'sk-1234567890', GH_TOKEN: 'ghp_x', TNEGA_MASTER_KEY: 'm',
      DATABASE_URL: 'postgres://u:p@h/db', GITHUB_PAT: 'p', DB_PASSWORD: 'pw', NOTE: 'uses hunter2hunter2 here', VIRGA_SMTP_URL: 'smtps://me:secret@mail.example', SOME_LINK: 'https://example.com/a@b',
    }, { GITHUB_TOKEN: 'the-person-own' }, ['hunter2hunter2', 'short'])
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/a', SOME_LINK: 'https://example.com/a@b', GITHUB_TOKEN: 'the-person-own' })
  })

  it("starts a shell that can't read the server's key, and stops doing so once undone", async () => {
    process.env.VIRGA_TEST_SERVER_KEY = 'server-key-value'
    const provider = localExecutionProvider
    const undo = withoutServerKeys(() => [])
    try {
      const result = await provider.runShell({ command: 'echo "[$VIRGA_TEST_SERVER_KEY][$OWN_TOKEN]"', cwd: process.cwd(), env: { OWN_TOKEN: 'mine' } })
      expect(result.stdout.trim()).toBe('[][mine]')
    } finally {
      undo()
    }
    const after = await provider.runShell({ command: 'echo "[$VIRGA_TEST_SERVER_KEY]"', cwd: process.cwd() })
    expect(after.stdout.trim()).toBe('[server-key-value]')
    delete process.env.VIRGA_TEST_SERVER_KEY
  })

  it("opens Workbench terminals without the server's keys, and with them once undone", () => {
    const env = { PATH: '/usr/bin', DEEPSEEK_API_KEY: 'sk-1234567890', NOTE: 'has hunter2hunter2' }
    const undo = terminalsWithoutServerKeys(() => ['hunter2hunter2'])
    try {
      expect(terminalEnvironment(env)).toEqual({ PATH: '/usr/bin' })
    } finally {
      undo()
    }
    expect(terminalEnvironment(env)).toEqual(env)
  })
})
