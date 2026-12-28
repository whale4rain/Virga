import type { ReactNode } from 'react'

/**
 * The little markdown tnega writes (paragraphs, lists, headings, quotes,
 * code, bold, italics, links), drawn as React elements. No HTML is ever
 * parsed, and only http(s) and mailto links become links.
 */

type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h'; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'ul' | 'ol'; items: string[]; start?: number }

export function blocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const out: Block[] = []
  let paragraph: string[] = []
  const flush = () => {
    if (paragraph.length) out.push({ kind: 'p', text: paragraph.join('\n') })
    paragraph = []
  }
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    if (/^\s*```/.test(line)) {
      flush()
      const code: string[] = []
      for (i += 1; i < lines.length && !/^\s*```/.test(lines[i] ?? ''); i += 1) code.push(lines[i] ?? '')
      out.push({ kind: 'code', text: code.join('\n') })
      continue
    }
    const heading = /^\s{0,3}#{1,6}\s+(.*)$/.exec(line)
    if (heading) { flush(); out.push({ kind: 'h', text: heading[1] ?? '' }); continue }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line)
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line)
    if (bullet || numbered) {
      flush()
      const kind = bullet ? 'ul' : 'ol'
      const last = out.at(-1)
      const item = (bullet ?? numbered)?.[1] ?? ''
      if (last && last.kind === kind) last.items.push(item)
      else out.push(kind === 'ol' ? { kind, items: [item], start: Number.parseInt(line.trim(), 10) || 1 } : { kind, items: [item] })
      continue
    }
    const quote = /^\s*>\s?(.*)$/.exec(line)
    if (quote) {
      flush()
      const last = out.at(-1)
      if (last?.kind === 'quote') last.text += `\n${quote[1] ?? ''}`
      else out.push({ kind: 'quote', text: quote[1] ?? '' })
      continue
    }
    if (!line.trim()) { flush(); continue }
    // A line that continues a list item belongs to it.
    const last = out.at(-1)
    if (paragraph.length === 0 && last && (last.kind === 'ul' || last.kind === 'ol') && /^\s{2,}\S/.test(line)) {
      last.items[last.items.length - 1] += ` ${line.trim()}`
      continue
    }
    paragraph.push(line)
  }
  flush()
  return out
}

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*|(?<![\w])_[^_\n]+_(?![\w]))|(\[[^\]\n]+\]\([^)\s]+\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g

function safeHref(href: string): string | undefined {
  return /^(https?:|mailto:)/i.test(href) ? href : undefined
}

export function inline(text: string, key = 'i', links = true): ReactNode[] {
  const nodes: ReactNode[] = []
  let at = 0
  let n = 0
  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0
    if (index > at) nodes.push(text.slice(at, index))
    const [whole, code, strong, em, link, url] = match
    const id = `${key}-${n++}`
    if (code) nodes.push(<code key={id}>{code.slice(1, -1)}</code>)
    else if (strong) nodes.push(<strong key={id}>{inline(strong.slice(2, -2), id, links)}</strong>)
    else if (em) nodes.push(<em key={id}>{inline(em.slice(1, -1), id, links)}</em>)
    else if (link) {
      const parts = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(link)
      const href = links ? safeHref(parts?.[2] ?? '') : undefined
      // A link's words never hold another link.
      nodes.push(href ? <a key={id} href={href} target="_blank" rel="noreferrer">{inline(parts?.[1] ?? '', id, false)}</a> : inline(parts?.[1] ?? link, id, false))
    } else if (url) nodes.push(links ? <a key={id} href={url} target="_blank" rel="noreferrer">{url}</a> : url)
    else nodes.push(whole)
    at = index + whole.length
  }
  if (at < text.length) nodes.push(text.slice(at))
  return nodes
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="d-md">
      {blocks(text).map((block, index) => {
        const key = `b${index}`
        switch (block.kind) {
          case 'p': return <p key={key}>{inline(block.text, key)}</p>
          case 'h': return <p key={key} className="d-md-h">{inline(block.text, key)}</p>
          case 'quote': return <blockquote key={key}>{inline(block.text, key)}</blockquote>
          case 'code': return <pre key={key}><code>{block.text}</code></pre>
          case 'ul': return <ul key={key}>{block.items.map((item, i) => <li key={i}>{inline(item, `${key}-${i}`)}</li>)}</ul>
          case 'ol': return <ol key={key} start={block.start}>{block.items.map((item, i) => <li key={i}>{inline(item, `${key}-${i}`)}</li>)}</ol>
        }
      })}
    </div>
  )
}
