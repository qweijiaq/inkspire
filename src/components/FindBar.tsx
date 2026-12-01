import { useEffect, useMemo, useRef, useState } from 'react'
import type { EditorView } from '@codemirror/view'
import { setSearchRanges, type SearchRange } from '../editor/searchHighlight'
import { Icon } from './ui/Icon'

interface FindBarProps {
  view: EditorView | null
  /** 打开时是否直接展开替换行 */
  withReplace?: boolean
  onClose: () => void
  onFlash?: (text: string, kind?: 'info' | 'error') => void
  /** 编辑器内容变化的版本号，用来触发重新计算命中 */
  docVersion: number
  /** 每次 +1 表示要求把焦点拉回查找输入框（重复按 ⌘F 时用） */
  focusToken: number
}

const MAX_HITS = 2000

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function isWordChar(ch: string) {
  return /[A-Za-z0-9_\u4e00-\u9fa5]/.test(ch)
}

/** 逐行找命中，避免把整篇文档拉成一个字符串 */
function collectMatches(
  view: EditorView,
  query: string,
  caseSensitive: boolean,
  wholeWord: boolean,
  useRegex: boolean,
): SearchRange[] {
  if (!query) return []
  let source = query
  if (!useRegex) source = escapeRegExp(query)
  let reg: RegExp
  try {
    reg = new RegExp(source, caseSensitive ? 'g' : 'gi')
  } catch {
    return []
  }
  const doc = view.state.doc
  const hits: SearchRange[] = []
  for (let i = 1; i <= doc.lines; i++) {
    const line = doc.line(i)
    const text = line.text
    if (!text) continue
    reg.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = reg.exec(text))) {
      const length = match[0].length
      if (length === 0) {
        reg.lastIndex += 1
        continue
      }
      const from = line.from + match.index
      const to = from + length
      if (wholeWord) {
        const before = from > 0 ? doc.sliceString(from - 1, from) : ''
        const after = doc.sliceString(to, to + 1)
        if ((before && isWordChar(before)) || (after && isWordChar(after))) continue
      }
      hits.push({ from, to })
      if (hits.length >= MAX_HITS) return hits
    }
  }
  return hits
}

