import { Suspense, lazy, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { vault, useVault } from './store'
import { TopBar } from './components/TopBar'
import { Sidebar } from './components/Sidebar'
import { Outline } from './components/Outline'
import { EditorPane, type EditorHandle } from './components/EditorPane'
import { Pet } from './components/Pet'
import { VersionsModal } from './components/VersionsModal'
import { CommandPalette } from './components/CommandPalette'
import { Momo } from './components/Momo'
import { extractWikiLinks, parseFrontMatter } from './lib/md'
import { isTauri, platform } from './lib/platform'
import { ConfirmHost } from './components/ui/ConfirmHost'
import { TooltipLayer, useGlobalTooltip } from './components/ui/Tooltip'
import { Icon } from './components/ui/Icon'
import { ConflictModal } from './components/ConflictModal'

/* 只在真正打开时才拉整块代码：设置页、导入解析（pdf/docx/mammoth）、AI 抽屉、
   知识图谱（cytoscape）、文档体检和版本历史都是按需加载，首屏只下载编辑器本体 */
const SettingsModal = lazy(() => import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal })))
const ImportModal = lazy(() => import('./components/ImportModal').then((m) => ({ default: m.ImportModal })))
const AiPanel = lazy(() => import('./components/AiPanel').then((m) => ({ default: m.AiPanel })))
const GraphModal = lazy(() => import('./components/GraphModal').then((m) => ({ default: m.GraphModal })))
const HealthModal = lazy(() => import('./components/HealthModal').then((m) => ({ default: m.HealthModal })))
const AiLogModal = lazy(() => import('./components/AiLogModal').then((m) => ({ default: m.AiLogModal })))

