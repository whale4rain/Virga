import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['tnega/**', '**/dist/**', '**/node_modules/**', 'coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    languageOptions: {
      globals: {
        AbortController: 'readonly', AbortSignal: 'readonly', HTMLDialogElement: 'readonly', HTMLElement: 'readonly',
        console: 'readonly', document: 'readonly', fetch: 'readonly', localStorage: 'readonly', location: 'readonly',
        matchMedia: 'readonly', navigator: 'readonly', setInterval: 'readonly', clearInterval: 'readonly',
        setTimeout: 'readonly', clearTimeout: 'readonly', window: 'readonly', URL: 'readonly', URLSearchParams: 'readonly',
      },
    },
  },
  {
    // Node scripts: the PR screenshots run Node, and their init script runs in the page.
    files: ['apps/web/scripts/**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', localStorage: 'readonly', URL: 'readonly' } },
  },
  {
    // The Desk's service worker runs in the browser's worker scope.
    files: ['apps/web/public/sw.js'],
    languageOptions: { globals: { self: 'readonly', URL: 'readonly' } },
  },
)
