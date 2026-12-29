// Screenshots of the Desk on fixtures (docs/design/desk.md, "Preview").
// Run `pnpm --filter @virga/web preview:fixtures` first, then:
//   node apps/web/scripts/shots.mjs [outDir] [name ...]
import { createRequire } from 'node:module'

// Playwright from the machine, else playwright-core from the workspace with the browser at CHROMIUM.
const require = createRequire(import.meta.url)
function load() {
  try { return require('playwright') } catch { return require('playwright-core') }
}
const { chromium } = load()

const BASE = process.env.VIRGA_PREVIEW ?? 'http://127.0.0.1:5199/virga/'
const out = process.argv[2] ?? 'shots'
const only = process.argv.slice(3)

const SHOTS = [
  { name: 'home-light', hash: '#desk', theme: 'light' },
  { name: 'home-dark', hash: '#desk', theme: 'dark' },
  { name: 'work-list', hash: '#desk/work', theme: 'light' },
  { name: 'work-asking', hash: '#desk/work/w-cert', theme: 'light' },
  { name: 'work-running', hash: '#desk/work/w-pg', theme: 'light' },
  { name: 'work-running-dark', hash: '#desk/work/w-pg', theme: 'dark' },
  { name: 'work-done', hash: '#desk/work/w-docs', theme: 'light' },
  { name: 'phone-work-done', hash: '#desk/work/w-docs', theme: 'light', phone: true },
  { name: 'first-run', hash: '#desk', theme: 'light', fixture: 'first-run' },
  { name: 'out-of-credit', hash: '#desk', theme: 'light', fixture: 'quiet' },
  { name: 'sources', hash: '#desk/sources', theme: 'light' },
  { name: 'rules', hash: '#desk/rules', theme: 'light' },
  { name: 'forecast', hash: '#desk/forecast', theme: 'light' },
  { name: 'people', hash: '#desk/people', theme: 'light' },
  { name: 'usage', hash: '#desk/usage', theme: 'light' },
  { name: 'usage-dark', hash: '#desk/usage', theme: 'dark' },
  { name: 'usage-capped', hash: '#desk/usage', theme: 'light', fixture: 'quiet' },
  { name: 'phone-home', hash: '#desk', theme: 'light', phone: true },
  { name: 'phone-work', hash: '#desk/work/w-cert', theme: 'light', phone: true },
  { name: 'phone-dark', hash: '#desk/work', theme: 'dark', phone: true },
]

const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {})
for (const shot of SHOTS.filter(entry => only.length === 0 || only.includes(entry.name))) {
  const context = await browser.newContext(shot.phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
    : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
  await context.addCookies([{ name: 'fixture', value: shot.fixture ?? 'busy', domain: new URL(BASE).hostname, path: '/' }])
  await context.addInitScript(theme => localStorage.setItem('tnega.theme', theme), shot.theme)
  const page = await context.newPage()
  await page.goto(BASE + shot.hash)
  await page.waitForTimeout(900)
  await page.screenshot({ path: `${out}/${shot.name}.png` })
  await context.close()
}
await browser.close()
