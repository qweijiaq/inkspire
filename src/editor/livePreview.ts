import { syntaxTree } from '@codemirror/language'
import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from '@codemirror/view'
import { StateField, type EditorState, type Range, type Transaction } from '@codemirror/state'
import { FIGURE_LABEL, parseFigureBlock, renderFigureSvg } from '../lib/figures'
import { renderKatexHtml, whenKatexReady } from '../lib/katexLoader'
import { assetUrl } from '../lib/assets'

type Deco = Range<Decoration>

export interface TableEditPayload {
  from: number
  to: number
  rows: string[][]
  aligns: string[]
}

export interface MermaidEditPayload {
  from: number
  to: number
  code: string
}

interface Options {
  resolvedTitles?: () => Set<string>
  onEditTable?: (payload: TableEditPayload) => void
  onEditMermaid?: (payload: MermaidEditPayload) => void
  onTocJump?: (line: number) => void
}

/** 行内实时渲染：非活动行隐藏 Markdown 语法标记，活动行保持源码便于编辑 */
export function livePreview(opts: Options = {}) {
  const plugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet

      constructor(view: EditorView) {
        this.decorations = build(view, opts)
      }

      update(update: ViewUpdate) {
        if (update.docChanged || update.viewportChanged || update.selectionSet) {
          this.decorations = build(update.view, opts)
        }
      }
    },
    {
      decorations: (v) => v.decorations,
    },
  )
  // 隐藏的语法标记作为原子区间：光标不会掉进 # / ** 里面，编辑不会破坏结构
  return [plugin, tableField(opts.onEditTable, opts.onEditMermaid, opts.onTocJump)]
}

/** H2 编号只取决于"文档开头到可见行"的文本：用这段前缀做 key，避免拿整篇 doc 当 key 把内存撑大 */
const H2_CACHE_LIMIT = 32
/** 前缀超过 64KB 就不再缓存，否则每次重扫都要复制一大段文本 */
const H2_CACHE_MAX_KEY = 64 * 1024
const h2Cache = new Map<string, Map<number, number>>()

/** 取到 lineNumber 为止的 ## 编号；命中缓存时刷新最近使用顺序（LRU） */
function h2NumbersUpTo(doc: EditorState['doc'], lineNumber: number): Map<number, number> {
  const limit = Math.min(Math.max(1, lineNumber), doc.lines)
  const endPos = doc.line(limit).to
  const key = endPos > H2_CACHE_MAX_KEY ? '' : doc.sliceString(0, endPos)
  if (key) {
    const hit = h2Cache.get(key)
    if (hit) {
      // 重新插入一次，Map 的迭代顺序就变成最近使用顺序
      h2Cache.delete(key)
      h2Cache.set(key, hit)
      return hit
    }
  }
  const numbers = new Map<number, number>()
  for (let n = 1; n <= limit; n++) {
    if (/^##\s+/.test(doc.line(n).text)) numbers.set(n, numbers.size + 1)
  }
  if (key) {
    h2Cache.set(key, numbers)
    while (h2Cache.size > H2_CACHE_LIMIT) {
      const oldest = h2Cache.keys().next().value
      if (oldest === undefined) break
      h2Cache.delete(oldest)
    }
  }
  return numbers
}

function build(view: EditorView, opts: Options): DecorationSet {
  const decos: Deco[] = []
  const { state } = view
  const doc = state.doc

  const maxVisibleLine = Math.max(
    ...view.visibleRanges.map((range) => doc.lineAt(Math.min(range.to, doc.length)).number),
    1,
  )
  const h2Numbers = h2NumbersUpTo(doc, maxVisibleLine)

  const activeLines = new Set<number>()
  for (const r of state.selection.ranges) {
    const a = doc.lineAt(r.from).number
    const b = doc.lineAt(r.to).number
    for (let n = a; n <= b; n++) activeLines.add(n)
  }

  const codeLines = new Set<number>()
  for (const range of view.visibleRanges) {
    syntaxTree(state).iterate({
      from: range.from,
      to: range.to,
      enter: (node) => {
        if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
          const a = doc.lineAt(node.from).number
          const b = doc.lineAt(node.to).number
          for (let n = a; n <= b; n++) codeLines.add(n)
        }
      },
    })
  }

  const resolved = opts.resolvedTitles?.()

  const firstLine = doc.line(1).text.trim()
  let fmEnd = 0
  if (firstLine === '---') {
    const limit = Math.min(doc.lines, 80)
    for (let n = 2; n <= limit; n++) {
      if (doc.line(n).text.trim() === '---') {
        fmEnd = n
        break
      }
    }
  }

  const handled = new Set<number>()
  if (fmEnd > 0) {
    // 块级装饰必须由 StateField 提供；这里只负责跳过这些行的行内装饰。
    for (let n = 1; n <= fmEnd; n++) handled.add(n)
  }
  for (const range of view.visibleRanges) {
    let pos = range.from
    while (pos <= range.to) {
      const line = doc.lineAt(pos)
      if (handled.has(line.number)) {
        pos = line.to + 1
        continue
      }
      handled.add(line.number)
      decorateLine(line, decos, false, codeLines.has(line.number), resolved, line.number <= fmEnd, line.number > 1 ? doc.line(line.number - 1).text : '', calloutKindAt(doc, line.number), codeLines.has(line.number - 1), codeLines.has(line.number + 1), line.number < doc.lines ? doc.line(line.number + 1).text : '', h2Numbers.get(line.number))
      pos = line.to + 1
    }
  }

  return Decoration.set(decos, true)
}

function calloutKindAt(doc: EditorState['doc'], lineNumber: number): string {
  for (let n = lineNumber - 1; n >= 1 && n > lineNumber - 40; n--) {
    const text = doc.line(n).text
    if (!/^\s*>/.test(text)) break
    const body = text.replace(/^\s*>\s?/, '')
    const kind = body.match(/^\[!(\w+)\]/)?.[1]
    if (kind) return kind
  }
  return ''
}

