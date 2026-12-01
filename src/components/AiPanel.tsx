import { useEffect, useMemo, useRef, useState } from 'react'
import { vault, useVault } from '../store'
import { Momo } from './Momo'
import { Icon } from './ui/Icon'
import { confirmDialog } from '../lib/dialog'
import { buildMessages, streamChat } from '../lib/ai'
import { apiKeyFor, isLocalProvider, needsApiKey, providerLabel } from '../lib/providers'
import { extractHeadings, parseFrontMatter } from '../lib/md'
import type { ContextSource } from '../types'
import { AiActions } from './AiActions'
import { AI_ACTION_COUNT, type AiAction } from '../lib/aiActions'
import { loadMemories } from '../lib/memories'
import { MarkdownText } from './ui/MarkdownText'

interface Msg {
  id: string
  role: 'user' | 'assistant'
  content: string
  streaming?: boolean
  error?: string
  sources?: ContextSource[]
}

/**
 * 插入前收拾一下模型的回答：去掉和文档标题重复的一级标题（否则插进正文会多一层 H1），
 * 去掉结尾多余空行。首尾空行由 insertText 的 block 模式负责。
 */
function cleanAnswer(text: string, docTitle?: string): string {
  let out = text.replace(/\r\n/g, '\n').trim()
  const m = out.match(/^#\s+(.+)\n+/)
  if (m && docTitle) {
    const norm = (s: string) => s.replace(/[\s《》「」【】]/g, '').toLowerCase()
    if (norm(m[1]) === norm(docTitle)) out = out.slice(m[0].length).trimStart()
  }
  return out
}

const QUICK = ['总结这篇文档', '找出文中的矛盾或缺口', '这篇和库里哪些笔记有关？', '生成 3 个小节标题']
const CHAT_KEY = 'inkspire:aiChat'

function loadChat(): Msg[] {
  try {
    const raw = localStorage.getItem(CHAT_KEY)
    if (!raw) return []
    const rows = JSON.parse(raw)
    if (!Array.isArray(rows)) return []
    return rows
      .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
      .slice(-20)
      .map((m, i) => ({ id: `restored-${i}`, role: m.role, content: m.content, sources: m.sources }))
  } catch {
    return []
  }
}

/** AI 三态状态条（未启用 / 缺 Key / 隐私冲突）：入口常驻，不再等用户发问才闪错。 */
function AiGateBar({ gate, provider }: { gate: 'disabled' | 'key' | 'privacy'; provider: string }) {
  const openAiSettings = () => vault.openSettings('ai')
  const barStyle = {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: 6,
    margin: '0 4px 6px',
    padding: '7px 9px',
    border: '1.5px solid var(--line-soft)',
    borderRadius: 10,
    background: 'var(--paper-2)',
    fontSize: 11.5,
    lineHeight: 1.55,
    color: 'var(--ink-soft)',
  }
  const btnStyle = {
    height: 26,
    padding: '0 10px',
    borderRadius: 999,
    border: '1.5px solid var(--brand)',
    background: 'var(--brand-soft)',
    color: 'var(--brand)',
    fontSize: 11,
    fontWeight: 800,
    cursor: 'pointer',
  }
  if (gate === 'disabled') {
    return (
      <button
        type="button"
        onClick={openAiSettings}
        style={{ ...barStyle, flexDirection: 'row', alignItems: 'center', textAlign: 'left', cursor: 'pointer', width: 'calc(100% - 8px)' }}
      >
        <Icon name="sparkles" size={14} />
        <span style={{ flex: 1, fontWeight: 800, color: 'var(--ink)' }}>AI 还没启用，点这里去开启</span>
        <Icon name="chevronRight" size={14} />
      </button>
    )
  }
  return (
    <div style={barStyle} role="status">
      <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
        <Icon name={gate === 'key' ? 'settings' : 'lock'} size={13} />
        <span style={{ flex: 1, fontWeight: 700 }}>
          {gate === 'key' ? `${providerLabel(provider)} 还没填 API Key` : '隐私模式已开启，AI 请求会被拦下'}
        </span>
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        {gate === 'key' ? (
          <button type="button" style={btnStyle} onClick={openAiSettings}>去填写</button>
        ) : (
          <>
            <button type="button" style={btnStyle} onClick={openAiSettings}>切换本地模型</button>
            <button type="button" style={btnStyle} onClick={openAiSettings}>关闭隐私模式</button>
          </>
        )}
      </div>
    </div>
  )
}

export function AiPanel({ onInsert, onOpenDoc, getSelection, onClose }: {
  onInsert: (text: string) => void
  onOpenDoc: (id: string, line?: number) => void
  getSelection: () => { from: number; to: number; text: string }
  onClose?: () => void
}) {
  const state = useVault()
  const doc = state.docs.find((d) => d.id === state.activeId)
  const [messages, setMessages] = useState<Msg[]>(loadChat)
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [selection, setSelection] = useState('')
  const [related, setRelated] = useState<ContextSource[]>([])
  const [retrieval, setRetrieval] = useState<{ mode: 'semantic' | 'keyword'; note?: string } | null>(null)
  const [actionsOpen, setActionsOpen] = useState(false)
  const [error, setError] = useState('')
  const listRef = useRef<HTMLDivElement | null>(null)
  const deltaBuf = useRef('')
  const deltaRaf = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  // 三态状态条：未启用 / 缺 Key / 隐私模式冲突；都可用时为 null，不占位置
  const aiSettings = state.settings.ai
  const gate: 'disabled' | 'key' | 'privacy' | null = !aiSettings.enabled
    ? 'disabled'
    : state.settings.privacyLocalOnly && !isLocalProvider(aiSettings.provider)
      ? 'privacy'
      : needsApiKey(aiSettings.provider) && !apiKeyFor(aiSettings)
        ? 'key'
        : null

  const headings = useMemo(() => (doc ? extractHeadings(doc.content).map((h) => h.text) : []), [doc?.content])

  // 全库检索放到防抖里，避免每次自动保存都同步扫一遍所有文档
  useEffect(() => {
    if (!doc) {
      setRelated([])
      return
    }
    const timer = window.setTimeout(() => {
      setRelated(vault.findContext(`${doc.title} ${headings.slice(0, 6).join(' ')}`, doc.id, 3))
    }, 450)
    return () => window.clearTimeout(timer)
  }, [doc?.id, doc?.content, headings])

  useEffect(() => {
    const open = () => setActionsOpen(true)
    window.addEventListener('inkspire:ai-actions', open)
    return () => window.removeEventListener('inkspire:ai-actions', open)
  }, [])

  // E19：对话留在本机，重开应用还能接着上次聊
  useEffect(() => {
    // 流式回答每帧都会更新 messages；等流结束/停顿后再落盘，避免 60 次/秒 JSON.stringify。
    if (messages.some((m) => m.streaming)) return
    const timer = window.setTimeout(() => {
      try {
        const saved = messages
          .filter((m) => !m.streaming && m.content.trim())
          .slice(-20)
          .map((m) => ({ role: m.role, content: m.content, sources: m.sources }))
        localStorage.setItem(CHAT_KEY, JSON.stringify(saved))
      } catch {
        /* ignore quota */
      }
    }, 250)
    return () => window.clearTimeout(timer)
  }, [messages])

  useEffect(() => () => {
    abortRef.current?.abort()
    if (deltaRaf.current) cancelAnimationFrame(deltaRaf.current)
  }, [])

  useEffect(() => {
    const onSelection = (event: Event) => {
      const text = String((event as CustomEvent<string>).detail ?? '').trim()
      setSelection((prev) => (prev === text ? prev : text))
    }
    const tick = () => {
      try {
        const text = getSelection().text.trim()
        setSelection((prev) => (prev === text ? prev : text))
      } catch {
        /* ignore */
      }
    }
    tick()
    // 轮询改成 selectionchange：选区变化时才读，200ms 节流足够（拖选会连发几十次事件）
    let throttle = 0
    const onSelectionChange = () => {
      if (throttle) return
      throttle = window.setTimeout(() => {
        throttle = 0
        tick()
      }, 200)
    }
    window.addEventListener('inkspire:selection', onSelection)
    document.addEventListener('selectionchange', onSelectionChange)
    return () => {
      window.removeEventListener('inkspire:selection', onSelection)
      document.removeEventListener('selectionchange', onSelectionChange)
      window.clearTimeout(throttle)
    }
  }, [doc?.id, getSelection])

  const ask = async (question: string) => {
    if (!doc) {
      setError('先打开一篇文档，再让墨墨读着写。')
      vault.flash('先打开一篇文档', 'info')
      return
    }
    if (!question.trim() || busy) return
    const picked = (() => {
      try {
        return getSelection().text.trim()
      } catch {
        return ''
      }
    })()
    setSelection(picked)
    const ai = state.settings.ai
    // 兜底校验：正常情况状态条已经拦住，这里只负责把人送到设置页，不再「点了才闪错」
    if (gate === 'disabled' || gate === 'privacy') {
      vault.openSettings('ai')
      return
    }
    if (needsApiKey(ai.provider) && !apiKeyFor(ai)) {
      const loaded = await vault.ensureProviderKey(ai.provider)
      if (!loaded) {
        vault.openSettings('ai')
        return
      }
    }
    setError('')
    const budget = ai.contextChars || 6000
    if (!vault.checkAiBudget(budget + 400)) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    if (deltaRaf.current) cancelAnimationFrame(deltaRaf.current)
    deltaRaf.current = 0
    deltaBuf.current = ''
    setBusy(true)
    const body = parseFrontMatter(doc.content).body
    const history = messages.slice(-4).map((m) => `${m.role === 'user' ? '问' : '答'}：${m.content.slice(0, 600)}`).join('\n')
    const smart = await vault.findContextSmart(`${question} ${picked.slice(0, 240)}`, doc.id, 3)
    const sources = smart.sources
    setRelated(sources)
    setRetrieval({ mode: smart.mode, note: smart.note })
    const prompt = `${history ? `对话历史：\n${history}\n\n` : ''}${question}`
    const msgList = buildMessages(
      'custom',
      {
        title: doc.title,
        headings,
        selection: picked.slice(0, 2000),
        before: body.slice(-budget),
        after: '',
        related: sources.map((s) => ({ title: s.title, excerpt: s.excerpt.slice(0, 500) })),
        memories: loadMemories().map((m) => m.text),
        persona: state.settings.persona,
        budget,
      },
      prompt,
    )
    setInput('')
    const answerId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    setMessages((prev) => [
      ...prev,
      { id: `q-${answerId}`, role: 'user', content: question },
      { id: answerId, role: 'assistant', content: '', streaming: true, sources },
    ])
    let full = ''
    try {
      const text = await streamChat(vault.state.settings.ai, msgList, (delta) => {
        if (controller.signal.aborted) return
        full += delta
        deltaBuf.current += delta
        if (!deltaRaf.current) {
          deltaRaf.current = requestAnimationFrame(() => {
            deltaRaf.current = 0
            const chunk = deltaBuf.current
            deltaBuf.current = ''
            if (!chunk || controller.signal.aborted) return
            setMessages((prev) => prev.map((m) => (m.id === answerId ? { ...m, content: m.content + chunk } : m)))
          })
        }
      }, controller.signal)
      vault.recordUsage(JSON.stringify(msgList).length, text.length)
      setMessages((prev) => prev.map((m) => (m.id === answerId ? { ...m, streaming: false } : m)))
    } catch (e: any) {
      if (e?.name !== 'AbortError') {
        const text = e?.message ?? String(e)
        // 2.4 秒的 toast 一闪就没，抽屉里再留一条可关闭的最近错误
        setError(`AI 请求失败：${text}`)
        vault.flash('AI 请求失败，原因见抽屉里的提示', 'error')
        setMessages((prev) =>
          prev.map((m) => (m.id === answerId ? { ...m, streaming: false, error: text } : m)),
        )
      } else {
        setMessages((prev) => prev.map((m) => (m.id === answerId ? { ...m, streaming: false } : m)))
      }
    } finally {
      // 旧请求被新请求 abort 时，不要把新请求的 busy 状态关掉。
      if (abortRef.current === controller) {
        abortRef.current = null
        setBusy(false)
        requestAnimationFrame(() => listRef.current?.scrollTo({ top: 999999 }))
      }
    }
  }

  return (
    <div className="ai-panel">
      <div className="ai-panel-head">
        <Momo mood={busy ? 'thinking' : 'happy'} className="momo-mini" />
        <span>问墨墨</span>
        <button className="ai-actions-entry" onClick={() => setActionsOpen(true)} data-tip={`完整动作库，按写作 / 结构 / 知识 / 代码 / 工作分类`}>
          动作库 · {AI_ACTION_COUNT}
        </button>
        <button
          onClick={async () => {
            if (!messages.length) return
            const ok = await confirmDialog({
              title: '清空对话',
              message: '会清除本机保存的这段 AI 对话，不影响文档。',
              confirmText: '清空对话',
              danger: true,
            })
            if (ok) setMessages([])
          }}
          disabled={!messages.length}
        >
          清空
        </button>
        {onClose && (
          <button type="button" className="ai-panel-close" onClick={onClose} aria-label="关闭 AI 助手" data-tip="关闭 AI 助手">
            <Icon name="close" size={15} />
          </button>
        )}
      </div>

      {gate && <AiGateBar gate={gate} provider={aiSettings.provider} />}

      <div className="ai-panel-list" ref={listRef}>
        {retrieval && (
          <div className={`ai-retrieval${retrieval.note ? ' fallback' : ''}`}>
            {retrieval.mode === 'semantic' ? '本次用语义向量召回相关笔记' : '本次用关键词召回相关笔记'}
            {retrieval.note ? ` · ${retrieval.note}` : ''}
          </div>
        )}
        {related.length > 0 && (
          <div className="ai-sources ai-related">
            <span>相关笔记{retrieval?.mode === 'semantic' ? ' · 语义' : ''}</span>
            {related.map((s) => (
              <button key={s.id} onClick={() => onOpenDoc(s.id, s.line)} data-tip={s.excerpt.slice(0, 80)}>
                {s.title}
              </button>
            ))}
          </div>
        )}
        {!messages.length && (
          <div className="empty-hint" style={{ padding: '12px 8px' }}>
            基于当前文档提问，并自动检索库内相关笔记作为参考。回答不会自动写入，点「插入」才落笔。
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`ai-msg ${m.role}`}>
            <div className="ai-msg-role">{m.role === 'user' ? '你' : '墨墨'}</div>
            <div className="ai-msg-body">
              {m.content ? <MarkdownText text={m.content} /> : m.streaming ? '…' : ''}
              {m.error && <div style={{ color: 'var(--coral-strong)' }}>{m.error}</div>}
            </div>
            {m.role === 'assistant' && !m.streaming && m.sources && m.sources.length > 0 && (
              <details className="ai-evidence">
                <summary>依据与详情</summary>
                <ul>
                  {m.sources.map((s) => (
                    <li key={`ev-${s.id}`}>
                      <button type="button" onClick={() => onOpenDoc(s.id, s.line)}>{s.title}</button>
                      <span>第 {s.line + 1} 行</span>
                      <p>{s.excerpt.slice(0, 180)}</p>
                    </li>
                  ))}
                </ul>
                <em>AI 生成 · 建议态 · 来源可跳转</em>
              </details>
            )}
            {m.role === 'assistant' && !m.streaming && m.content && (
              <div className="ai-msg-actions">
                <button onClick={() => onInsert(cleanAnswer(m.content, doc?.title))}>插入到光标</button>
                <button onClick={() => void navigator.clipboard?.writeText(m.content)}>复制</button>
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="ai-quick">
        {QUICK.map((q) => (
          <button key={q} onClick={() => void ask(q)} disabled={busy || !doc || !!gate}>
            {q}
          </button>
        ))}
      </div>

      {actionsOpen && (
        <AiActions
          onClose={() => setActionsOpen(false)}
          onRun={(action: AiAction) => {
            setActionsOpen(false)
            // 没有文档时编辑器没挂载，dispatch 会石沉大海，这里直接说清楚
            if (!doc) {
              vault.flash('先打开一篇文档', 'info')
              return
            }
            window.dispatchEvent(new CustomEvent('inkspire:ai', { detail: { mode: 'custom', instruction: action.prompt } }))
          }}
        />
      )}

      {error && (
        <div
          role="alert"
          style={{ display: 'flex', alignItems: 'flex-start', gap: 6, margin: '0 4px 2px', padding: '6px 9px', borderRadius: 9, border: '1.5px solid var(--coral-strong)', background: 'var(--coral-soft)', color: 'var(--coral-strong)', fontSize: 11.5, lineHeight: 1.55 }}
        >
          <span style={{ flex: 1 }}>{error}</span>
          <button type="button" onClick={() => setError('')} aria-label="关闭这条提示" style={{ flex: '0 0 auto', display: 'inline-flex', color: 'inherit', opacity: 0.75 }}>
            <Icon name="close" size={12} />
          </button>
        </div>
      )}

      <div className="ai-panel-input">
        {selection && (
          <div className="ai-selection-hint">
            将结合选中的 {selection.length} 字
            <button onClick={() => setSelection('')}>忽略</button>
          </div>
        )}
        <textarea
          value={input}
          disabled={!doc || gate === 'disabled'}
          onChange={(e) => setInput(e.target.value)}
          placeholder={
            !doc
              ? '先打开一篇文档'
              : gate === 'disabled'
                ? 'AI 还没启用，先点上方状态条开启'
                : gate === 'key'
                  ? '先在上方填入 API Key'
                  : gate === 'privacy'
                    ? '先切换本地模型或关闭隐私模式'
                    : `问问《${doc.title}》…`
          }
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              void ask(input)
            }
          }}
        />
        <button className="tbtn primary" disabled={busy || !input.trim() || !doc || gate === 'disabled'} onClick={() => void ask(input)}>
          {busy ? '…' : '发送'}
        </button>
      </div>
    </div>
  )
}
