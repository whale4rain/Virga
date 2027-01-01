import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { answer, scene, type FixtureName } from './fixtures/desk'

/**
 * `VIRGA_FIXTURES=1`: answer `/api/*` from made-up Desks (fixtures/desk.ts) so
 * the screen runs without a server. The `fixture` cookie picks the scene.
 */
function fixtures(): Plugin {
  const started = Date.now()
  const pick = (cookie: string | undefined): FixtureName => {
    const name = /(?:^|;\s*)fixture=([\w-]+)/.exec(cookie ?? '')?.[1]
    return name === 'first-run' || name === 'quiet' || name === 'many' ? name : 'busy'
  }
  return {
    name: 'virga-fixtures',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url ?? ''
        if (!path.startsWith('/api/')) return next()
        const name = pick(req.headers.cookie)
        if (/\/stream(\?|$)/.test(path)) {
          res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
          res.write(': fixtures\n\n')
          // A Work's thread at work: one step, as the project stream says it.
          if (path.includes('/api/projects/')) res.write(`data: ${JSON.stringify({ type: 'activity', agentId: 'th-pg', text: 'Running pg_upgrade --check on the copy' })}\n\n`)
          const beat = setInterval(() => res.write(`data: ${JSON.stringify({ type: 'heartbeat', at: Date.now() })}\n\n`), 15_000)
          req.on('close', () => clearInterval(beat))
          return
        }
        const reply = answer(scene(name, started), req.method ?? 'GET', path)
        if (!reply) return next()
        res.writeHead(reply.status, { 'content-type': 'application/json' })
        res.end(JSON.stringify(reply.body))
      })
    },
  }
}

// Served by `virga server start` at /virga/, on the tnega server's own origin.
export default defineConfig({
  base: '/virga/',
  plugins: [react(), ...(process.env.VIRGA_FIXTURES ? [fixtures()] : [])],
  server: {
    proxy: process.env.VIRGA_FIXTURES ? {} : {
      '/api': process.env.TNEGA_API ?? 'http://127.0.0.1:8765',
    },
  },
})