function decorateLine(
  line: { from: number; to: number; number: number; text: string },
  decos: Deco[],
  active: boolean,
  isCode: boolean,
  resolved?: Set<string>,
  isFrontMatter = false,
  prevText = '',
  inheritedCallout = '',
  prevIsCode = false,
  nextIsCode = false,
  nextText = '',
  h2Number?: number,
) {
  const text = line.text
  const add = (from: number, to: number, value: Decoration) => decos.push(value.range(line.from + from, line.from + to))
  const addLine = (cls: string) => decos.push(Decoration.line({ class: cls }).range(line.from))
  if (isFrontMatter) {
    addLine(text.trim() === '---' ? 'cm-md-fm cm-md-fm-rule' : 'cm-md-fm')
    return
  }

  if (isCode) {
    const fence = text.match(/^\s*(```|~~~)\s*([\w+#.-]*)/)
    if (fence) {
      const isOpen = !prevIsCode
      if (isOpen) {
        decos.push(
          Decoration.line({
            class: 'cm-md-codeblock cm-md-code-open',
            attributes: { 'data-lang': (fence[2] || 'code').toLowerCase() },
          }).range(line.from),
        )
      } else {
        addLine('cm-md-codeblock cm-md-code-close')
      }
      if (!active) add(0, text.length, Decoration.replace({}))
    } else {
      addLine(`cm-md-codeblock${(!nextIsCode || /^\s*(```|~~~)/.test(nextText)) ? ' cm-md-code-last' : ''}`)
    }
    return
  }

  if (!text.trim()) {
    addLine('cm-md-blank')
    return
  }

  const fnDef = text.match(/^\s*\[\^([^\]]+)\]:\s*/)
  if (fnDef) {
    addLine('cm-md-footnote-def')
    if (!active) add(0, fnDef[0].length, Decoration.replace({}))
    return
  }
  if (/^\s*:\s+/.test(text)) {
    addLine('cm-md-def')
    const m = text.match(/^\s*:\s+/)?.[0].length ?? 0
    if (!active) add(0, m, Decoration.replace({}))
    return
  }
  if (/^\s*:\s+/.test(nextText)) addLine('cm-md-def-term')

  // 列表项行本身不能当 setext 下划线；否则空的 `- ` 会把上一行列表项变成标题
  const isListLine = /^\s*(?:[-*+]|\d+[.)])\s+/.test(text)
  const isPrevListLine = /^\s*(?:[-*+]|\d+[.)])\s+/.test(prevText)
  if ((/^=+\s*$/.test(text) || /^-{3,}\s*$/.test(text)) && !isListLine) {
    if (prevText.trim() && !isPrevListLine) {
      addLine('cm-md-setext-rule')
      if (!active) add(0, text.length, Decoration.replace({}))
      return
    }
  }
  if (/^=+\s*$/.test(nextText)) addLine('cm-md-h1-setext')
  else if (/^-{3,}\s*$/.test(nextText) && !isListLine) addLine('cm-md-h2-setext')

  const heading = text.match(/^(#{1,6})\s+/)
  if (heading) {
    const level = heading[1].length
    if (level === 2 && h2Number) {
      decos.push(Decoration.line({ class: 'cm-md-h2', attributes: { 'data-h2': String(h2Number) } }).range(line.from))
    } else {
      addLine(`cm-md-h${level}`)
    }
    if (!active) add(0, heading[0].length, Decoration.replace({}))
    const hid = text.match(/\s*\{#[^}]+\}\s*$/)
    if (hid && !active) add(hid.index ?? 0, text.length, Decoration.replace({}))
  }

  const quote = text.match(/^(\s*(?:>\s?)+)/)
  if (quote) {
    const marker = text.match(/^>\s*\[!(tip|note|warn|warning|info|danger)\]/i)
    const markerKind = marker ? marker[1].toLowerCase().replace('warning', 'warn') : ''
    const kind = markerKind || inheritedCallout
    if (kind) {
      const isEnd = !/^\s*>/.test(nextText)
      addLine(`cm-md-callout cm-md-callout-${kind}${markerKind ? ' cm-md-quote-start cm-md-callout-first' : ''}${isEnd ? ' cm-md-callout-last' : ''}`)
      const len = marker ? marker[0].length : quote[1].length
      if (!active) add(0, len, Decoration.replace({}))
      else add(0, len, Decoration.mark({ class: 'cm-md-marker' }))
    } else {
      const isStart = !/^\s*>/.test(prevText)
      const isEnd = !/^\s*>/.test(nextText)
      addLine(`cm-md-quote${isStart ? ' cm-md-quote-start cm-md-quote-first' : ''}${isEnd ? ' cm-md-quote-last' : ''}`)
      if (!active) add(0, quote[1].length, Decoration.replace({}))
      else add(0, quote[1].length, Decoration.mark({ class: 'cm-md-marker' }))
    }
  }

  if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(text)) {
    addLine('cm-md-hr')
    add(0, text.length, Decoration.replace({}))
    decos.push(Decoration.widget({ widget: new HrWidget(), side: 1 }).range(line.from + text.length))
    return
  }

  if (/^\s*\|.*\|\s*$/.test(text)) addLine('cm-md-table')

  const list = text.match(/^(\s*)([-*+]|\d+[.)])\s+/)
  let inlineStart = 0
  if (list) {
    const visualIndent = list[1].replace(/\t/g, '  ').length
    const indent = Math.min(3, Math.floor(visualIndent / 2))
    if (/^[-*+]$/.test(list[2])) {
      if (!active) add(0, list[0].length, Decoration.replace({}))
      addLine(`cm-md-list cm-md-list-${indent}`)
    } else {
      add(list[0].length - 1, list[0].length, Decoration.mark({ class: 'cm-md-marker' }))
      addLine(`cm-md-list-ol cm-md-list-${indent}`)
    }
    inlineStart = list[0].length
    if (!active) {
      // 任务列表：把 [ ] / [x] 变成彩色字符
      const task = text.slice(inlineStart).match(/^\[([ xX])\]\s/)
      if (task) add(inlineStart, inlineStart + task[0].length - 1, Decoration.mark({ class: 'cm-md-task' }))
    }
  }

  const occupied: { from: number; to: number }[] = []
  const overlaps = (from: number, to: number) => occupied.some((o) => from < o.to && to > o.from)

  const addReplace = (from: number, to: number) => {
    if (from >= to || overlaps(from, to)) return false
    occupied.push({ from, to })
    add(from, to, Decoration.replace({}))
    return true
  }
  const addMark = (from: number, to: number, cls: string, attrs?: Record<string, string>) => {
    if (from >= to) return
    add(from, to, Decoration.mark({ class: cls, attributes: attrs }))
  }

  const rest = text.slice(inlineStart)
  let m: RegExpExecArray | null

  // 图片 / 链接
  const linkRe = /(!?)\[([^\]\n]*)\]\(([^)\n]+)\)/g
  while ((m = linkRe.exec(rest))) {
    const from = inlineStart + m.index
    const to = from + m[0].length
    const labelStart = from + m[1].length + 1
    const labelEnd = labelStart + m[2].length
    if (overlaps(from, to)) continue
    if (m[1]) {
      const src = m[3]
      if (!active && (src.startsWith('assets/') || /^(https?:|data:image\/)/.test(src))) {
        occupied.push({ from, to })
        decos.push(Decoration.replace({ widget: new ImageWidget(src, m[2]) }).range(line.from + from, line.from + to))
      } else {
        addMark(from, to, 'cm-md-link')
      }
    } else {
      addMark(labelStart, labelEnd, 'cm-md-link', { 'data-href': m[3] })
      if (!active) {
        addReplace(from, labelStart)
        addReplace(labelEnd, to)
      }
    }
  }

  // Wiki 双链
  const wikiRe = /\[\[([^\]\n]+?)\]\]/g
  while ((m = wikiRe.exec(rest))) {
    const from = inlineStart + m.index
    const to = from + m[0].length
    if (overlaps(from, to)) continue
    const target = m[1].split('|')[0].split('#')[0].trim()
    const isResolved = !resolved || resolved.has(target.toLowerCase())
    addMark(from, to, `cm-md-wikilink${isResolved ? '' : ' unresolved'}`, { 'data-wikilink': target })
    if (!active) {
      addReplace(from, from + 2)
      addReplace(to - 2, to)
    }
  }

  // 粗斜体（***text*** / ___text___）
  const boldItalicRe = /(\*\*\*|___)([^*_\n]+?)\1/g
  while ((m = boldItalicRe.exec(rest))) {
    const from = inlineStart + m.index
    const to = from + m[0].length
    if (overlaps(from, to)) continue
    addMark(from + 3, to - 3, 'cm-md-bold cm-md-italic')
    if (!active) {
      addReplace(from, from + 3)
      addReplace(to - 3, to)
    }
  }

  // 粗体（**text** / __text__）
  const boldRe = /(\*\*|__)([^*_\n]+?)\1/g
  while ((m = boldRe.exec(rest))) {
    const from = inlineStart + m.index
    const to = from + m[0].length
    if (overlaps(from, to)) continue
    addMark(from + 2, to - 2, 'cm-md-bold')
    if (!active) {
      addReplace(from, from + 2)
      addReplace(to - 2, to)
    }
  }

  // 删除线
  const strikeRe = /~~([^~\n]+?)~~/g
  while ((m = strikeRe.exec(rest))) {
    const from = inlineStart + m.index
    const to = from + m[0].length
    if (overlaps(from, to)) continue
    addMark(from + 2, to - 2, 'cm-md-strike')
    if (!active) {
      addReplace(from, from + 2)
      addReplace(to - 2, to)
    }
  }

  // 高亮 ==text==
  const markRe = /==([^=\n]+?)==/g
  while ((m = markRe.exec(rest))) {
    const from = inlineStart + m.index
    const to = from + m[0].length
    if (overlaps(from, to)) continue
    addMark(from + 2, to - 2, 'cm-md-highlight')
    if (!active) {
      addReplace(from, from + 2)
      addReplace(to - 2, to)
    }
  }

  // 上标 ^text^
  const supRe = /\^([^^\n]+?)\^/g
  while ((m = supRe.exec(rest))) {
    const from = inlineStart + m.index
    const to = from + m[0].length
    if (overlaps(from, to)) continue
    addMark(from + 1, to - 1, 'cm-md-sup')
    if (!active) {
      addReplace(from, from + 1)
      addReplace(to - 1, to)
    }
  }

  // 下标 ~text~（避开 ~~删除线~~）
  const subRe = /(?<!~)~([^~\n]+?)~(?!~)/g
  while ((m = subRe.exec(rest))) {
    const from = inlineStart + m.index
    const to = from + m[0].length
    if (overlaps(from, to)) continue
    addMark(from + 1, to - 1, 'cm-md-sub')
    if (!active) {
      addReplace(from, from + 1)
      addReplace(to - 1, to)
    }
  }

  // 脚注引用 [^id]
  const fnRefRe = /\[\^([^\]\n]+)\]/g
  while ((m = fnRefRe.exec(rest))) {
    const from = inlineStart + m.index
    const to = from + m[0].length
    if (overlaps(from, to)) continue
    addMark(from, to, 'cm-md-footnote-ref', { 'data-fn': m[1] })
    if (!active) {
      addReplace(from, from + 2)
      addReplace(to - 1, to)
    }
  }

  // 裸链接
  const bareRe = /(^|[\s(])(https?:\/\/[^\s<)]+)/g
  while ((m = bareRe.exec(rest))) {
    const start = inlineStart + m.index + m[1].length
    const to = start + m[2].length
    if (overlaps(start, to)) continue
    addMark(start, to, 'cm-md-link', { 'data-href': m[2] })
  }

  // HTML 行内：kbd
  const kbdRe = /<kbd>([^<\n]+?)<\/kbd>/gi
  while ((m = kbdRe.exec(rest))) {
    const from = inlineStart + m.index
    const to = from + m[0].length
    if (overlaps(from, to)) continue
    addMark(from + 5, to - 6, 'cm-md-kbd')
    if (!active) {
      addReplace(from, from + 5)
      addReplace(to - 6, to)
    }
  }

  // Emoji shortcode
  const emojiRe = /:([a-z0-9_+-]+):/g
  while ((m = emojiRe.exec(rest))) {
    const ch = EMOJI[m[1]]
    if (!ch) continue
    const from = inlineStart + m.index
    const to = from + m[0].length
    if (overlaps(from, to)) continue
    if (!active) {
      occupied.push({ from, to })
      decos.push(Decoration.replace({ widget: new EmojiWidget(ch) }).range(line.from + from, line.from + to))
    }
  }

  // 行内代码
  const codeRe = /`([^`\n]+)`/g
  while ((m = codeRe.exec(rest))) {
    const from = inlineStart + m.index
    const to = from + m[0].length
    if (overlaps(from, to)) continue
    addMark(from + 1, to - 1, 'cm-md-inline-code')
    if (!active) {
      addReplace(from, from + 1)
      addReplace(to - 1, to)
    }
  }

  // 斜体（*text* / _text_）
  const italicRe = /(?<![\w*_])([*_])([^*_\n]+?)\1(?![\w*_])/g
  while ((m = italicRe.exec(rest))) {
    const from = inlineStart + m.index
    const to = from + m[0].length
    if (overlaps(from, to)) continue
    addMark(from + 1, to - 1, 'cm-md-italic')
    if (!active) {
      addReplace(from, from + 1)
      addReplace(to - 1, to)
    }
  }

  // 行内公式 $...$
  const mathRe = /(?<!\$)\$([^$\n]+?)\$(?!\$)/g
  while ((m = mathRe.exec(rest))) {
    const from = inlineStart + m.index
    const to = from + m[0].length
    if (overlaps(from, to)) continue
    if (!active) {
      occupied.push({ from, to })
      decos.push(Decoration.replace({ widget: new MathWidget(m[1]) }).range(line.from + from, line.from + to))
    } else {
      addMark(from, to, 'cm-md-marker')
    }
  }

  // 引用中的提示卡语法
  if (quote) {
    const callout = text.match(/^>\s*\[!(tip|note|warn|warning|info|danger)\]/i)
    if (callout) add(0, callout[0].length, Decoration.mark({ class: 'cm-md-marker' }))
  }
}

export interface DocHeading {
  level: number
  text: string
  line: number
}

/** 按 doc 对象缓存：同一份文档多个 [TOC] / 滚动高亮复用同一次扫描 */
const docHeadingsCache = new WeakMap<object, DocHeading[]>()

/** 标题扫描结果：line 为 1-based 行号，[TOC] 与滚动大纲共用同一套数据 */
export function scanDocHeadings(doc: EditorState['doc']): DocHeading[] {
  const key = doc as unknown as object
  const cached = docHeadingsCache.get(key)
  if (cached) return cached
  const out: DocHeading[] = []
  let start = 1
  // 跳过 Front Matter，里面的 # 注释不是标题
  if (doc.line(1).text.trim() === '---') {
    const limit = Math.min(doc.lines, 80)
    for (let i = 2; i <= limit; i++) {
      if (doc.line(i).text.trim() === '---') {
        start = i + 1
        break
      }
    }
  }
  let fence: string | null = null
  for (let n = start; n <= doc.lines; n++) {
    const text = doc.line(n).text
    if (fence) {
      if (text.trim().startsWith(fence)) fence = null
      continue
    }
    const open = text.match(/^\s*(`{3,}|~{3,})/)
    if (open) {
      fence = open[1]
      continue
    }
    const h = text.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/)
    if (h) out.push({ level: h[1].length, text: h[2].replace(/\s*\{#[^}]+\}\s*$/, ''), line: n })
  }
  docHeadingsCache.set(key, out)
  return out
}

interface BlockEntry {
  from: number
  to: number
  /** 块级装饰；纯代码围栏不产生装饰，只作为增量重建的安全边界 */
  deco: Decoration | null
}

interface BlockState {
  entries: BlockEntry[]
  decos: DecorationSet
}

/** 单次改动超过这些量级就不再算窗口，直接全量扫 */
const FULL_SCAN_LINES = 400
const FULL_SCAN_CHARS = 8000

function blockStateOf(entries: BlockEntry[]): BlockState {
  const ranges = entries.filter((entry) => entry.deco).map((entry) => entry.deco!.range(entry.from, entry.to))
  return { entries, decos: Decoration.set(ranges, true) }
}

function tableField(
  onEditTable?: (payload: TableEditPayload) => void,
  onEditMermaid?: (payload: MermaidEditPayload) => void,
  onTocJump?: (line: number) => void,
) {
  /** 一次 build 内标题只扫一遍，多个 [TOC] 复用 */
  interface ScanCtx {
    headings?: DocHeading[]
  }

  /**
   * 只扫以 [startLine, endLine] 内的行开头的块；块体允许越过 endLine，保证整块一起重建。
   * 增量重建时窗口起点由旧块边界切开、落在顶层位置，所以不必从第 1 行扫起也能得到
   * 和全量扫描一致的结构。Front Matter 只在从第 1 行开始时判断。
   */
  const scanRange = (state: EditorState, startLine: number, endLine: number, ctx: ScanCtx): BlockEntry[] => {
    const doc = state.doc
    const entries: BlockEntry[] = []
    const limit = Math.min(Math.max(1, endLine), doc.lines)
    let n = Math.max(1, startLine)
    let plainFence: string | null = null
    let fenceStart = 0
    // Front Matter 的块级收起必须放在 StateField（ViewPlugin 不允许 block decoration）。
    if (n === 1 && doc.line(1).text.trim() === '---') {
      const limitFm = Math.min(doc.lines, 80)
      for (let i = 2; i <= limitFm; i++) {
        if (doc.line(i).text.trim() === '---') {
          entries.push({ from: doc.line(1).from, to: doc.line(i).to, deco: Decoration.replace({ block: true, widget: new FrontMatterWidget() }) })
          n = i + 1
          break
        }
      }
    }
    let mermaidSeq = 0
    while (n <= limit) {
      const line = doc.line(n)
      if (plainFence) {
        if (line.text.trim().startsWith(plainFence)) {
          entries.push({ from: doc.line(fenceStart).from, to: line.to, deco: null })
          plainFence = null
        }
        n++
        continue
      }
      const anyFence = line.text.match(/^\s*(`{3}|~~~)(.*)$/)
      if (anyFence && !/^\s*(mermaid|figure)\s*$/i.test(anyFence[2])) {
        plainFence = anyFence[1]
        fenceStart = n
        n++
        continue
      }
      const figureFence = line.text.match(/^\s*(`{3}|~~~)\s*figure\s*$/i)
      if (figureFence) {
        const mark = figureFence[1]
        const code: string[] = []
        let last = line
        let k = n + 1
        let found = false
        while (k <= doc.lines) {
          const cur = doc.line(k)
          if (new RegExp('^\\s*' + mark).test(cur.text)) {
            last = cur
            found = true
            break
          }
          code.push(cur.text)
          last = cur
          k++
        }
        if (found && last.number > n) {
          entries.push({
            from: line.from,
            to: last.to,
            deco: Decoration.replace({ block: true, widget: new FigureWidget(code.join('\n')) }),
          })
          n = last.number + 1
          continue
        }
      }
      const fence = line.text.match(/^\s*(`{3}|~~~)\s*mermaid\s*$/i)
      if (fence) {
        const mark = fence[1]
        const code: string[] = []
        let last = line
        let k = n + 1
        let found = false
        while (k <= doc.lines) {
          const cur = doc.line(k)
          if (new RegExp('^\\s*' + mark).test(cur.text)) {
            last = cur
            found = true
            break
          }
          code.push(cur.text)
          last = cur
          k++
        }
        if (found && last.number > n) {
          entries.push({
            from: line.from,
            to: last.to,
            deco: Decoration.replace({
              block: true,
              widget: new MermaidWidget(code.join('\n'), line.from, last.to, 'mmd-' + mermaidSeq++, onEditMermaid),
            }),
          })
          n = last.number + 1
          continue
        }
      }
      const oneLineMath = line.text.match(/^\s*\$\$(.+?)\$\$\s*$/)
      if (oneLineMath) {
        entries.push({ from: line.from, to: line.to, deco: Decoration.replace({ block: true, widget: new BlockMathWidget(oneLineMath[1]) }) })
        n++
        continue
      }
      if (line.text.trim() === '$$') {
        const body: string[] = []
        let last = line
        let k = n + 1
        while (k <= doc.lines) {
          const cur = doc.line(k)
          if (cur.text.trim() === '$$') {
            last = cur
            break
          }
          body.push(cur.text)
          last = cur
          k++
        }
        if (last.number > n && last.text.trim() === '$$') {
          entries.push({ from: line.from, to: last.to, deco: Decoration.replace({ block: true, widget: new BlockMathWidget(body.join('\n')) }) })
          n = last.number + 1
          continue
        }
      }
      if (line.text.trim() === '[TOC]') {
        // 标题索引整次 build 只算一次，多个 [TOC] 共用；标题变了由 rebuild 回退全量重建
        const headings = ctx.headings ?? (ctx.headings = scanDocHeadings(doc))
        entries.push({ from: line.from, to: line.to, deco: Decoration.replace({ block: true, widget: new TocWidget(headings, onTocJump) }) })
        n++
        continue
      }
      if (!/^\s*\|.*\|\s*$/.test(line.text)) {
        n++
        continue
      }
      const next = n < doc.lines ? doc.line(n + 1) : null
      if (!next || !/^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(next.text) || !next.text.includes('-')) {
        n++
        continue
      }
      const rows: string[][] = [splitRow(line.text)]
      let aligns: string[] = []
      let last = next
      let k = n + 1
      while (k <= doc.lines) {
        const cur = doc.line(k)
        if (!/^\s*\|.*\|\s*$/.test(cur.text)) break
        if (k === n + 1) {
          aligns = splitRow(cur.text).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''))
        } else {
          rows.push(splitRow(cur.text))
        }
        last = cur
        k++
      }
      if (rows.length) {
        entries.push({
          from: line.from,
          to: last.to,
          deco: Decoration.replace({ block: true, widget: new TableWidget(rows, aligns, line.from, last.to, onEditTable) }),
        })
      }
      n = k
    }
    // 围栏到文末都没闭合：记成一直延伸到末尾的块，后续增量窗口不要落进里面
    if (plainFence) entries.push({ from: doc.line(fenceStart).from, to: doc.line(doc.lines).to, deco: null })
    return entries
  }

  const buildFull = (state: EditorState): BlockState => blockStateOf(scanRange(state, 1, state.doc.lines, {}))

  /**
   * 改动行里出现 ATX 标题标记或围栏标记，说明标题集合可能变了：
   * [TOC] 依赖全文标题，这时必须回退全量重建，宁可多扫一次也不能让目录过期。
   */
  const touchesHeading = (doc: EditorState['doc'], from: number, to: number) => {
    const clamp = (pos: number) => Math.max(0, Math.min(pos, doc.length))
    const first = doc.lineAt(clamp(from)).number
    const last = doc.lineAt(clamp(to)).number
    for (let n = first; n <= last; n++) {
      const text = doc.line(n).text
      if (/^ {0,3}#{1,6}\s/.test(text) || /^\s*(`{3,}|~{3,})/.test(text)) return true
    }
    return false
  }

  const rebuild = (value: BlockState, tr: Transaction): BlockState => {
    const doc = tr.state.doc
    let fromB = -1
    let toB = -1
    let headingChanged = false
    tr.changes.iterChangedRanges((fromA, toA, nextFrom, nextTo) => {
      if (fromB < 0) {
        fromB = nextFrom
        toB = nextTo
      } else {
        fromB = Math.min(fromB, nextFrom)
        toB = Math.max(toB, nextTo)
      }
      if (!headingChanged) {
        headingChanged = touchesHeading(tr.startState.doc, fromA, toA) || touchesHeading(tr.state.doc, nextFrom, nextTo)
      }
    })
    if (fromB < 0) return value
    if (headingChanged) return buildFull(tr.state)
    const changeFrom = Math.min(fromB, doc.length)
    const changeTo = Math.min(Math.max(toB, changeFrom), doc.length)
    // 大段粘贴 / 整篇替换：窗口没有意义，全量更稳
    if (changeTo - changeFrom > FULL_SCAN_CHARS) return buildFull(tr.state)
    const startLine = doc.lineAt(changeFrom).number
    const endLine = doc.lineAt(changeTo).number
    if (endLine - startLine > FULL_SCAN_LINES) return buildFull(tr.state)
    // 旧块整体映射到新坐标；与改动相交的块重新扫描，不相交的原样保留
    const mapped: BlockEntry[] = value.entries.map((entry) => ({
      from: tr.changes.mapPos(entry.from, -1),
      to: tr.changes.mapPos(entry.to, 1),
      deco: entry.deco,
    }))
    let winFrom = doc.line(startLine).from
    let winTo = doc.line(endLine).to
    let grew = true
    while (grew) {
      grew = false
      for (const entry of mapped) {
        if (entry.from > winTo || entry.to < winFrom) continue
        // 块级替换装饰必须整块重建，否则跨窗口的围栏 / 表格会被切断
        if (entry.from < winFrom) {
          winFrom = entry.from
          grew = true
        }
        if (entry.to > winTo) {
          winTo = entry.to
          grew = true
        }
      }
    }
    if (winFrom <= 0 && winTo >= doc.length) return buildFull(tr.state)
    const fresh = scanRange(tr.state, doc.lineAt(winFrom).number, doc.lineAt(winTo).number, {})
    // 窗口末尾的块可能继续向后延伸（比如刚粘进来的表格），右侧旧块必须让位
    let ownedTo = winTo
    for (const entry of fresh) if (entry.to > ownedTo) ownedTo = entry.to
    const kept = mapped.filter((entry) => entry.to < winFrom || entry.from > ownedTo)
    return blockStateOf([...kept, ...fresh].sort((left, right) => left.from - right.from))
  }

  return StateField.define<BlockState>({
    create: (state) => buildFull(state),
    update: (value, tr) => (tr.docChanged ? rebuild(value, tr) : value),
    provide: (field) => EditorView.decorations.from(field, (value) => value.decos),
  })
}

function splitRow(text: string): string[] {
  const inner = text.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells: string[] = []
  let buf = ''
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (ch === '\\' && inner[i + 1] === '|') {
      buf += '|'
      i++
    } else if (ch === '|') {
      cells.push(buf.trim())
      buf = ''
    } else buf += ch
  }
  cells.push(buf.trim())
  return cells
}

const CELL_TAG_WHITELIST = ['u', 'b', 'i', 'sub', 'sup', 'mark', 'code', 'strong', 'em', 's', 'del', 'br']

function escapeCellHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/**
 * 表格单元格的行内渲染：先整体做 HTML 转义，再放行少量安全标签和行内标记。
 * 之前直接删掉 * _ ` 会把 **粗体**、*斜体*、行内代码整段吃掉。
 */
function cellInlineHtml(cell: string): string {
  let html = escapeCellHtml(cell)
  // 用户写的 <u>…</u> 之类白名单标签先转义回来，其余标签保持字面量
  for (const tag of CELL_TAG_WHITELIST) {
    html = html.replace(new RegExp('&lt;(/?)' + tag + '&gt;', 'gi'), '<' + '$1' + tag + '>')
  }
  html = html
    .replace(/\*\*([^\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w*])\*([^\s*][^*\n]*?)\*(?![\w*])/g, '$1<em>$2</em>')
    .replace(/__([^\n_]+?)__/g, '<strong>$1</strong>')
    .replace(/(^|[^\w_])_([^\s_][^_\n]*?)_(?![\w_])/g, '$1<em>$2</em>')
    .replace(/~~([^\n]+?)~~/g, '<s>$1</s>')
    .replace(/==([^\n]+?)==/g, '<mark>$1</mark>')
    .replace(new RegExp('(^|[^`])`([^`\n]+?)`(?!`)', 'g'), '$1<code>$2</code>')
  return html
}

/** 块级 widget 的公共键盘行为：Tab 能进来，Esc 回到正文对应位置 */
function focusableBlock(el: HTMLElement, role: string, label: string, onActivate?: () => void) {
  el.tabIndex = 0
  el.setAttribute('role', role)
  el.setAttribute('aria-label', label)
  el.dataset.blockWidget = 'true'
  el.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      returnToEditor(el)
      return
    }
    if (onActivate && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault()
      event.stopPropagation()
      onActivate()
    }
  })
}

