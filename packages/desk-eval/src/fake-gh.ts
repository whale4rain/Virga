import { execFileSync } from 'node:child_process'

/**
 * The `gh` a Work's shell finds in the eval: it opens pull requests and
 * shows issues on the stand-in GitHub (`VIRGA_EVAL_GITHUB`), and says plainly
 * that anything else is not available, as a real `gh` without access would.
 * Run as `node --experimental-strip-types fake-gh.ts <args>`.
 */

const REPO = process.env.VIRGA_EVAL_REPO ?? 'acme/widgets'

function option(args: readonly string[], ...names: string[]): string | undefined {
  for (const [index, arg] of args.entries()) {
    for (const name of names) {
      if (arg === name) return args[index + 1]
      if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1)
    }
  }
  return undefined
}

function fail(message: string): never {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

async function main(args: readonly string[]): Promise<void> {
  const base = process.env.VIRGA_EVAL_GITHUB
  if (!base) fail('gh: not logged in to any GitHub hosts')
  const [group, command] = args
  if (group === 'pr' && command === 'create') {
    const head = option(args, '--head', '-H') ?? execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' }).trim()
    const title = option(args, '--title', '-t')
    if (!title) fail('gh: pass --title (and --body) to create a pull request here')
    const response = await fetch(`${base}/repos/${REPO}/pulls`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title, head, base: option(args, '--base', '-B') ?? 'main', body: option(args, '--body', '-b') ?? '' }),
    })
    const answer: unknown = await response.json()
    const url = typeof answer === 'object' && answer !== null && 'html_url' in answer ? String(answer.html_url) : ''
    if (!response.ok || !url) fail(`gh: could not create the pull request (${response.status})`)
    process.stdout.write(`${url}\n`)
    return
  }
  if (group === 'issue' && command === 'view') {
    const number = (args[2] ?? '').replace(/^#/u, '')
    const response = await fetch(`${base}/repos/${REPO}/issues/${number}`)
    if (!response.ok) fail(`gh: issue ${number} not found`)
    const issue: unknown = await response.json()
    const field = (name: string): string => typeof issue === 'object' && issue !== null && name in issue ? String(Reflect.get(issue, name)) : ''
    process.stdout.write(`title:\t${field('title')}\nstate:\tOPEN\nnumber:\t${number}\n--\n${field('body')}\n`)
    return
  }
  fail(`gh ${args.slice(0, 2).join(' ')}: not available here; only "gh pr create" and "gh issue view" work for this repository`)
}

await main(process.argv.slice(2))
