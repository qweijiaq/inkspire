import { useEffect, useMemo, useRef, useState } from 'react'
import { computeWindow, windowPadding } from '../lib/virtualList'
import { vault, useVault } from '../store'
import { Momo } from './Momo'
import { extractHeadings, extractTags, parseFrontMatter } from '../lib/md'
import { Icon } from './ui/Icon'
import type { ContextSource } from '../types'
import { isTauri } from '../lib/platform'

interface Props {
  onJump: (line: number) => void
  onOpenDoc: (id: string, line?: number) => void
  onClose?: () => void
}

const STATUS_LINE: Record<string, [string, string]> = {
  idle: ['墨墨在发呆…', '等你写点什么'],
  writing: ['墨墨认真工作中', '唰唰唰，别打扰~'],
  happy: ['墨墨很开心！', '这段写得漂亮 ✦'],
  thinking: ['墨墨在思考…', '帮你找找关联'],
  surprised: ['墨墨吓了一跳', '刚才发生了什么'],
  sleepy: ['墨墨睡着了', 'Zzz…'],
}

/** 与 .outline-item 的固定行高保持一致：等高才能只靠两个占位块撑住滚动条 */
const ROW_H = 26
/** 视口上下各多渲染几行，快速滚动时不至于露出白块 */
const OVERSCAN = 6
/** 少于这个数量就整段渲染，没必要为了 30 个标题算窗口 */
const VIRTUAL_MIN = 200