/**
 * 回到块首行：用 DOM 位置反查当前文档坐标，而不是用 widget 构建时记下的 from
 * （增量更新后 widget 上的 from 可能已经过期）。
 */
function returnToEditor(el: HTMLElement) {
  const view = EditorView.findFromDOM(el)
  if (!view) return
  let pos = view.state.selection.main.head
  try {
    pos = view.state.doc.lineAt(view.posAtDOM(el)).from
  } catch {
    pos = view.state.selection.main.head
  }
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) })
  view.focus()
}

/**
 * 取 widget 当前在文档里的坐标：widget 上的 from/to 是构建时的快照，
 * 上方内容增删后就偏了。用 DOM 反查起点，长度按快照差值推算
 * （块内被改过会整块重建，所以留下的 widget 内部长度不变）。
 */
function widgetBlockRange(el: HTMLElement, from: number, to: number): { from: number; to: number } {
  const view = EditorView.findFromDOM(el)
  if (!view) return { from, to }
  let start = from
  try {
    start = view.posAtDOM(el)
  } catch {
    return { from, to }
  }
  const end = Math.min(view.state.doc.length, start + Math.max(0, to - from))
  return { from: start, to: end }
}

class BlockMathWidget extends WidgetType {
  constructor(private expr: string) { super() }
  eq(other: BlockMathWidget) { return other.expr === this.expr }
  toDOM() {
    const wrap = document.createElement('div')
    wrap.className = 'cm-md-math-block'
    // KaTeX 尚未加载时先显示源码，加载完成后在同一个节点上重绘
    const paint = () => {
      try {
        const html = renderKatexHtml(this.expr, true)
        if (html === null) {
          wrap.textContent = this.expr
          return false
        }
        wrap.innerHTML = html
        return true
      } catch {
        wrap.textContent = this.expr
        return true
      }
    }
    if (!paint()) whenKatexReady(() => {
      if (wrap.isConnected && paint()) EditorView.findFromDOM(wrap)?.requestMeasure()
    })
    // 公式块可聚焦：Tab 能停在这里，Esc 回正文，避免编辑器把 Tab 全部吞掉
    focusableBlock(wrap, 'figure', '公式预览：按 Esc 返回正文')
    return wrap
  }
  ignoreEvent() { return true }
}

