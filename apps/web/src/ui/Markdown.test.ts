// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it } from 'vitest'
import { blocks, Markdown } from './Markdown'

afterEach(cleanup)

it('splits paragraphs, lists, quotes and code', () => {
  expect(blocks('Hi\nthere\n\n- one\n- two\n\n1. a\n> q\n```\nx < y\n```').map(block => block.kind)).toEqual(['p', 'ul', 'ol', 'quote', 'code'])
})

it('draws bold, code and safe links, and never a javascript: link or raw HTML', () => {
  const { container } = render(createElement(Markdown, { text: '**PR #218** waits: `npm test` [open](https://github.com/a/b) [bad](javascript:alert(1)) <b>x</b>' }))
  expect(container.querySelector('strong')?.textContent).toBe('PR #218')
  expect(container.querySelector('code')?.textContent).toBe('npm test')
  expect([...container.querySelectorAll('a')].map(link => link.getAttribute('href'))).toEqual(['https://github.com/a/b'])
  expect(container.querySelector('b')).toBeNull()
  expect(container.textContent).toContain('<b>x</b>')
})

it('keeps underscores inside words, such as tool names, as text', () => {
  const { container } = render(createElement(Markdown, { text: 'Use work_ack, then topic_follow; _this_ leans.' }))
  expect([...container.querySelectorAll('em')].map(node => node.textContent)).toEqual(['this'])
  expect(container.textContent).toContain('work_ack, then topic_follow')
})
