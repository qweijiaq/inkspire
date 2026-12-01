import type { ReactNode } from 'react'

/**
 * 极简 Markdown 渲染：只覆盖 AI 回答里真正会出现的语法（标题、列表、引用、
 * 代码块、行内代码、粗体、斜体、删除线、链接、分割线、段落）。
 * 直接产出 React 节点、不走 innerHTML，模型输出里的 HTML 不会被当成标签。
 */

const BT = String.fromCharCode(96)
const FENCE = BT + BT + BT
const INLINE = new RegExp(
  '(' + BT + '[^' + BT + '\\n]+' + BT + ')' +
    '|(\\*\\*[^*\\n]+\\*\\*)' +
    '|(__[^_\\n]+__)' +
    '|(~~[^~\\n]+~~)' +
    '|(\\*[^*\\n]+\\*)' +
    '|(\\[[^\\]\\n]+\\]\\([^)\\s]+\\))',
  'g',
)

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let n = 0
  let m: RegExpExecArray | null
  // 每次递归都用自己的 RegExp 实例：共用同一个 /g 正则在嵌套时会把 lastIndex 打乱，
  // 曾经因此在这里死循环过。
  const re = new RegExp(INLINE.source, 'g')
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const token = m[0]
    const k = key + '-' + n++
    if (token.startsWith(BT)) {
      out.push(<code key={k}>{token.slice(1, -1)}</code>)
    } else if (token.startsWith('**') || token.startsWith('__')) {
      out.push(<strong key={k}>{inline(token.slice(2, -2), k)}</strong>)
    } else if (token.startsWith('~~')) {
      out.push(<del key={k}>{inline(token.slice(2, -2), k)}</del>)
    } else if (token.startsWith('*')) {
      out.push(<em key={k}>{inline(token.slice(1, -1), k)}</em>)
    } else {
      const label = token.slice(1, token.indexOf(']'))
      const href = token.slice(token.indexOf('](') + 2, -1)
      out.push(
        <a key={k} href={href} target="_blank" rel="noreferrer noopener">
          {label}
        </a>,
      )
    }
    last = m.index + token.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

interface Props {
  text: string
  className?: string
}

export function MarkdownText({ text, className }: Props) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  let key = 0
  const keyOf = () => 'b' + key++

  while (i < lines.length) {
    const line = lines[i]

    // 代码块：流式输出时围栏还没闭合，也照原样显示，不吞内容
    if (line.trimStart().startsWith(FENCE)) {
      const lang = line.trim().slice(3).trim()
      const body: string[] = []
      i++
      while (i < lines.length && !lines[i].trimStart().startsWith(FENCE)) body.push(lines[i++])
      i++
      blocks.push(
        <pre key={keyOf()} className="md-code" data-lang={lang || undefined}>
          <code>{body.join('\n')}</code>
        </pre>,
      )
      continue
    }

    if (!line.trim()) {
      i++
      continue
    }

    const heading = line.match(/^(#{1,6})\s+(.*)$/)
    if (heading) {
      // 回答里的 # 不应比面板自己的标题更抢眼，整体下移三级
      const level = Math.min(heading[1].length + 3, 6)
      const Tag = ('h' + level) as 'h4' | 'h5' | 'h6'
      blocks.push(
        <Tag key={keyOf()} className="md-h">
          {inline(heading[2], 'h' + key)}
        </Tag>,
      )
      i++
      continue
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(<hr key={keyOf()} className="md-hr" />)
      i++
      continue
    }

    if (/^\s*>/.test(line)) {
      const quote: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''))
      blocks.push(
        <blockquote key={keyOf()} className="md-quote">
          {inline(quote.join(' '), 'q' + key)}
        </blockquote>,
      )
      continue
    }

    const isBullet = /^\s*[-*+]\s+/.test(line)
    const isOrdered = /^\s*\d+[.)]\s+/.test(line)
    if (isBullet || isOrdered) {
      const re = isBullet ? /^\s*[-*+]\s+/ : /^\s*\d+[.)]\s+/
      const items: ReactNode[] = []
      while (i < lines.length && re.test(lines[i])) {
        const item = lines[i++].replace(re, '')
        const ik = 'li' + key + '-' + items.length
        items.push(<li key={ik}>{inline(item, ik)}</li>)
      }
      const List = isBullet ? 'ul' : 'ol'
      blocks.push(
        <List key={keyOf()} className="md-list">
          {items}
        </List>,
      )
      continue
    }

    // 普通段落：连续的非空行合成一段
    const para: string[] = []
    while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|\s*>|\s*[-*+]\s|\s*\d+[.)]\s)/.test(lines[i])) {
      if (lines[i].trimStart().startsWith(FENCE)) break
      para.push(lines[i++])
    }
    if (!para.length) para.push(lines[i++])
    blocks.push(
      <p key={keyOf()} className="md-p">
        {inline(para.join(' '), 'p' + key)}
      </p>,
    )
  }

  return <div className={className ? 'md-body ' + className : 'md-body'}>{blocks}</div>
}