class TocWidget extends WidgetType {
  constructor(
    private headings: { level: number; text: string; line: number }[],
    private onJump?: (line: number) => void,
  ) {
    super()
  }
  eq(other: TocWidget) {
    return JSON.stringify(other.headings) === JSON.stringify(this.headings)
  }
  toDOM() {
    const wrap = document.createElement('div')
    wrap.className = 'cm-md-toc'
    const title = document.createElement('div')
    title.className = 'cm-md-toc-title'
    title.textContent = '目录'
    wrap.appendChild(title)
    if (!this.headings.length) {
      const empty = document.createElement('span')
      empty.textContent = '还没有标题，写下第一个 ## 小节吧。'
      wrap.appendChild(empty)
      return wrap
    }
    const list = document.createElement('div')
    list.className = 'cm-md-toc-list'
    this.headings.forEach((h) => {
      const item = document.createElement('button')
      item.type = 'button'
      item.className = `cm-md-toc-item level-${h.level}`
      item.dataset.line = String(h.line)
      item.textContent = h.text
      item.addEventListener('click', (e) => {
        e.preventDefault()
        this.onJump?.(h.line)
      })
      list.appendChild(item)
    })
    wrap.appendChild(list)
    ;(wrap as any).__inkspireToc = (line: number) => this.onJump?.(line)
    return wrap
  }
  ignoreEvent() {
    return false
  }
}