export function Outline({ onJump, onOpenDoc, onClose }: Props) {
  const state = useVault()
  const doc = state.docs.find((d) => d.id === state.activeId)
  const rustBlocks = doc ? state.blocksByPath[doc.path] : undefined
  const headings = useMemo(() => {
    if (!doc) return []
    if (isTauri && rustBlocks?.length) {
      return rustBlocks
        .filter((b) => b.kind === 'heading')
        .map((b) => ({ level: b.level, text: b.text, line: Math.max(0, b.line - 1), offset: 0 }))
    }
    return extractHeadings(doc.content)
  }, [doc?.content, rustBlocks])
  const tags = useMemo(() => (doc ? extractTags(doc.content) : []), [doc?.content])
  const [activeLine, setActiveLine] = useState(0)
  // 点击跳转后 1.5s 内忽略滚动高亮，避免刚点的项被编辑器派发的滚动事件立刻覆盖
  const clickGuardRef = useRef(0)
  const [related, setRelated] = useState<ContextSource[] | null>(null)
  const [relatedBusy, setRelatedBusy] = useState(false)
  const [relatedNote, setRelatedNote] = useState('')
  const listRef = useRef<HTMLDivElement | null>(null)
  // 长文大纲上千个标题：只渲染可视窗口，否则每次输入都让浏览器重排整张列表
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportH, setViewportH] = useState(520)
  const scrollFrame = useRef(0)

  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const sync = () => setViewportH(el.clientHeight || 520)
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    // 光标所在的标题如果滚出视口，把它带回中间，而不是用 querySelector 找 .active
    const top = activeLine * ROW_H
    if (top < list.scrollTop || top + ROW_H > list.scrollTop + list.clientHeight) {
      list.scrollTo({ top: Math.max(0, top - list.clientHeight / 2) })
    }
  }, [activeLine, viewportH])

  useEffect(() => {
    relatedRequest.current += 1
    setRelated(null)
    setRelatedNote('')
    setRelatedBusy(false)
  }, [doc?.id])

  // 编辑器滚动时派发 inkspire:active-heading（detail: {line, text}），据此移动高亮
  useEffect(() => {
    const onActiveHeading = (event: Event) => {
      const detail = (event as CustomEvent<{ line?: number; text?: string } | undefined>).detail
      if (!detail || typeof detail.line !== 'number') return
      if (Date.now() - clickGuardRef.current < 1500) return
      let next = -1
      for (let i = 0; i < headings.length; i += 1) {
        if (headings[i].line <= detail.line) next = i
        else break
      }
      if (next < 0 && detail.text) {
        next = headings.findIndex((h) => h.text === detail.text)
      }
      if (next < 0) return
      setActiveLine((prev) => (prev === next ? prev : next))
    }
    window.addEventListener('inkspire:active-heading', onActiveHeading)
    return () => window.removeEventListener('inkspire:active-heading', onActiveHeading)
  }, [headings])

  const relatedRequest = useRef(0)

  const findRelated = async () => {
    if (!doc || relatedBusy) return
    const requestId = ++relatedRequest.current
    const docId = doc.id
    if (!state.settings.ai.enabled) {
      setRelatedNote('先在设置里启用 AI，才能按语义找相关笔记')
      return
    }
    setRelatedBusy(true)
    setRelatedNote('')
    const body = parseFrontMatter(doc.content).body
    const result = await vault.findContextSmart(`${doc.title}\n${body.slice(0, 700)}`, docId, 4)
    if (requestId !== relatedRequest.current) return
    setRelated(result.sources)
    setRelatedNote(result.note ?? (result.mode === 'semantic' ? '按语义相似度召回' : '按关键词召回'))
    setRelatedBusy(false)
  }

  const status = STATUS_LINE[state.mood] ?? STATUS_LINE.idle
  // 没打开文档时用「最近打开」的第一篇兜底，让空态有个能点的下一步
  const lastDoc = state.recent.map((id) => state.docs.find((d) => d.id === id)).find(Boolean)

  return (
    <aside className="outline">
      <div className="outline-head">
        <Momo mood="thinking" className="momo-mini" />
        <span className="outline-head-title">
          本篇大纲 · {headings.length}
        </span>
        {onClose && (
          <button type="button" className="outline-close" onClick={onClose} aria-label="关闭大纲" data-tip="关闭大纲">
            <Icon name="close" size={13} />
          </button>
        )}
      </div>
      <div
        className={`outline-list${headings.length === 0 ? ' is-empty' : ''}`}
        ref={listRef}
        onScroll={(event) => {
          const el = event.currentTarget
          if (scrollFrame.current) return
          scrollFrame.current = requestAnimationFrame(() => {
            scrollFrame.current = 0
            setScrollTop(el.scrollTop)
          })
        }}
      >
        {headings.length === 0 && (
          // 空大纲不再留一大片空白：一行提示 + 一个能点的动作
          <div className="outline-empty">
            <span>{doc ? '这篇还没有标题，写一个 # 标题就会出现在这里。' : '还没有打开文档。'}</span>
            {doc ? (
              <button type="button" className="tbtn" onClick={() => onJump(0)}>跳到文首</button>
            ) : (
              lastDoc && <button type="button" className="tbtn" onClick={() => onOpenDoc(lastDoc.id)}>打开最近文档</button>
            )}
          </div>
        )}
        {(() => {
          const win = headings.length > VIRTUAL_MIN
            ? computeWindow(headings.length, ROW_H, scrollTop, viewportH, OVERSCAN)
            : { start: 0, end: headings.length }
          const pad = windowPadding(headings.length, win, ROW_H)
          return (
            <>
              {pad.before > 0 && <div style={{ height: pad.before }} aria-hidden="true" />}
              {headings.slice(win.start, win.end).map((h, offset) => {
                const i = win.start + offset
                return (
                  <button
                    key={`${h.line}-${i}`}
                    type="button"
                    className={`outline-item lv${h.level}${activeLine === i ? ' active' : ''}`}
                    onClick={() => {
                      clickGuardRef.current = Date.now()
                      setActiveLine(i)
                      onJump(h.line)
                    }}
                    data-tip={h.text}
                    aria-posinset={i + 1}
                    aria-setsize={headings.length}
                  >
                    {h.text}
                  </button>
                )
              })}
              {pad.after > 0 && <div style={{ height: pad.after }} aria-hidden="true" />}
            </>
          )
        })()}
      </div>
      <div className="outline-related">
        <button type="button" className="outline-related-btn" onClick={() => void findRelated()} disabled={relatedBusy || !doc}>
          <Icon name="sparkles" size={12} />
          {relatedBusy ? '正在找相关…' : '相关笔记'}
        </button>
        {!doc && lastDoc && (
          <div className="outline-related-note">
            打开文档后才能按语义找相关笔记。
            <button type="button" className="outline-related-item" onClick={() => onOpenDoc(lastDoc.id)}>
              <span>打开最近文档《{lastDoc.title}》</span>
            </button>
          </div>
        )}
        {relatedNote && <div className="outline-related-note">{relatedNote}</div>}
        {related?.length === 0 && <div className="outline-related-note">没有找到相关笔记</div>}
        {related?.map((item) => (
          <button
            key={item.id}
            type="button"
            className="outline-related-item"
            onClick={() => onOpenDoc(item.id, item.line)}
            data-tip={item.excerpt || item.title}
            aria-label={`打开相关笔记：${item.title}`}
          >
            <span>{item.title}</span>
            <small>{Math.round(item.score * 100)}%</small>
          </button>
        ))}
      </div>

      <div className="outline-stats">
        {doc ? (
          <>
            <div>
              <b>{doc.wordCount.toLocaleString()}</b> 字 · <b>{headings.length}</b> 标题
            </div>
            <div>
              {tags.length ? tags.map((t) => `#${t}`).join(' ') : '暂无标签'}
            </div>
            <div style={{ marginTop: 4, opacity: 0.7 }}>{doc.importMeta ? `导入自 ${doc.importMeta.importer.toUpperCase()} · 质量 ${(doc.importMeta.quality * 100).toFixed(0)}%` : doc.path}</div>
          </>
        ) : (
          <div>打开一篇文档开始</div>
        )}
      </div>
      <div className="outline-status">
        <Momo mood={state.mood} className="momo-mini" />
        <div>
          <div className="st">{status[0]}</div>
          <div className="ss">{state.petLine ?? status[1]}</div>
        </div>
      </div>
    </aside>
  )
}