export default function App() {
  const state = useVault()
  const tip = useGlobalTooltip()
  const editorRef = useRef<EditorHandle>(null)
  // 窗口很窄时默认收起侧栏：一进来先把正文给足，需要列表再点顶栏按钮拉开
const [sidebarOpen, setSidebarOpen] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth > 900))
  // 窄窗口里大纲是右侧浮层，默认展开会盖住正文；只在宽屏默认打开
  const [outlineOpen, setOutlineOpen] = useState(() => (typeof window === 'undefined' ? true : window.innerWidth > 1120))
  const [mobileOpen, setMobileOpen] = useState(false)
  const [jump, setJump] = useState<{ line: number; token: number } | null>(null)
  const [epoch, setEpoch] = useState(0)
  const [pendingFiles, setPendingFiles] = useState<File[] | null>(null)
  const [initError, setInitError] = useState<string | null>(null)
  const [openTabs, setOpenTabs] = useState<string[]>([])
  const [aiOpen, setAiOpen] = useState(false)
  const [graphOpen, setGraphOpen] = useState(false)
  const [healthOpen, setHealthOpen] = useState(false)
  const [aiLogOpen, setAiLogOpen] = useState(false)
  // 外部改动冲突：磁盘上的这篇被别的程序改过，编辑器里又有没保存的改动
  const [conflict, setConflict] = useState<{ docId: string; title: string; path: string; theirs: string; theirsAt: number } | null>(null)
  const conflictRef = useRef<typeof conflict>(null)
  conflictRef.current = conflict
  // 窄屏（≤760px）：顶栏换成「新建 + 更多」，桌宠也要避让正文
  const [narrow, setNarrow] = useState(() => (typeof window === 'undefined' ? false : window.innerWidth <= 760))
  // 首次进入的欢迎条；关掉后记进 localStorage，不再打扰
  const [welcome, setWelcome] = useState(false)
  // 快捷键监听只挂一次，用 ref 读最新的弹层开合状态
  const overlaysRef = useRef({ graphOpen: false, healthOpen: false, aiLogOpen: false })
  overlaysRef.current = { graphOpen, healthOpen, aiLogOpen }

  const doc = state.docs.find((d) => d.id === state.activeId) ?? null

  useEffect(() => {
    if (!state.activeId) return
    setOpenTabs((prev) => (prev.includes(state.activeId!) ? prev : [...prev, state.activeId!].slice(-8)))
  }, [state.activeId])

  // 兼容旧版本保存的“侧栏 AI 标签”：迁移成右侧 AI 抽屉
  useEffect(() => {
    if (state.sidebar !== 'ai') return
    setAiOpen(true)
    vault.setSidebar('files')
  }, [state.sidebar])

  useEffect(() => {
    setOpenTabs((prev) => prev.filter((id) => state.docs.some((d) => d.id === id)))
  }, [state.docs])

  useEffect(() => {
    const onRenamed = (event: Event) => {
      const detail = (event as CustomEvent<{ from: string; to: string }>).detail
      if (!detail?.from || !detail.to) return
      setOpenTabs((prev) => prev.map((id) => (id === detail.from ? detail.to : id)))
    }
    window.addEventListener('inkspire:doc-renamed', onRenamed)
    return () => window.removeEventListener('inkspire:doc-renamed', onRenamed)
  }, [])

  useEffect(() => {
    const onRestored = () => setEpoch((n) => n + 1)
    window.addEventListener('inkspire:vault-restored', onRestored)
    return () => window.removeEventListener('inkspire:vault-restored', onRestored)
  }, [])

  useEffect(() => {
    const open = () => setAiLogOpen(true)
    window.addEventListener('inkspire:ai-log', open)
    return () => window.removeEventListener('inkspire:ai-log', open)
  }, [])

  useEffect(() => {
    vault.init().catch((e) => setInitError(String(e?.stack || e)))
    const params = new URLSearchParams(window.location.search)
    if (params.get('settings') === '1') vault.setModal({ settingsOpen: true })
    if (params.get('import') === '1') vault.setModal({ importOpen: true })
    if (params.get('palette') === '1') vault.setModal({ paletteOpen: true })
  }, [])

  // 视口跨过 760px 时同步窄屏标记（顶栏与桌宠都要跟着换形态）
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 760px)')
    const sync = () => setNarrow(mq.matches)
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [])

  // 第一次打开才显示欢迎条
  useEffect(() => {
    if (!state.ready) return
    let seen = true
    try {
      seen = localStorage.getItem('inkspire:welcomed') === '1'
    } catch {
      seen = false
    }
    if (!seen) setWelcome(true)
  }, [state.ready])

  // 没有打开的文档时，AI 事件会落到没有监听者的空处；统一给一句提示，别让点击像没反应
  useEffect(() => {
    const guard = () => {
      if (vault.state.activeId) return
      vault.flash('先打开一篇文档再用 AI', 'info')
    }
    window.addEventListener('inkspire:ai', guard)
    window.addEventListener('inkspire:ai-actions', guard)
    return () => {
      window.removeEventListener('inkspire:ai', guard)
      window.removeEventListener('inkspire:ai-actions', guard)
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey
      if (e.key === 'Escape') {
        // 确认框自己处理 Esc，避免把背后的设置也一起关掉
        if (document.querySelector('.confirm-modal')) return
        const s = vault.state
        if (s.paletteOpen) vault.setModal({ paletteOpen: false })
        else if (s.settingsOpen) {
          vault.setModal({ settingsOpen: false })
          void vault.flushSettings()
        } else if (s.importOpen) vault.setModal({ importOpen: false })
        else if (s.versionsOpen) vault.setModal({ versionsOpen: false })
        else if (overlaysRef.current.aiLogOpen) setAiLogOpen(false)
        else if (overlaysRef.current.healthOpen) setHealthOpen(false)
        else if (overlaysRef.current.graphOpen) setGraphOpen(false)
        return
      }
      const s = vault.state
      if (
        s.paletteOpen ||
        s.settingsOpen ||
        s.importOpen ||
        s.versionsOpen ||
        overlaysRef.current.graphOpen ||
        overlaysRef.current.healthOpen ||
        overlaysRef.current.aiLogOpen
      )
        return
      if (meta && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        vault.setModal({ paletteOpen: !vault.state.paletteOpen })
      }
      if (meta && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        void newDoc()
      }
      if (meta && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault()
        void vault.openDailyNote()
      }
      if (meta && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void editorRef.current?.flush().then((saved) => {
          void vault.flushSettings()
          if (saved) vault.flash('已保存', 'success')
        })
      }
      if (meta && e.key.toLowerCase() === 'j') {
        e.preventDefault()
        window.dispatchEvent(new CustomEvent('inkspire:ai', { detail: { mode: 'continue' } }))
      }
      if (meta && e.shiftKey && e.key.toLowerCase() === 'r') {
        e.preventDefault()
        window.dispatchEvent(new CustomEvent('inkspire:ai', { detail: { mode: 'rewrite-human' } }))
      }
      if (meta && e.shiftKey && e.key.toLowerCase() === 'g') {
        e.preventDefault()
        window.dispatchEvent(new CustomEvent('inkspire:ai', { detail: { mode: 'figure' } }))
      }
      if (meta && e.key === '/') {
        e.preventDefault()
        void vault.updateSettings({ sourceMode: !vault.state.settings.sourceMode })
      }
      // ⌘F 打开自研查找条；⌘⌥F 直接展开替换行。用 code 判断，因为按住 Option 时 e.key 会变成 ƒ
      if (meta && e.code === 'KeyF' && !e.shiftKey) {
        e.preventDefault()
        window.dispatchEvent(new CustomEvent('inkspire:find', { detail: { replace: e.altKey } }))
        return
      }
      if (meta && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        vault.setSidebar('search')
        setSidebarOpen(true)
      }
      if (meta && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        if (vault.state.settings.focusMode) void vault.updateSettings({ focusMode: false })
        setSidebarOpen((v) => !v)
      }
      if (meta && e.key === '\\') {
        // UI 规范 §8.6 / §9.4：⌘\ 隐藏桌宠（侧栏改用 ⌘B）
        e.preventDefault()
        void vault.updateSettings({ showPet: !vault.state.settings.showPet })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // 让 vault 在重命名/删除/导入备份之前能先把编辑器里的内容落盘
  useEffect(() => {
    vault.flushHook = () => Promise.resolve(editorRef.current?.flush() ?? false)
    return () => {
      vault.flushHook = null
    }
  }, [])

  useEffect(() => {
    const flush = () => {
      void editorRef.current?.flush()
      void vault.flushSettings()
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush()
    }
    window.addEventListener('pagehide', flush)
    window.addEventListener('beforeunload', flush)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flush)
      window.removeEventListener('beforeunload', flush)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  // 桌面端关窗先试着把最后一段输入落盘，再真正关闭
  useEffect(() => {
    if (!isTauri) return
    let off: (() => void) | null = null
    let closing = false
    void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow()
      off = await win.onCloseRequested(async (event) => {
        if (closing) return
        event.preventDefault()
        closing = true
        try {
          await editorRef.current?.flush()
          await vault.flushSettings()
        } catch (e) {
          console.warn('[close] flush failed', e)
        }
        // 还有没落盘的内容（或仍有保存错误）时不要关窗，否则这段文字直接消失
        const dirty = editorRef.current?.isDirty() ?? false
        if (dirty || vault.saveErrorCount > 0) {
          closing = false
          vault.flash('还有内容没保存成功，窗口先不关闭；处理保存错误后再退出', 'error')
          return
        }
        await win.destroy().catch(() => undefined)
      })
    })
    return () => off?.()
  }, [])

  useEffect(() => {
    const title = doc ? `${doc.title} — Inkspire` : 'Inkspire'
    document.title = title
    if (!isTauri) return
    void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => {
      void getCurrentWindow().setTitle(title).catch(() => undefined)
    })
  }, [doc?.title])

  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
    }
    const onDrop = (e: DragEvent) => {
      if (!e.dataTransfer?.files.length) return
      e.preventDefault()
      setPendingFiles(Array.from(e.dataTransfer.files))
      vault.setModal({ importOpen: true })
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  const newDoc = useCallback(async () => {
    await editorRef.current?.flush()
    const now = new Date()
    const title = `未命名 ${now.getMonth() + 1}-${now.getDate()} ${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`
    await vault.createDoc({ title, path: `${title}.md`, content: `# ${title}\n\n` })
    setMobileOpen(false)
    setTimeout(() => editorRef.current?.focus(), 60)
  }, [])

  useEffect(() => {
    if (!isTauri) return
    let off: (() => void) | null = null
    void platform.listen<{ action: string }>('inkspire:pet:action', (p) => {
      if (p.action === 'new-note') {
        void newDoc()
        void platform.petActivate()
      } else if (p.action === 'focus') {
        void platform.petActivate()
      } else if (p.action === 'settings') {
        vault.setModal({ settingsOpen: true })
        void platform.petActivate()
      } else if (p.action === 'hide-pet') {
        void vault.updateSettings({ showPet: false })
      } else if (p.action === 'cheer') {
        vault.pet('happy', '谢谢你还记得我 ✦', 2500)
      }
    }).then((u) => (off = u))
    return () => off?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!isTauri || !state.ready) return
    const send = () => {
      const start = new Date()
      start.setHours(0, 0, 0, 0)
      const words = state.docs.filter((d) => d.updatedAt >= start.getTime()).reduce((n, d) => n + d.wordCount, 0)
      void platform.emit('inkspire:pet:stats', { words })
    }
    send()
    const timer = window.setInterval(send, 15_000)
    return () => window.clearInterval(timer)
  }, [state.ready, state.docs.length, state.savedAt])

  const getSelection = useCallback(
    () => editorRef.current?.getSelection() ?? { from: 0, to: 0, text: '' },
    [],
  )

  const openDoc = useCallback(async (id: string, line?: number) => {
    await editorRef.current?.flush()
    await vault.setActive(id)
    if (typeof line === 'number') setJump({ line, token: Date.now() })
    setMobileOpen(false)
  }, [])

  // 重新生成三篇入门文档（只补缺失的，不会覆盖已改过的）
  const restoreSeeds = useCallback(async () => {
    await editorRef.current?.flush()
    const added = await vault.restoreSeedDocs()
    if (added) setEpoch((n) => n + 1)
    return added
  }, [])

  // 打开某篇入门文档；已经被删掉就先补回来
  const openSeedDoc = useCallback(
    async (title: string) => {
      const find = () => vault.state.docs.find((d) => d.title === title || d.path === `${title}.md`)
      const hit = find()
      if (hit) {
        await openDoc(hit.id)
        return
      }
      await restoreSeeds()
      const again = find()
      if (again) await openDoc(again.id)
      else vault.flash(`没有找到《${title}》，可以在设置的数据分区里重新生成入门文档`, 'error')
    },
    [openDoc, restoreSeeds],
  )

  const dismissWelcome = useCallback(() => {
    setWelcome(false)
    try {
      localStorage.setItem('inkspire:welcomed', '1')
    } catch {
      /* 隐私模式写不进去也没关系，本会话内不再显示 */
    }
  }, [])

  // 欢迎条是提示，不是常驻工具条：露个脸就收起，点「知道了」立刻收
  useEffect(() => {
    if (!welcome) return
    const timer = window.setTimeout(() => dismissWelcome(), 12_000)
    return () => window.clearTimeout(timer)
  }, [welcome, dismissWelcome])

  const reloadFromDisk = useCallback(async () => {
    if (!isTauri) {
      vault.flash('浏览器预览没有外部磁盘可刷新', 'info')
      return
    }
    await editorRef.current?.flush()
    if (vault.saveErrorCount > 0) {
      vault.flash('还有文档没保存成功，先处理保存错误再刷新', 'error')
      return
    }
    try {
      const res = await vault.refreshFromDisk()
      const total = res.changed + res.added + res.removed
      if (!total) {
        vault.flash('没有检测到外部修改', 'info')
        return
      }
      if (res.activeChanged) setEpoch((n) => n + 1)
      const parts = [
        res.changed ? `${res.changed} 篇更新` : '',
        res.added ? `${res.added} 篇新增` : '',
        res.removed ? `${res.removed} 篇移除` : '',
      ].filter(Boolean)
      vault.flash(`已从磁盘刷新：${parts.join('、')}`, 'success')
    } catch (e: any) {
      vault.flash(`刷新失败：${e?.message ?? e}`, 'error')
    }
  }, [])

  const closeTab = useCallback(
    async (id: string) => {
      if (id === state.activeId) {
        const idx = openTabs.indexOf(id)
        const next = openTabs.filter((x) => x !== id)
        const target = next[Math.min(idx, next.length - 1)] ?? null
        if (id === state.activeId) await editorRef.current?.flush()
        setOpenTabs(next)
        if (target) await openDoc(target)
        else vault.setActiveId(null)
        if (!target) setMobileOpen(false)
      } else {
        setOpenTabs((prev) => prev.filter((x) => x !== id))
      }
    },
    [openTabs, state.activeId, openDoc],
  )

  const openWiki = useCallback(
    (target: string) => {
      const t = target.trim().toLowerCase()
      const found = vault.state.docs.find(
        (d) => d.title.toLowerCase() === t || d.path.replace(/\.md$/i, '').toLowerCase() === t || d.frontMatter.aliases.some((a) => a.toLowerCase() === t),
      )
      if (found) {
        void openDoc(found.id)
        return
      }
      void vault.createDoc({ title: target.trim(), path: `${target.trim()}.md`, content: `# ${target.trim()}\n\n> 这是一条尚未存在的链接，现在它有了自己的位置。\n` }).then((d) => {
        vault.flash(`已创建《${d.title}》`, 'success')
        setEpoch((n) => n + 1)
      })
    },
    [openDoc],
  )

  const diskHashRef = useRef('')
  const pendingHashRef = useRef('')
  useEffect(() => {
    if (!isTauri || !state.ready) return
    let stopped = false
    let checking = false
    const check = async () => {
      if (stopped || checking || document.visibilityState !== 'visible') return
      checking = true
      try {
        const sig = await platform.vaultSignature()
        if (stopped) return
        if (!diskHashRef.current) {
          diskHashRef.current = sig.hash
          return
        }
        if (sig.hash === diskHashRef.current) {
          pendingHashRef.current = ''
          return
        }
        // 编辑器里还有没落盘的改动：先确认「正在写的这篇」在磁盘上是不是也变了。
        // 两边都动过就停下来问，别让下一次自动保存把磁盘版本悄悄盖掉。
        if (editorRef.current?.isDirty() && vault.state.activeId) {
          const activeDoc = vault.state.docs.find((d) => d.id === vault.state.activeId)
          if (activeDoc && !conflictRef.current) {
            const listing = await platform.vaultList().catch(() => null)
            const file = listing?.files.find((f) => f.path === activeDoc.path)
            if (file && file.content !== activeDoc.content) {
              vault.setHoldWrites(true)
              const next = { docId: activeDoc.id, title: activeDoc.title, path: activeDoc.path, theirs: file.content, theirsAt: file.modified }
              conflictRef.current = next
              setConflict(next)
              pendingHashRef.current = sig.hash
              return
            }
          }
          if (pendingHashRef.current !== sig.hash) {
            pendingHashRef.current = sig.hash
            vault.flash('检测到外部修改；当前还有未保存内容，保存后会再刷新', 'info')
          }
          return
        }
        if (vault.state.savingDocId || vault.saveErrorCount > 0) {
          if (pendingHashRef.current !== sig.hash) {
            pendingHashRef.current = sig.hash
            vault.flash('检测到外部修改；当前还有未保存内容，保存后会再刷新', 'info')
          }
          return
        }
        const res = await vault.refreshFromDisk()
        const total = res.changed + res.added + res.removed
        diskHashRef.current = sig.hash
        pendingHashRef.current = ''
        if (res.activeChanged) setEpoch((n) => n + 1)
        if (total) {
          const parts = [
            res.changed ? `${res.changed} 篇更新` : '',
            res.added ? `${res.added} 篇新增` : '',
            res.removed ? `${res.removed} 篇移除` : '',
          ].filter(Boolean)
          vault.flash(`检测到外部修改，已刷新：${parts.join('、')}`, 'success')
        }
      } catch {
        /* 外部监听失败不打扰写作 */
      } finally {
        checking = false
      }
    }
    const timer = window.setInterval(() => void check(), 20_000)
    void check()
    const onFocus = () => void check()
    window.addEventListener('focus', onFocus)
    return () => {
      stopped = true
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [state.ready])

  // 写盘时发现磁盘被别处改过：和轮询发现时走同一个冲突弹窗
  useEffect(() => {
    vault.onExternalConflict = (info) => {
      if (conflictRef.current) return
      const next = { docId: info.docId, title: info.title, path: info.path, theirs: info.theirs, theirsAt: Date.now() }
      conflictRef.current = next
      setConflict(next)
    }
    return () => {
      vault.onExternalConflict = null
    }
  }, [])

  // ---- 外部改动冲突：三个出口都要保住版本 ----
  const stampFileStamp = (at: number) => {
    const d = new Date(at || Date.now())
    return `${d.getMonth() + 1}-${d.getDate()} ${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`
  }

  /** 把某个版本另存成同一目录下的一篇新文档；失败返回 null（磁盘没写成功就别继续） */
  const saveSideVersion = useCallback(async (c: { title: string; path: string }, content: string, label: string, at: number) => {
    const dir = c.path.split('/').slice(0, -1).join('/')
    const base = c.title.replace(/\.md$/i, '')
    const path = `${dir ? `${dir}/` : ''}${base}（${label} ${stampFileStamp(at)}）.md`
    try {
      return await vault.importDoc({ path, content, frontMatter: parseFrontMatter(content).fm })
    } catch (e: any) {
      vault.flash(`备份版本没能写成新文档：${e?.message ?? e}`, 'error')
      return null
    }
  }, [])

  const closeConflict = useCallback(() => {
    conflictRef.current = null
    setConflict(null)
    pendingHashRef.current = ''
  }, [])

  const resyncDiskHash = useCallback(async () => {
    try {
      diskHashRef.current = (await platform.vaultSignature()).hash
    } catch {
      /* 下次轮询会重新对齐 */
    }
  }, [])

  /** 保留我的：用编辑器里的内容覆盖磁盘 */
  const resolveKeepMine = useCallback(async () => {
    const c = conflictRef.current
    if (!c) return
    // 用户已经决定用我的版本覆盖磁盘，先认下磁盘那一版，别再报一次冲突
    vault.acknowledgeDisk(c.path, c.theirs)
    vault.setHoldWrites(false)
    const ok = await editorRef.current?.flush()
    if (!ok) {
      vault.setHoldWrites(true)
      vault.flash('这篇文章没能写进磁盘，磁盘版本还在；先看顶栏的保存错误提示', 'error')
      return
    }
    closeConflict()
    await resyncDiskHash()
    vault.flash('已用你的版本覆盖磁盘', 'success')
  }, [closeConflict, resyncDiskHash])

  /** 用磁盘的：先把编辑器里的版本存成备份，再收下磁盘版本 */
  const resolveTakeTheirs = useCallback(async () => {
    const c = conflictRef.current
    if (!c) return
    const mine = editorRef.current?.getText() ?? ''
    if (mine && mine !== c.theirs) {
      const backup = await saveSideVersion(c, mine, '我的版本', Date.now())
      if (!backup) return
    }
    vault.acknowledgeDisk(c.path, c.theirs)
    // 收下磁盘版本的过程中继续按住自动保存：此刻编辑器里还是我的正文，
    // 任何一次自动保存都会把刚写进磁盘的版本顶回去。
    const ok = await vault.saveContent(c.docId, c.theirs, 'restore')
    if (!ok) {
      vault.flash('磁盘版本没能读进来，先别关这个窗口', 'error')
      return
    }
    // 编辑器里还是我的正文：把这段已经作废的未落盘编辑丢掉，别让它再写一次盘
    editorRef.current?.discardPendingEdits()
    setEpoch((n) => n + 1)
    closeConflict()
    // 等新编辑器按磁盘内容挂载完，再恢复自动保存。
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    vault.setHoldWrites(false)
    await resyncDiskHash()
    vault.flash('已换成磁盘上的版本；你刚才的改动存成了同一目录下的备份文档', 'success')
  }, [closeConflict, resyncDiskHash, saveSideVersion])

  /** 两边都留：本文档继续用你的版本，磁盘版本另存一篇 */
  const resolveKeepBoth = useCallback(async () => {
    const c = conflictRef.current
    if (!c) return
    vault.acknowledgeDisk(c.path, c.theirs)
    vault.setHoldWrites(false)
    const ok = await editorRef.current?.flush()
    if (!ok) {
      vault.setHoldWrites(true)
      vault.flash('这篇文章没能写进磁盘，先别继续操作', 'error')
      return
    }
    const backup = await saveSideVersion(c, c.theirs, '磁盘版', c.theirsAt)
    if (!backup) {
      vault.flash('本文档已保存为你的版本，但磁盘版本没能另存；可以从最近删除或版本历史里找回', 'error')
      closeConflict()
      await resyncDiskHash()
      return
    }
    closeConflict()
    await resyncDiskHash()
    vault.flash(`两边都留了：磁盘版本存成《${backup.title}》`, 'success')
  }, [closeConflict, resyncDiskHash, saveSideVersion])

  /** 稍后再说：恢复保存，下次检测到外部改动再提醒 */
  const resolveConflictLater = useCallback(() => {
    closeConflict()
    vault.setHoldWrites(false)
    vault.flash('先放一放：已恢复自动保存。下次检测到外部改动还会提醒你', 'info')
  }, [closeConflict])

  const fontMap = { sans: 'var(--font)', serif: 'var(--serif)', mono: 'var(--mono)' } as const
  const appStyle = {
    '--editor-size': `${state.settings.fontSize}px`,
    '--editor-width': `${state.settings.lineWidth}px`,
    '--editor-font': fontMap[state.settings.fontFamily],
  } as CSSProperties

  if (initError) {
    return (
      <div className="app" style={appStyle}>
        <div className="crash">
          <div className="crash-card">
            <h1>书桌没有打开</h1>
            <p>应用没能读取本地数据。文档通常仍在磁盘或浏览器存储里；可以先重试，或检查保存位置与权限。</p>
            <pre>{initError}</pre>
            <div className="crash-actions">
              <button className="tbtn primary" onClick={() => window.location.reload()}>重新加载</button>
              <button className="tbtn" onClick={() => void navigator.clipboard?.writeText(initError)}>复制细节</button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (!state.ready) {
    return (
      <div className="app" style={appStyle}>
        <div className="editor-empty" style={{ height: '100vh' }}>
          <Momo mood="thinking" className="big" />
          <div>墨墨正在整理书桌…</div>
        </div>
      </div>
    )
  }

  const focusMode = state.settings.focusMode
  const showSidebar = sidebarOpen && !focusMode
  // 空书桌时右侧大纲不该再占一列（没有文档就没有「本页大纲」）
  const showOutline = outlineOpen && !focusMode && Boolean(doc)

  return (
    <div className={`app${state.settings.focusMode ? ' focus-mode' : ''}${aiOpen ? ' ai-open' : ''}${narrow ? ' narrow' : ''}`} style={appStyle} data-theme={state.settings.theme}>
      <TopBar
        onNewDoc={() => void newDoc()}
        onOpenImport={() => vault.setModal({ importOpen: true })}
        onOpenSettings={() => vault.setModal({ settingsOpen: true })}
        onOpenPalette={() => vault.setModal({ paletteOpen: true })}
        onToggleSidebar={() => {
          if (state.settings.focusMode) void vault.updateSettings({ focusMode: false })
          setSidebarOpen((v) => !v)
          setMobileOpen((v) => !v)
        }}
        onOpenAI={() => setAiOpen((v) => !v)}
        onRetrySave={() => {
          void editorRef.current?.flush().then((saved) => {
            if (saved) vault.flash('已重新保存', 'success')
            else if (vault.saveErrorCount > 0) vault.flash('仍然无法保存，请检查磁盘权限或当前文档是否被占用', 'error')
          })
        }}
      />

      {welcome && (
        <div
          role="region"
          aria-label="新手引导"
          style={{
            flex: 'none',
            display: 'flex',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 8,
            padding: '8px 14px',
            borderBottom: '2.5px solid var(--line)',
            background: 'var(--card)',
            fontSize: 12.5,
            color: 'var(--ink-soft)',
          }}
        >
          <Icon name="book" size={15} />
          <span style={{ color: 'var(--ink)', fontWeight: 700 }}>这里是你的本地笔记</span>
          <span>内容都是磁盘上的 .md 文件，不上传云端。先看这三篇：</span>
          {['项目介绍', '项目使用', 'Markdown 支持'].map((title) => (
            <button key={title} className="welcome-chip" onClick={() => void openSeedDoc(title)} data-tip={`打开《${title}》`}>
              {title}
            </button>
          ))}
          <span style={{ flex: 1, minWidth: 8 }} />
          <button className="tbtn" onClick={dismissWelcome}>知道了</button>
        </div>
      )}

      <div className={`workspace${showSidebar ? '' : ' sidebar-collapsed'}${showOutline ? '' : ' outline-collapsed'}${mobileOpen ? ' mobile-sidebar-open' : ''}`}>
        <Sidebar
          onOpenDoc={(id, line) => void openDoc(id, line)}
          onNewDoc={() => void newDoc()}
          onOpenImport={() => vault.setModal({ importOpen: true })}
          onOpenGraph={() => setGraphOpen(true)}
          onRenameFolder={async (path, name) => {
            await editorRef.current?.flush()
            await vault.renameFolder(path, name)
          }}
          onFlush={async () => {
            await editorRef.current?.flush()
          }}
        />
        {mobileOpen && <div className="drawer-mask" onClick={() => setMobileOpen(false)} />}

        {doc ? (
          <EditorPane
            key={`${doc.id}-${epoch}`}
            ref={editorRef}
            doc={doc}
            jumpTo={jump}
            onOpenWiki={openWiki}
            onOpenSource={(id, line) => void openDoc(id, line)}
            onOpenVersions={() => vault.setModal({ versionsOpen: true })}
            outlineOpen={showOutline}
            onToggleOutline={() => {
              if (state.settings.focusMode) void vault.updateSettings({ focusMode: false })
              setOutlineOpen((v) => !v)
            }}
            tabs={openTabs.map((id) => {
              const d = state.docs.find((x) => x.id === id)
              return { id, title: d?.title ?? '未命名' }
            })}
            onSwitchTab={(id) => void openDoc(id)}
            onCloseTab={(id) => void closeTab(id)}
          />
        ) : (
          <div className="editor-col">
            <div className="editor-empty">
              <Momo mood="happy" className="big" />
              <div style={{ fontWeight: 800, fontSize: 16, color: 'var(--ink)' }}>书桌是空的</div>
              <div>新建一篇文档，或把 PDF / EPUB / Markdown 拖进窗口；也可以先生成三篇入门文档看看它能做什么。</div>
              <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
                <button className="tbtn primary" onClick={() => void newDoc()}><Icon name="plus" size={15} /> 新建文档</button>
                <button className="tbtn" onClick={() => vault.setModal({ importOpen: true })}><Icon name="download" size={15} /> 导入文件</button>
                <button className="tbtn" onClick={() => void restoreSeeds()}><Icon name="book" size={15} /> 重新生成入门文档</button>
              </div>
            </div>
          </div>
        )}

        {showOutline && (
          <Outline
            onJump={(line) => editorRef.current?.scrollToLine(line)}
            onOpenDoc={(id, line) => void openDoc(id, line)}
            onClose={() => setOutlineOpen(false)}
          />
        )}
      </div>

      {/* 窄屏桌宠收进右下角并缩小、降不透明，避免浮在正文上压字 */}
      {!isTauri && narrow && (
        <style>{`
          .app.narrow .pet {
            left: auto !important;
            top: auto !important;
            right: 6px !important;
            bottom: calc(42px + env(safe-area-inset-bottom, 0px)) !important;
            transform: scale(0.42) !important;
            transform-origin: bottom right;
            opacity: 0.5 !important;
          }
          .app.narrow .pet:hover,
          .app.narrow .pet:focus-within {
            opacity: 1 !important;
          }
        `}</style>
      )}
      {!isTauri && <Pet />}

      {aiOpen && (
        <aside className="ai-drawer" aria-label="AI 助手">
          <Suspense fallback={null}>
          <AiPanel
            onInsert={(text) => editorRef.current?.insertText(text, { block: true })}
            onOpenDoc={(id, line) => void openDoc(id, line)}
            getSelection={getSelection}
            onClose={() => setAiOpen(false)}
          />
          </Suspense>
        </aside>
      )}

      {vault.saveErrorCount > 0 && (
        <div className="save-banner" role="alert">
          <Icon name="refresh" size={15} />
          <div className="save-banner-text">
            <strong>{vault.saveErrorCount} 篇文档没能写进磁盘，刚才的修改还只在内存里</strong>
            <span>
              {Object.entries(state.saveErrors)
                .slice(0, 2)
                .map(([id, err]) => `${state.docs.find((d) => d.id === id)?.title ?? '未命名'}：${err.message}`)
                .join('；')}
            </span>
          </div>
          <button
            type="button"
            className="tbtn"
            onClick={() => {
              const failed = Object.keys(vault.state.saveErrors)
                .map((id) => vault.state.docs.find((d) => d.id === id))
                .filter((d): d is NonNullable<typeof d> => Boolean(d))
              void editorRef.current?.flush().then(() => {
                void Promise.all(failed.map((d) => vault.saveContent(d.id, d.content))).then((results) => {
                  if (results.some(Boolean)) vault.flash('已重新保存', 'success')
                })
              })
            }}
          >
            重试
          </button>
        </div>
      )}

      {state.toast && (
        <div className={`toast ${state.toast.kind}`} role="status" aria-live="polite">
          {state.toast.text}
          <button type="button" className="toast-close" aria-label="关闭提示" onClick={() => vault.dismissToast()}>
            <Icon name="close" size={12} />
          </button>
        </div>
      )}

      <ConfirmHost />
      <TooltipLayer tip={tip} />
      {state.settingsOpen && (
        <Suspense fallback={null}>
        <SettingsModal
          onClose={() => {
            vault.setModal({ settingsOpen: false })
            void vault.flushSettings()
          }}
        />
        </Suspense>
      )}
      {state.importOpen && <Suspense fallback={null}><ImportModal initialFiles={pendingFiles ?? undefined} onClose={() => { vault.setModal({ importOpen: false }); setPendingFiles(null) }} /></Suspense>}
      {state.versionsOpen && doc && (
        <VersionsModal
          doc={doc}
          onClose={() => vault.setModal({ versionsOpen: false })}
          onRestored={() => setEpoch((n) => n + 1)}
        />
      )}
      {graphOpen && (
        <Suspense fallback={null}>
        <GraphModal
          docs={state.docs}
          onOpenDoc={(id) => void openDoc(id)}
          onClose={() => setGraphOpen(false)}
        />
        </Suspense>
      )}
      {healthOpen && (
        <Suspense fallback={null}>
        <HealthModal
          docs={state.docs}
          onOpenDoc={(id, line) => void openDoc(id, line)}
          onOpenGraph={() => {
            setHealthOpen(false)
            setGraphOpen(true)
          }}
          onClose={() => setHealthOpen(false)}
        />
        </Suspense>
      )}
      {aiLogOpen && doc && (
        <Suspense fallback={null}>
        <AiLogModal
          docId={doc.id}
          docTitle={doc.title}
          onRestore={(id) => editorRef.current?.restoreAiEdit(id) ?? false}
          onClose={() => setAiLogOpen(false)}
        />
        </Suspense>
      )}
      {conflict && (
        <ConflictModal
          docTitle={conflict.title}
          mine={editorRef.current?.getText() ?? ''}
          theirs={conflict.theirs}
          theirsAt={conflict.theirsAt}
          onKeepMine={() => void resolveKeepMine()}
          onTakeTheirs={() => void resolveTakeTheirs()}
          onKeepBoth={() => void resolveKeepBoth()}
          onLater={resolveConflictLater}
        />
      )}
      {state.paletteOpen && (
        <CommandPalette
          onClose={() => vault.setModal({ paletteOpen: false })}
          onOpenDoc={(id, line) => void openDoc(id, line)}
          onNewDoc={() => void newDoc()}
          onOpenImport={() => vault.setModal({ importOpen: true })}
          onOpenSettings={() => vault.setModal({ settingsOpen: true })}
          onOpenVersions={() => vault.setModal({ versionsOpen: true })}
          onOpenGraph={() => setGraphOpen(true)}
          onOpenHealth={() => setHealthOpen(true)}
          onReloadFromDisk={() => void reloadFromDisk()}
        />
      )}
    </div>
  )
}