class FigureWidget extends WidgetType {
  constructor(private code: string) {
    super()
  }
  eq(other: FigureWidget) {
    return other.code === this.code
  }
  toDOM() {
    const wrap = document.createElement('div')
    wrap.className = 'cm-md-figure'
    const spec = parseFigureBlock(this.code)
    if (!spec) {
      wrap.innerHTML = '<div class="cm-md-figure-error">图解 JSON 解析失败，切到源码模式检查字段。</div>'
      return wrap
    }
    const head = document.createElement('div')
    head.className = 'cm-md-figure-head'
    head.innerHTML = `<span>${FIGURE_LABEL[spec.kind]}</span><em>AI 图解 · 源码可改</em>`
    const body = document.createElement('div')
    body.className = 'cm-md-figure-body'
    body.innerHTML = renderFigureSvg(spec)
    wrap.appendChild(head)
    wrap.appendChild(body)
    return wrap
  }
  ignoreEvent() {
    return true
  }
}

const mermaidCache = new Map<string, string>()

class MermaidWidget extends WidgetType {
  constructor(
    private code: string,
    private from: number,
    private to: number,
    private id: string,
    private onEdit?: (payload: MermaidEditPayload) => void,
  ) {
    super()
  }
  eq(other: MermaidWidget) {
    return other.code === this.code && other.from === this.from && other.to === this.to
  }
  toDOM() {
    const outer = document.createElement('div')
    outer.className = 'cm-md-block-wrap'
    const wrap = document.createElement('div')
    wrap.className = 'cm-md-mermaid'
    wrap.title = '点击直接编辑'
    const head = document.createElement('div')
    head.className = 'cm-md-mermaid-head'
    head.innerHTML = '<span>Mermaid 图解</span><em>点击编辑</em>'
    wrap.appendChild(head)
    const body = document.createElement('div')
    body.className = 'cm-md-mermaid-body'
    body.textContent = '正在绘制…'
    wrap.appendChild(body)
    const dark = document.documentElement.dataset.theme === 'night'
    const cacheKey = `${dark ? 'dark' : 'light'}:${this.code}`
    const cached = mermaidCache.get(cacheKey)
    if (cached) {
      body.innerHTML = cached
    } else {
      void import('mermaid')
        .then(async (mod) => {
          const mermaid = mod.default
          mermaid.initialize({ startOnLoad: false, theme: dark ? 'dark' : 'base', securityLevel: 'strict', fontFamily: 'inherit' })
          const { svg } = await mermaid.render(`ink-mermaid-${Date.now()}-${this.id}`, this.code)
          if (!body.isConnected) return
          body.innerHTML = svg
          mermaidCache.set(cacheKey, svg)
          while (mermaidCache.size > 30) mermaidCache.delete(mermaidCache.keys().next().value as string)
        })
        .catch(() => {
          if (body.isConnected) body.textContent = 'Mermaid 语法有误，切到源码模式检查一下。'
        })
    }
    const open = () => {
      const range = widgetBlockRange(wrap, this.from, this.to)
      this.onEdit?.({ from: range.from, to: range.to, code: this.code })
    }
    const edit = (e: Event) => {
      e.preventDefault()
      e.stopPropagation()
      open()
    }
    ;(wrap as any).__inkspireEdit = open
    wrap.addEventListener('mousedown', edit)
    // 可聚焦：Tab 进入，Esc 回正文，回车/空格打开源码编辑
    focusableBlock(wrap, 'figure', 'Mermaid 图解预览：按 Esc 返回正文，回车编辑源码', open)
    outer.appendChild(wrap)
    return outer
  }
  ignoreEvent() {
    return false
  }
}

