import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { vault, useVault } from '../store'
import { Momo } from './Momo'
import { formatTime } from '../lib/md'
import { ExportMenu } from './ExportMenu'
import { Icon, type IconName } from './ui/Icon'
import { useAnchoredPopover } from './ui/popover'

interface Props {
  onNewDoc: () => void
  onOpenImport: () => void
  onOpenSettings: () => void
  onOpenPalette: () => void
  onToggleSidebar: () => void
  onOpenAI: () => void
  onRetrySave: () => void
}

const NARROW_QUERY = '(max-width: 760px)'

/** 顶栏按视口宽度切换形态：窄屏只留「新建 + 更多」，避免工具按钮被挤出视口 */
function useNarrow() {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(NARROW_QUERY).matches)
  useEffect(() => {
    const mq = window.matchMedia(NARROW_QUERY)
    const sync = () => setNarrow(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])
  return narrow
}

function ToolButton({ icon, label, tip, onClick }: { icon: IconName; label: string; tip: string; onClick: () => void }) {
  return (
    <button className="tbtn" onClick={onClick} data-tip={tip} aria-label={label}>
      <Icon name={icon} size={16} />
      <span className="label">{label}</span>
    </button>
  )
}

/** 顶栏标题：点一下就地改名。回车/失焦保存，Esc 取消，空标题或没改就直接退出 */
function DocTitle({ doc, narrow }: { doc?: { id: string; title: string }; narrow: boolean }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  // 回车/失焦会连着触发两次提交，用 ref 去重（state 是异步的，挡不住第二发）
  const settledRef = useRef(true)

  useEffect(() => {
    if (!editing) return
    const el = inputRef.current
    if (!el) return
    el.focus()
    el.select()
  }, [editing])

  const start = () => {
    if (!doc || busy) return
    settledRef.current = false
    setValue(doc.title)
    setEditing(true)
  }

  const commit = useCallback(async () => {
    if (settledRef.current) return
    settledRef.current = true
    const next = value.trim()
    setEditing(false)
    if (!doc || !next || next === doc.title) return
    setBusy(true)
    try {
      // rename 内部会 flush、查重（重名会自己 flash）；失败时文档状态不变，标题自然回退
      await vault.rename(doc.id, next)
    } catch (e: any) {
      vault.flash(`重命名失败：${e?.message ?? e}`, 'error')
    } finally {
      setBusy(false)
    }
  }, [doc, value])

  const cancel = () => {
    settledRef.current = true
    setEditing(false)
  }

  if (!doc) return <span className="title">未打开文档</span>
  if (editing) {
    return (
      <input
        ref={inputRef}
        className="title title-input"
        value={value}
        aria-label="文档标题，回车保存，Esc 取消"
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            void commit()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            cancel()
          }
        }}
        onBlur={() => void commit()}
        style={{
          display: 'block',
          flex: '1 1 auto',
          minWidth: 0,
          maxWidth: narrow ? '100%' : 'min(42vw, 420px)',
          width: narrow ? '100%' : 'min(42vw, 420px)',
          height: 30,
          padding: '0 8px',
          border: '2px solid var(--brand)',
          borderRadius: 8,
          background: 'transparent',
          color: 'var(--ink)',
          fontSize: 'inherit',
          fontWeight: 'inherit',
          outline: 'none',
        }}
      />
    )
  }
  return (
    <span
      className="title"
      role="button"
      tabIndex={0}
      aria-label={`重命名《${doc.title}》`}
      data-tip="点击重命名"
      onClick={start}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          start()
        }
      }}
      style={{
        cursor: 'text',
        // 窄屏 CSS 会隐藏 .title，这里用内联样式恢复显示，并单行截断
        ...(narrow ? { display: 'inline-block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const, verticalAlign: 'middle' } : null),
      }}
    >
      {doc.title}
    </span>
  )
}

