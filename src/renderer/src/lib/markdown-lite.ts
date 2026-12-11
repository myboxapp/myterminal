/**
 * A small Markdown subset for AI answers: fenced code blocks, paragraphs,
 * bullet and numbered lists, headings, inline code and bold. It returns plain
 * data rendered by Vue templates, so model output is never parsed as HTML.
 */

export type Span = { kind: 'text' | 'code' | 'bold'; text: string }

export type Block =
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'heading'; spans: Span[] }
  | { kind: 'para'; spans: Span[] }
  | { kind: 'list'; ordered: boolean; items: Span[][] }

export function parseInline(text: string): Span[] {
  const spans: Span[] = []
  const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)/g
  let last = 0
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > last) spans.push({ kind: 'text', text: text.slice(last, index) })
    const token = match[0]
    spans.push(
      token.startsWith('`')
        ? { kind: 'code', text: token.slice(1, -1) }
        : { kind: 'bold', text: token.slice(2, -2) }
    )
    last = index + token.length
  }
  if (last < text.length) spans.push({ kind: 'text', text: text.slice(last) })
  return spans
}

const BULLET = /^\s*[-*•]\s+(.*)$/
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/
const HEADING = /^#{1,6}\s+(.*)$/
const FENCE = /^\s*```\s*([\w+-]*)\s*$/

export function parseMarkdown(source: string): Block[] {
  const blocks: Block[] = []
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  let para: string[] = []
  let list: { ordered: boolean; items: Span[][] } | null = null

  const flush = (): void => {
    if (para.length) blocks.push({ kind: 'para', spans: parseInline(para.join('\n')) })
    para = []
    if (list) blocks.push({ kind: 'list', ...list })
    list = null
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    const fence = FENCE.exec(line)
    if (fence) {
      flush()
      const code: string[] = []
      i++
      while (i < lines.length && !FENCE.test(lines[i] ?? '')) code.push(lines[i++] ?? '')
      blocks.push({ kind: 'code', lang: fence[1] ?? '', text: code.join('\n') })
      continue
    }
    if (!line.trim()) {
      flush()
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      flush()
      blocks.push({ kind: 'heading', spans: parseInline(heading[1] ?? '') })
      continue
    }
    const bullet = BULLET.exec(line)
    const numbered = bullet ? null : NUMBERED.exec(line)
    if (bullet || numbered) {
      const ordered = !!numbered
      if (para.length) {
        blocks.push({ kind: 'para', spans: parseInline(para.join('\n')) })
        para = []
      }
      if (list && list.ordered !== ordered) {
        blocks.push({ kind: 'list', ...list })
        list = null
      }
      list ??= { ordered, items: [] }
      list.items.push(parseInline((bullet ?? numbered)?.[1] ?? ''))
      continue
    }
    if (list) {
      // A continuation line of the last list item.
      const items = list.items
      const lastItem = items[items.length - 1]
      if (lastItem && /^\s+/.test(line)) {
        lastItem.push({ kind: 'text', text: ' ' }, ...parseInline(line.trim()))
        continue
      }
      blocks.push({ kind: 'list', ...list })
      list = null
    }
    para.push(line)
  }
  flush()
  return blocks
}