class TableWidget extends WidgetType {
  constructor(
    private rows: string[][],
    private aligns: string[],
    private from: number,
    private to: number,
    private onEdit?: (payload: TableEditPayload) => void,
  ) {
    super()
  }
  eq(other: TableWidget) {
    return other.from === this.from && other.to === this.to && JSON.stringify(other.rows) === JSON.stringify(this.rows)
  }
  toDOM() {
    const outer = document.createElement('div')
    outer.className = 'cm-md-block-wrap'
    const wrap = document.createElement('div')
    wrap.className = 'cm-md-table-widget'
    wrap.title = '点击直接编辑'
    const table = document.createElement('table')
    const header = this.rows[0] ?? []
    const thead = document.createElement('thead')
    const htr = document.createElement('tr')
    header.forEach((cell, i) => {
      const th = document.createElement('th')
      // 保留 **粗体**、*斜体*、行内代码：只做安全转义，不再把标记字符删掉
      th.innerHTML = cellInlineHtml(cell)
      if (this.aligns[i]) th.style.textAlign = this.aligns[i]
      htr.appendChild(th)
    })
    thead.appendChild(htr)
    table.appendChild(thead)
    const tbody = document.createElement('tbody')
    this.rows.slice(1).forEach((row) => {
      const tr = document.createElement('tr')
      row.forEach((cell, i) => {
        const td = document.createElement('td')
        td.innerHTML = cellInlineHtml(cell)
        if (this.aligns[i]) td.style.textAlign = this.aligns[i]
        tr.appendChild(td)
      })
      tbody.appendChild(tr)
    })
    table.appendChild(tbody)
    wrap.appendChild(table)
    const hint = document.createElement('span')
    hint.className = 'cm-md-table-hint'
    hint.textContent = `${this.rows.length - 1} 行 × ${header.length} 列 · 点击直接编辑`
    wrap.appendChild(hint)
    let lastContext = 0
    let rightPressed = false
    wrap.addEventListener('pointerdown', (e) => {
      rightPressed = e.button !== 0 || e.buttons === 2 || e.ctrlKey
    })
    wrap.addEventListener('contextmenu', (e) => {
      lastContext = Date.now()
      rightPressed = true
      e.preventDefault()
      e.stopPropagation()
    })
    const open = () => {
      const range = widgetBlockRange(wrap, this.from, this.to)
      this.onEdit?.({ from: range.from, to: range.to, rows: this.rows, aligns: this.aligns })
    }
    const edit = (e: Event) => {
      if (rightPressed) return
      if (e instanceof MouseEvent && (e.button !== 0 || e.ctrlKey)) return
      if (e instanceof MouseEvent && e.type === 'mousedown' && e.buttons !== 1) return
      if (Date.now() - lastContext < 450) return
      e.preventDefault()
      e.stopPropagation()
      open()
    }
    ;(wrap as any).__inkspireEdit = open
    wrap.addEventListener('mousedown', edit)
    wrap.addEventListener('click', edit)
    // 表格块可聚焦：Tab 进入后编辑器不再劫持 Tab，Esc 回正文，回车打开编辑
    focusableBlock(wrap, 'group', '表格预览：按 Esc 返回正文，回车编辑表格', open)
    outer.appendChild(wrap)
    return outer
  }
  ignoreEvent() {
    return false
  }
}

