import { readFile, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join, resolve, sep } from 'node:path'
import type { Context } from '@tnega/core'
import { sendError } from '@tnega/web-kit'

/** Where the Desk screen is served: `<server>/virga/`. */
export const VIRGA_WEB_PATH = '/virga/'

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
}

/** The file a path under {@link VIRGA_WEB_PATH} names, inside `root`; the page itself for anything else. */
export function webFile(root: string, pathname: string): string | undefined {
  let relative: string
  try {
    relative = decodeURIComponent(pathname.slice(VIRGA_WEB_PATH.length)) || 'index.html'
  } catch {
    return undefined
  }
  const base = resolve(root)
  const file = resolve(base, relative)
  return file === base || file.startsWith(`${base}${sep}`) ? file : undefined
}

async function serve(req: IncomingMessage, res: ServerResponse, root: string, pathname: string): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'method not allowed')
  let file = webFile(root, pathname)
  if (!file) return sendError(res, 400, 'not a path under /virga/')
  const info = await stat(file).catch(() => undefined)
  if (!info?.isFile()) file = join(root, 'index.html')
  const body = await readFile(file).catch(() => undefined)
  if (!body) return sendError(res, 404, 'the Desk screen is not built: run pnpm build in Virga')
  res.writeHead(200, {
    'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': body.byteLength,
    // The page and the service worker are read fresh, so an update reaches an installed Desk.
    'cache-control': file.endsWith('index.html') || file.endsWith('sw.js') ? 'no-cache' : 'public, max-age=3600',
  })
  res.end(req.method === 'HEAD' ? undefined : body)
}

/** Serves the built Desk screen (`apps/web/dist`) at {@link VIRGA_WEB_PATH}, on the server's own origin so its sign-in cookie counts. */
export const virgaWeb = {
  name: 'virga:web',
  inject: ['webServer'],
  apply(ctx: Context, config: { root: string }) {
    const web = ctx.get('webServer')
    for (const method of ['GET', 'HEAD'] as const) {
      ctx.fiber.effect(() => web.register({ kind: 'prefix', method, path: VIRGA_WEB_PATH, handler: (req, res, url) => serve(req, res, config.root, url.pathname) }), `virga web ${method}`)
    }
    ctx.fiber.effect(() => web.register({ kind: 'exact', method: 'GET', path: '/virga', handler: (_req, res) => { res.writeHead(302, { location: VIRGA_WEB_PATH }).end() } }), 'virga web redirect')
  },
}
