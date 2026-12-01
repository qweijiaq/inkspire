import { Fragment, useRef, type MutableRefObject } from 'react'
import { Icon, type IconName } from './ui/Icon'

export interface AiMenuItem {
  icon: IconName
  label: string
  mode: string
  instruction?: string
  group: string
}

/** 写作区「AI」按钮展开的菜单。生成、撤销、日志都通过 onPick 交给调用方。 */
export const AI_MENU: AiMenuItem[] = [
  { icon: 'edit', label: '接着写（⌘J）', mode: 'continue', group: '写作' },
  { icon: 'wand', label: '润色选区', mode: 'rewrite', group: '写作' },
  { icon: 'refresh', label: '重写选区（保原意·去 AI 味）', mode: 'rewrite-human', group: '写作' },
  { icon: 'scissors', label: '精简选区', mode: 'rewrite', instruction: '压缩到原文的一半长度，保留全部关键信息', group: '写作' },
  { icon: 'compass', label: '解释选段', mode: 'custom', instruction: '用简洁的中文解释选中的文字，指出可能的歧义或问题。', group: '写作' },
  { icon: 'listCheck', label: '提取待办', mode: 'custom', instruction: '从选中的内容里提取行动项，输出 Markdown 任务列表（- [ ] ）。', group: '写作' },
  { icon: 'pin', label: '总结本文', mode: 'summarize', group: '整篇' },
  { icon: 'globe', label: '翻译', mode: 'translate', group: '整篇' },
  { icon: 'sparkles', label: '全文润色排版', mode: 'polish-doc', group: '整篇' },
  { icon: 'refresh', label: '全文重写（保原意·更易读）', mode: 'rewrite-human-doc', group: '整篇' },
  { icon: 'sparkles', label: '生成小标题', mode: 'polish-headings', group: '整篇' },
  { icon: 'compass', label: '生成图解', mode: 'figure', group: '图解与配图' },
  { icon: 'book', label: '整篇配图', mode: 'figure-plan', group: '图解与配图' },
  { icon: 'image', label: '生成封面图', mode: 'cover', group: '图解与配图' },
  { icon: 'history', label: '撤销上次 AI 写入', mode: 'undo-ai', group: '记录' },
  { icon: 'history', label: 'AI 操作日志', mode: 'ai-log', group: '记录' },
]

interface Props {
  items: AiMenuItem[]
  customPrompt: string
  onCustomPromptChange: (value: string) => void
  /** mode 为 'custom' 时带上指令；其它模式交给调用方按 mode 分发 */
  onPick: (item: AiMenuItem) => void
  onOpenActions: () => void
  /** 外部需要把焦点放到第一项时用它（键盘打开菜单） */
  menuRef?: MutableRefObject<HTMLDivElement | null>
}

export function AiMenuPopover({ items, customPrompt, onCustomPromptChange, onPick, onOpenActions, menuRef: outerRef }: Props) {
  const innerRef = useRef<HTMLDivElement | null>(null)
  const menuRef = outerRef ?? innerRef

  return (
    <div
      className="ai-menu"
      role="menu"
      ref={menuRef}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
        const buttons = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
        if (!buttons.length) return
        e.preventDefault()
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const next =
          e.key === 'ArrowDown' ? Math.min(buttons.length - 1, at + 1) : Math.max(0, at <= 0 ? buttons.length - 1 : at - 1)
        buttons[next]?.focus()
      }}
    >
      {items.map((item, i) => (
        <Fragment key={item.label}>
          {items[i - 1]?.group !== item.group && (
            <div
              className="ai-menu-group"
              style={{ padding: '6px 10px 2px', fontSize: 11, fontWeight: 700, letterSpacing: '.04em', color: 'var(--ink-faint)' }}
            >
              {item.group}
            </div>
          )}
          <button type="button" role="menuitem" onClick={() => onPick(item)}>
            <Icon name={item.icon} size={15} />
            <span>{item.label}</span>
          </button>
        </Fragment>
      ))}
      <div className="sep" />
      <div style={{ display: 'flex', gap: 6, padding: '4px 4px 2px' }}>
        <input
          value={customPrompt}
          onChange={(e) => onCustomPromptChange(e.target.value)}
          placeholder="自定义指令…"
          style={{
            flex: 1,
            height: 30,
            border: '2px solid var(--line-soft)',
            borderRadius: 8,
            padding: '0 8px',
            fontSize: 12,
            background: 'var(--card)',
            outline: 'none',
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && customPrompt.trim()) {
              onPick({ icon: 'sparkles', label: '自定义指令', mode: 'custom', instruction: customPrompt.trim(), group: '写作' })
              onCustomPromptChange('')
            }
          }}
        />
        <button
          onClick={() => {
            if (!customPrompt.trim()) return
            onPick({ icon: 'sparkles', label: '自定义指令', mode: 'custom', instruction: customPrompt.trim(), group: '写作' })
            onCustomPromptChange('')
          }}
          style={{ fontWeight: 800, color: 'var(--brand)' }}
        >
          发送
        </button>
      </div>
      <button
        type="button"
        role="menuitem"
        onClick={onOpenActions}
        style={{ justifyContent: 'space-between', color: 'var(--ink-soft)' }}
        data-tip="打开 50 个预设动作（写故事、拆结构、做卡片…）"
      >
        <span>打开完整动作库（50）</span>
        <Icon name="arrowRight" size={14} />
      </button>
    </div>
  )
}