const EMOJI: Record<string, string> = {
  smile: '😄', grin: '😁', joy: '😂', wink: '😉', heart: '❤️', thumbsup: '👍', tada: '🎉',
  fire: '🔥', sparkles: '✨', rocket: '🚀', eyes: '👀', clap: '👏', wave: '👋', thinking: '🤔',
  sweat_smile: '😅', sob: '😭', angry: '😠', cool: '😎', star: '⭐', check: '✅', x: '❌',
  warning: '⚠️', bulb: '💡', memo: '📝', book: '📖', coffee: '☕', sun: '☀️', moon: '🌙',
  cat: '🐱', dog: '🐶', ink: '🖋️', momo: '🐙',
}

class EmojiWidget extends WidgetType {
  constructor(private ch: string) { super() }
  eq(other: EmojiWidget) { return other.ch === this.ch }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-md-emoji'
    span.textContent = this.ch
    return span
  }
  ignoreEvent() { return true }
}

class MathWidget extends WidgetType {
  constructor(private expr: string) {
    super()
  }
  eq(other: MathWidget) {
    return other.expr === this.expr
  }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'cm-md-math'
    const paint = () => {
      try {
        const html = renderKatexHtml(this.expr, false)
        if (html === null) {
          span.textContent = `$${this.expr}$`
          return false
        }
        span.innerHTML = html
        return true
      } catch {
        span.textContent = `$${this.expr}$`
        return true
      }
    }
    if (!paint()) whenKatexReady(() => {
      if (span.isConnected && paint()) EditorView.findFromDOM(span)?.requestMeasure()
    })
    return span
  }
  ignoreEvent() {
    return false
  }
}