export default function FindBar({ view, withReplace, onClose, onFlash, docVersion, focusToken }: FindBarProps) {
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [wholeWord, setWholeWord] = useState(false)
  const [useRegex, setUseRegex] = useState(false)
  const [index, setIndex] = useState(0)
  const [showReplace, setShowReplace] = useState(!!withReplace)
  const inputRef = useRef<HTMLInputElement>(null)

  // 面板一打开就把焦点放到输入框，选中的词直接带进来当查询
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    const state = view?.state
    if (state && query === '') {
      const range = state.selection.main
      if (range.from !== range.to) {
        const text = state.sliceDoc(range.from, range.to)
        if (text && text.length <= 120 && !text.includes('\n')) setQuery(text)
      }
    }
    el.focus()
    el.select()
    // 只在挂载时执行
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 重复按 ⌘F / ⌘⌥F 时把焦点和光标拉回来
  useEffect(() => {
    if (!focusToken) return
    const el = inputRef.current
    if (!el) return
    el.focus()
    el.select()
  }, [focusToken])

  const matches = useMemo(() => {
    if (!view || !query) return []
    // docVersion 只作为依赖，表示正文变了要重算
    void docVersion
    return collectMatches(view, query, caseSensitive, wholeWord, useRegex)
  }, [view, query, caseSensitive, wholeWord, useRegex, docVersion])

  // 命中集合变了，序号收回到范围内
  useEffect(() => {
    setIndex((prev) => {
      if (!matches.length) return 0
      return Math.min(prev, matches.length - 1)
    })
  }, [matches])

  // 把高亮和当前停靠位置推给编辑器
  useEffect(() => {
    if (!view) return
    const ranges = matches.map((hit, i) => ({ ...hit, current: i === index }))
    view.dispatch({ effects: setSearchRanges.of(ranges) })
    const hit = matches[index]
    if (hit) {
      view.dispatch({
        selection: { anchor: hit.from, head: hit.to },
        effects: setSearchRanges.of(ranges),
        scrollIntoView: true,
      })
    }
  }, [view, matches, index])

  // 关闭时清掉残留高亮
  useEffect(() => {
    return () => {
      view?.dispatch({ effects: setSearchRanges.of([]) })
    }
  }, [view])

  const step = (delta: number) => {
    if (!matches.length) return
    setIndex((prev) => (prev + delta + matches.length) % matches.length)
  }

  const replaceCurrent = () => {
    if (!view || !matches.length) return
    const hit = matches[index]
    if (!hit) return
    view.dispatch({
      changes: { from: hit.from, to: hit.to, insert: replacement },
      selection: { anchor: hit.from + replacement.length },
      userEvent: 'input.replace',
    })
    // 替换后当前条往后走一格
    setIndex((prev) => (matches.length <= 1 ? 0 : Math.min(prev, matches.length - 2)))
    onFlash?.('已替换 1 处', 'info')
  }

  const replaceAll = () => {
    if (!view || !matches.length) return
    const count = matches.length
    // 从后往前改，前面命中的坐标就不会被顶掉
    const changes = matches
      .slice()
      .sort((a, b) => b.from - a.from)
      .map((hit) => ({ from: hit.from, to: hit.to, insert: replacement }))
    view.dispatch({ changes, userEvent: 'input.replace' })
    onFlash?.(count >= MAX_HITS ? `已替换 ${count} 处（命中上限，可能还有更多）` : `已替换 ${count} 处`, 'info')
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      step(event.shiftKey ? -1 : 1)
      return
    }
    // 焦点在查找框里时，CodeMirror 的键位收不到 ⌘F / ⌘⌥F，这里自己接
    if ((event.metaKey || event.ctrlKey) && event.code === 'KeyF') {
      event.preventDefault()
      if (event.altKey) setShowReplace(true)
      else inputRef.current?.select()
    }
  }

  const toggle = (active: boolean) => (active ? 'find-toggle on' : 'find-toggle')
  // 按钮按下时不要抢输入框焦点，否则连点几次就没法继续输入了
  const keepFocus = (event: React.MouseEvent) => event.preventDefault()

  return (
    <div className="find-bar" role="search" aria-label="在文档里查找替换">
      <div className="find-row">
        <Icon name="search" size={14} />
        <input
          ref={inputRef}
          className="find-input"
          value={query}
          placeholder="查找"
          aria-label="查找内容"
          onChange={(event) => {
            setQuery(event.target.value)
            setIndex(0)
          }}
          onKeyDown={onKeyDown}
        />
        <span className="find-count" aria-live="polite">
          {query ? (matches.length ? `${index + 1} / ${matches.length}` : '没有找到') : ''}
        </span>
        <button className={toggle(caseSensitive)} onMouseDown={keepFocus} onClick={() => setCaseSensitive((v) => !v)} data-tip="区分大小写" aria-pressed={caseSensitive}>Aa</button>
        <button className={toggle(wholeWord)} onMouseDown={keepFocus} onClick={() => setWholeWord((v) => !v)} data-tip="全词匹配" aria-pressed={wholeWord}>词</button>
        <button className={toggle(useRegex)} onMouseDown={keepFocus} onClick={() => setUseRegex((v) => !v)} data-tip="正则表达式" aria-pressed={useRegex}>.*</button>
        <span className="find-gap" />
        <button className="find-icon" onMouseDown={keepFocus} onClick={() => step(-1)} disabled={!matches.length} data-tip="上一个（Shift+Enter）" aria-label="上一个">
          <Icon name="chevronDown" size={14} className="find-flip" />
        </button>
        <button className="find-icon" onMouseDown={keepFocus} onClick={() => step(1)} disabled={!matches.length} data-tip="下一个（Enter）" aria-label="下一个">
          <Icon name="chevronDown" size={14} />
        </button>
        <button className={toggle(showReplace)} onMouseDown={keepFocus} onClick={() => setShowReplace((v) => !v)} data-tip="替换">替换</button>
        <button className="find-icon" onMouseDown={keepFocus} onClick={onClose} data-tip="关闭（Esc）" aria-label="关闭查找">
          <Icon name="close" size={14} />
        </button>
      </div>

      {showReplace && (
        <div className="find-row">
          <Icon name="edit" size={14} />
          <input
            className="find-input"
            value={replacement}
            placeholder="替换为"
            aria-label="替换为"
            onChange={(event) => setReplacement(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <span className="find-gap" />
          <button className="find-btn" onMouseDown={keepFocus} onClick={replaceCurrent} disabled={!matches.length}>替换</button>
          <button className="find-btn" onMouseDown={keepFocus} onClick={replaceAll} disabled={!matches.length}>全部替换</button>
        </div>
      )}
    </div>
  )
}
