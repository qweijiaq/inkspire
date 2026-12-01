import { useEffect, useMemo, useRef, useState } from 'react'
import { vault, useVault } from '../store'
import { useDialogA11y } from './ui/useDialogA11y'

export interface Command {
  label: string
  hint?: string
  kbd?: string
  run: () => void
}

export function CommandPalette({ onClose, onOpenDoc, onNewDoc, onOpenImport, onOpenSettings, onOpenVersions, onOpenGraph, onOpenHealth, onReloadFromDisk }: {
  onClose: () => void
  onOpenDoc: (id: string, line?: number) => void
  onNewDoc: () => void
  onOpenImport: () => void
  onOpenSettings: () => void
  onOpenVersions: () => void
  onOpenGraph: () => void
  onOpenHealth: () => void
  onReloadFromDisk: () => void
}) {
  const state = useVault()
  const [q, setQ] = useState('')
  const [index, setIndex] = useState(0)
  const listRef = useRef<HTMLDivElement | null>(null)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  useDialogA11y(dialogRef, onClose)

  const commands = useMemo<Command[]>(() => {
    const hasDoc = state.docs.some((d) => d.id === state.activeId)
    // AI 命令要发给编辑器；没有文档时编辑器没挂载，事件会石沉大海，所以先提示再返回
    const runAi = (detail: Record<string, unknown>) => {
      onClose()
      if (!hasDoc) {
        vault.flash('先打开一篇文档', 'info')
        return
      }
      window.dispatchEvent(new CustomEvent('inkspire:ai', { detail }))
    }
    return [
      { label: '新建文档', kbd: '⌘N', run: () => { onClose(); onNewDoc() } },
      { label: '打开今日笔记（Daily Note）', kbd: '⌘⇧D', run: () => { onClose(); void vault.openDailyNote() } },
      { label: '从模板新建：会议纪要', run: () => { onClose(); void vault.createFromTemplate('meeting') } },
      { label: '从模板新建：读书笔记', run: () => { onClose(); void vault.createFromTemplate('reading') } },
      { label: '从模板新建：周报', run: () => { onClose(); void vault.createFromTemplate('weekly') } },
      { label: '从模板新建：项目计划', run: () => { onClose(); void vault.createFromTemplate('project') } },
      { label: '导入文件（PDF / EPUB / DOCX…）', run: () => { onClose(); onOpenImport() } },
      {
        label: '重新生成入门文档',
        hint: '只补回缺失的，不覆盖已有内容',
        run: () => {
          onClose()
          void vault.restoreSeedDocs().then((n) => vault.flash(n > 0 ? `已补回 ${n} 篇入门文档` : '入门文档都在，无需补回', 'success'))
        },
      },
      { label: '在全部文档中搜索', kbd: '⌘⇧F', run: () => { onClose(); vault.setSidebar('search') } },
      { label: '打开设置', run: () => { onClose(); onOpenSettings() } },
      { label: '查看快捷键', hint: '设置 › 快捷键', run: () => { onClose(); vault.openSettings('shortcuts') } },
      { label: '版本历史', run: () => { onClose(); onOpenVersions() } },
      { label: '最近删除（找回刚删的文档）', hint: '设置 › 数据', run: () => { onClose(); vault.openSettings('data') } },
      { label: '文档体检：断链 / 孤岛 / 重复标题', run: () => { onClose(); onOpenHealth() } },
      { label: '知识图谱：查看双链关系', run: () => { onClose(); onOpenGraph() } },
      {
        label: state.settings.theme === 'night' ? '切换到纸张主题' : '切换到夜间主题',
        run: () => { onClose(); void vault.updateSettings({ theme: state.settings.theme === 'night' ? 'paper' : 'night' }) },
      },
      {
        label: state.settings.sourceMode ? '切换为行内渲染' : '切换为源码模式',
        kbd: '⌘/',
        run: () => { onClose(); void vault.updateSettings({ sourceMode: !state.settings.sourceMode }) },
      },
      {
        label: state.settings.typewriter ? '关闭打字机模式' : '开启打字机模式',
        run: () => { onClose(); void vault.updateSettings({ typewriter: !state.settings.typewriter }) },
      },
      {
        label: state.settings.showPet ? '让墨墨先躲起来' : '请墨墨出来',
        run: () => { onClose(); void vault.updateSettings({ showPet: !state.settings.showPet }) },
      },
      {
        label: 'AI：接着写（当前光标）',
        hint: '让墨墨续写一段，Tab/采纳后插入',
        run: () => runAi({ mode: 'continue' }),
      },
      {
        label: 'AI：润色选中文字',
        run: () => runAi({ mode: 'rewrite' }),
      },
      {
        label: 'AI：重写选中文字（保原意、去 AI 味）',
        hint: '意思不变，句子更像人写的，更易读',
        run: () => runAi({ mode: 'rewrite-human' }),
      },
      {
        label: 'AI：全文重写（保原意、更易读）',
        hint: '整篇重写，保留事实与结构，去掉模板腔',
        run: () => runAi({ mode: 'rewrite-human-doc' }),
      },
      {
        label: 'AI：全文润色并统一排版',
        hint: '保留事实与结构，输出完整 Markdown 供 diff 确认',
        run: () => runAi({ mode: 'polish-doc' }),
      },
      {
        label: 'AI：解释选中文字',
        run: () => runAi({ mode: 'custom', instruction: '用简洁的中文解释选中的文字，指出可能的歧义或问题。' }),
      },
      {
        label: 'AI：生成小标题',
        run: () => runAi({ mode: 'polish-headings' }),
      },
      {
        label: 'AI：把选中内容生成图解',
        run: () => runAi({ mode: 'figure' }),
      },
      {
        label: 'AI：为整篇文档生成配图提纲',
        run: () => runAi({ mode: 'figure-plan' }),
      },
      {
        label: 'AI：生成文章封面图',
        run: () => runAi({ mode: 'cover' }),
      },
      {
        label: 'AI：撤销上次 AI 写入',
        run: () => runAi({ mode: 'undo-ai' }),
      },
      {
        label: 'AI：打开操作日志与 diff 回放',
        run: () => runAi({ mode: 'ai-log' }),
      },
      {
        label: '打开 AI 问答（跨库检索）',
        run: () => { onClose(); vault.setSidebar('ai'); },
      },
      {
        label: '打开 AI 动作库（50 个动作）',
        run: () => {
          onClose()
          vault.setSidebar('ai')
          window.setTimeout(() => window.dispatchEvent(new Event('inkspire:ai-actions')), 80)
        },
      },
      { label: '插入表格', hint: '⌘⇧T · 也可输入 /table', run: () => { onClose(); window.dispatchEvent(new Event('inkspire:insert-table')) } },
      { label: '从磁盘刷新（外部修改）', run: () => { onClose(); onReloadFromDisk() } },
      { label: '导出全部数据（JSON 备份）', run: () => { onClose(); void vault.exportBackup() } },
    ]
  }, [state.settings, state.docs, state.activeId, onClose, onNewDoc, onOpenImport, onOpenSettings, onOpenVersions, onOpenGraph, onOpenHealth, onReloadFromDisk])

  // 全库文档索引：标题 + 正文前 4000 字小写化，按 doc.id 缓存，只为改动过的文档重建
  const lowerCacheRef = useRef(new Map<string, { content: string; lower: string }>())
  const docIndex = useMemo(() => {
    const cache = lowerCacheRef.current
    const live = new Set<string>()
    const rows = state.docs.map((d) => {
      live.add(d.id)
      const prev = cache.get(d.id)
      let lower: string
      if (prev && prev.content === d.content) {
        lower = prev.lower
      } else {
        lower = `${d.title}\n${d.content.slice(0, 4000)}`.toLowerCase()
        cache.set(d.id, { content: d.content, lower })
      }
      return { id: d.id, title: d.title, path: d.path, lower, titleLower: d.title.toLowerCase() }
    })
    for (const key of cache.keys()) if (!live.has(key)) cache.delete(key)
    return rows
  }, [state.docs])

  const filtered = useMemo<{ items: Command[]; more: number }>(() => {
    const needle = q.trim().toLowerCase()
    if (!needle) return { items: commands.slice(0, 20), more: 0 }
    const matched = commands.filter((c) => (c.label + (c.hint ?? '')).toLowerCase().includes(needle))
    // 标题 + 正文片段匹配全部文档，但只构造前 50 条结果对象，其余只计数
    const docItems: Command[] = []
    let docTotal = 0
    for (const row of docIndex) {
      const at = row.lower.indexOf(needle)
      if (at < 0) continue
      docTotal += 1
      if (docItems.length >= 50) continue
      const titleHit = row.titleLower.includes(needle)
      docItems.push({
        label: `打开：${row.title}`,
        hint: titleHit ? row.path : `命中正文 · ${row.path}`,
        run: () => {
          onClose()
          onOpenDoc(row.id)
        },
      })
    }
    // ⌘K 同时承担全库检索：命中正文的文档排在命令后面，可直接跳到行
    const hits = vault.search(q, 8).map<Command>((r) => ({
      label: `打开：${r.title}`,
      hint: `第 ${(r.hits[0]?.line ?? 0) + 1} 行 · ${(r.hits[0]?.text ?? '').replace(/\s+/g, ' ').slice(0, 48)}`,
      run: () => {
        onClose()
        onOpenDoc(r.docId, r.hits[0]?.line)
      },
    }))
    const seen = new Set([...matched, ...docItems].map((c) => c.label))
    const uniqueHits = hits.filter((h) => !seen.has(h.label))
    const merged = [...matched, ...docItems, ...uniqueHits]
    const total = matched.length + docTotal + uniqueHits.length
    return { items: merged.slice(0, 50), more: Math.max(0, total - Math.min(merged.length, 50)) }
  }, [q, commands, docIndex, onClose, onOpenDoc])

  useEffect(() => setIndex(0), [q])

  useEffect(() => {
    const el = listRef.current?.querySelector('.palette-item.on') as HTMLElement | null
    el?.scrollIntoView({ block: 'nearest' })
  }, [index])

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" ref={dialogRef} role="dialog" aria-modal="true" aria-label="命令面板" onKeyDown={(e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          setIndex((i) => Math.min(filtered.items.length - 1, i + 1))
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          setIndex((i) => Math.max(0, i - 1))
        }
        if (e.key === 'Enter') {
          e.preventDefault()
          filtered.items[index]?.run()
        }
      }}>
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="输入命令或文档名…" />
        <div className="palette-list" ref={listRef} role="listbox" aria-label="命令与搜索结果">
          {filtered.items.map((c, i) => (
            <div
              key={`${c.label}-${i}`}
              className={`palette-item${i === index ? ' on' : ''}`}
              role="option"
              aria-selected={i === index}
              onMouseEnter={() => setIndex(i)}
              onClick={c.run}
            >
              <span>{c.label}</span>
              {c.kbd && <span className="kbd">{c.kbd}</span>}
              {!c.kbd && c.hint && <span className="kbd">{c.hint}</span>}
            </div>
          ))}
          {!filtered.items.length && <div className="palette-empty">没有匹配的命令</div>}
          {!q.trim() && <div className="palette-more">共 {commands.length} 条命令，输入关键词可搜索全部</div>}
          {filtered.more > 0 && <div className="palette-more">还有 {filtered.more} 条结果，换个关键词缩小范围</div>}
        </div>
      </div>
    </div>
  )
}