class ImageWidget extends WidgetType {
  constructor(private src: string, private alt: string) {
    super()
  }
  eq(other: ImageWidget) {
    return other.src === this.src
  }
  toDOM() {
    const wrap = document.createElement('span')
    wrap.className = 'cm-md-image'
    const img = document.createElement('img')
    img.alt = this.alt
    img.loading = 'lazy'
    img.dataset.preview = this.src
    if (this.src.startsWith('assets/')) {
      void assetUrl(this.src).then((url) => {
        if (url) {
          img.src = url
          img.dataset.preview = url
        }
      })
    } else {
      img.src = this.src
    }
    img.tabIndex = 0
    img.setAttribute('role', 'button')
    img.setAttribute('aria-label', this.alt ? `放大图片：${this.alt}` : '放大图片')
    const open = () => window.dispatchEvent(new CustomEvent('inkspire:image-preview', { detail: img.dataset.preview || this.src }))
    img.addEventListener('click', open)
    img.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        open()
      }
    })
    wrap.appendChild(img)
    if (this.alt) {
      const cap = document.createElement('span')
      cap.className = 'cm-md-image-alt'
      cap.textContent = this.alt
      wrap.appendChild(cap)
    }
    return wrap
  }
  ignoreEvent() {
    return false
  }
}

class FrontMatterWidget extends WidgetType {
  toDOM() {
    const el = document.createElement('div')
    el.className = 'cm-md-frontmatter-hidden'
    el.setAttribute('aria-hidden', 'true')
    return el
  }
  ignoreEvent() {
    return true
  }
}

class HrWidget extends WidgetType {
  toDOM() {
    const el = document.createElement('span')
    el.className = 'cm-md-hr-widget'
    el.textContent = '· · ·'
    return el
  }
  ignoreEvent() {
    return true
  }
}