/** 窄屏「更多」菜单：导入/导出/AI/命令面板/主题/设置收在这里 */
function MoreMenu(props: {
  dark: boolean
  onOpenImport: () => void
  onOpenAI: () => void
  onOpenPalette: () => void
  onOpenSettings: () => void
}) {
  const { dark, onOpenImport, onOpenAI, onOpenPalette, onOpenSettings } = props
  const [open, setOpen] = useState(false)
  const { anchorRef, rect } = useAnchoredPopover(open, { minWidth: 208, maxHeight: 380 })
  const popRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([])

  const items: { key: string; icon: IconName; label: string; run: () => void }[] = [
    { key: 'import', icon: 'download', label: '导入文件', run: onOpenImport },
    { key: 'ai', icon: 'sparkles', label: 'AI 助手', run: onOpenAI },
    { key: 'palette', icon: 'command', label: '命令面板', run: onOpenPalette },
    { key: 'theme', icon: dark ? 'moon' : 'sun', label: dark ? '切换到纸张主题' : '切换到夜间主题', run: () => void vault.updateSettings({ theme: dark ? 'paper' : 'night' }) },
    { key: 'settings', icon: 'settings', label: '设置', run: onOpenSettings },
  ]

  // 打开后把焦点放进第一个菜单项，键盘可以直接上下走
  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => itemRefs.current[0]?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [open])

  // 点外部关闭；导出是二级弹层（portal 到 body），点它不能顺手把本菜单关掉
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null
      if (!target) return
      if (popRef.current?.contains(target) || anchorRef.current?.contains(target)) return
      if (target.closest?.('.ui-popover')) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onDown, true)
    return () => document.removeEventListener('pointerdown', onDown, true)
  }, [open, anchorRef])

  // Esc 关闭并把焦点还给触发按钮；上下键在菜单项之间移动
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
        return
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const list = itemRefs.current.filter((el): el is HTMLButtonElement => Boolean(el))
      if (!list.length) return
      e.preventDefault()
      const at = list.indexOf(document.activeElement as HTMLButtonElement)
      const next = e.key === 'ArrowDown' ? (at + 1) % list.length : (at - 1 + list.length) % list.length
      list[next]?.focus()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])

  return (
    <div ref={anchorRef} style={{ display: 'inline-flex' }}>
      <button
        ref={triggerRef}
        className="tbtn"
        aria-label="更多操作"
        aria-haspopup="menu"
        aria-expanded={open}
        data-tip="更多"
        onClick={() => setOpen((v) => !v)}
      >
        ⋯
      </button>
      {open &&
        rect &&
        createPortal(
          <div
            className="ui-popover"
            ref={popRef}
            role="menu"
            aria-label="更多操作"
            style={{
              left: rect.left,
              top: rect.top,
              width: rect.width,
              maxHeight: rect.maxHeight,
              overflowY: 'auto',
              transform: rect.placement === 'up' ? 'translateY(-100%)' : undefined,
            }}
          >
            {items.map((item, index) => (
              <button
                key={item.key}
                ref={(el) => {
                  itemRefs.current[index] = el
                }}
                className="ui-option"
                role="menuitem"
                style={{ gap: 8 }}
                onClick={() => {
                  setOpen(false)
                  item.run()
                }}
              >
                <Icon name={item.icon} size={15} />
                <span>{item.label}</span>
              </button>
            ))}
            <div style={{ borderTop: '1.5px solid var(--line-soft)', marginTop: 4, paddingTop: 6, display: 'flex' }}>
              <ExportMenu />
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}

export function TopBar({ onNewDoc, onOpenImport, onOpenSettings, onOpenPalette, onToggleSidebar, onOpenAI, onRetrySave }: Props) {
  const state = useVault()
  const doc = state.docs.find((d) => d.id === state.activeId)
  const saving = doc ? state.savingDocId === doc.id : false
  const saveError = doc ? state.saveErrors[doc.id] : undefined
  const failed = Boolean(saveError)
  const errorCount = Object.keys(state.saveErrors).length
  const savedAt = doc ? state.savedAtByDoc[doc.id] ?? doc.updatedAt : 0
  const dark = state.settings.theme === 'night'
  const narrow = useNarrow()

  return (
    <header className="topbar">
      <button className="tbtn icon ghost" onClick={onToggleSidebar} data-tip="切换侧栏（⌘B）" aria-label="切换侧栏">
        <Icon name="menu" size={18} />
      </button>
      <div className="brand">
        <Momo mood="happy" className="brand-avatar" />
        <div>
          <div className="brand-name">
            Ink<em>spire</em>
          </div>
          <span className="brand-tag">用墨点燃灵感</span>
        </div>
      </div>

      {/* 窄屏 CSS 把 .doc-title-wrap 压成 flex:0（宽 0），标题会被挤没；这里内联把宽度抢回来，保证标题始终可见 */}
      <div className="doc-title-wrap" style={narrow ? { flex: '1 1 auto', minWidth: 0, marginRight: 8, overflow: 'hidden' } : undefined}>
        <div className="doc-title" style={narrow ? { flex: '1 1 auto', minWidth: 0 } : undefined}>
          <span className={`dot${saving ? ' saving' : ''}${failed ? ' failed' : ''}`} />
          <DocTitle doc={doc} narrow={narrow} />
        </div>
        {doc && (failed ? (
          <button
            type="button"
            className="save-hint failed"
            onClick={onRetrySave}
            data-tip={errorCount > 1 ? `${errorCount} 篇文档保存失败：${saveError?.message ?? '未知原因'}，点击重试` : `保存失败：${saveError?.message ?? '未知原因'}，点击重试`}
          >
            保存失败 · 重试
          </button>
        ) : (
          <span className="save-hint" aria-live="polite">{saving ? '保存中…' : `已保存 ${formatTime(savedAt)}`}</span>
        ))}
      </div>

      <div className="tools">
        {narrow ? (
          <>
            <ToolButton icon="plus" label="新建" tip="新建文档（⌘N）" onClick={onNewDoc} />
            <MoreMenu dark={dark} onOpenImport={onOpenImport} onOpenAI={onOpenAI} onOpenPalette={onOpenPalette} onOpenSettings={onOpenSettings} />
          </>
        ) : (
          <>
            <ToolButton icon="plus" label="新建" tip="新建文档（⌘N）" onClick={onNewDoc} />
            <ToolButton icon="download" label="导入" tip="导入文件" onClick={onOpenImport} />
            <ExportMenu />
            <button className="tbtn icon" onClick={onOpenAI} data-tip="AI 助手" aria-label="打开 AI 助手">
              <Icon name="sparkles" size={17} />
            </button>
            <button className="tbtn icon" onClick={onOpenPalette} data-tip="命令面板（⌘K）" aria-label="打开命令面板">
              <Icon name="command" size={17} />
            </button>
            <button
              className="tbtn icon"
              data-tip={dark ? '切换到纸张主题' : '切换到夜间主题'}
              aria-label={dark ? '切换到纸张主题' : '切换到夜间主题'}
              onClick={() => void vault.updateSettings({ theme: dark ? 'paper' : 'night' })}
            >
              <Icon name={dark ? 'moon' : 'sun'} size={17} />
            </button>
            <button className="tbtn icon" onClick={onOpenSettings} data-tip="设置" aria-label="打开设置">
              <Icon name="settings" size={17} />
            </button>
          </>
        )}
      </div>
    </header>
  )
}
