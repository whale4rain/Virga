import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Served by `virga server start` at /virga/, on the tnega server's own origin.
export default defineConfig({
  base: '/virga/',
  plugins: [react()],
  server: {
    proxy: {
      '/api': process.env.TNEGA_API ?? 'http://127.0.0.1:8765',
    },
  },
})
