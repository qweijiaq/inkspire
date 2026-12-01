import { useEffect, useRef, useState } from 'react'
import { vault, useVault } from '../store'
import { Momo } from './Momo'
import { importFile, toDocuments } from '../lib/importers'
import { Checkbox } from './ui/Checkbox'
import { confirmDialog } from '../lib/dialog'
import { useDialogA11y } from './ui/useDialogA11y'
import { Icon } from './ui/Icon'
import type { ImportResult } from '../types'

interface Job {
  id: string
  fileName: string
  size: number
  status: 'queued' | 'parsing' | 'ready' | 'failed' | 'done'
  progress: number
  result?: ImportResult
  error?: string
  mode: 'split' | 'merge'
  excluded: Set<number>
  /** 低质量导入需要用户明确确认 */
  ack: boolean
}

const SCORE_LABEL: Record<string, string> = {
  textExtraction: '文本提取',
  structure: '结构还原',
  chapterSplit: '章节切分',
  tables: '表格',
  images: '图片',
  formulas: '公式',
}

const DROP_EXT = /\.(md|markdown|txt|html?|docx|pdf|epub|zip)$/i

/**
 * 导入失败后给一句能照着做的建议：解析库抛出的原文往往只有技术细节，
 * 用户更需要知道「改哪个文件/换哪种格式」才能让这次导入过去。
 */
function failAdvice(error?: string) {
  const text = (error ?? '').toLowerCase()
  // 加密/口令：pdf.js 的 PasswordException 与各解析器的 decrypt 提示
  if (/password|encrypt|加密|口令|密码/.test(text)) {
    return '这个文件带密码保护：先在阅读器里输入密码另存一份（或去掉密码）再导入。'
  }
  // 编码问题：解码失败或大量替换字符
  if (/utf-?8|decode|encoding|编码|\ufffd/.test(text)) {
    return '字符编码不是 UTF-8：用编辑器「另存为 UTF-8」存成 .md 或 .txt 后再导入。'
  }
  // 体积：内存/范围错误，以及各解析器的超大提示
  if (/rangeerror|out of memory|heap|too large|体积|超过|过大/.test(text)) {
    return '文件太大：先按章节拆成几个小文件，或把正文导出成 Markdown 再导入。'
  }
  if (/扫描件|ocr|文本层/.test(text)) {
    return '这个 PDF 是扫描件：先用 OCR 工具（系统预览或截图识字）转成文本，再导入转换后的文件。'
  }
  if (/zip|压缩包|解压/.test(text)) {
    return '压缩包读不动：确认它没损坏、没有嵌套压缩包，或解压后把里面的文档直接拖进来。'
  }
  if (/epub/.test(text)) {
    return 'EPUB 结构不完整：换成阅读器导出的 EPUB，或先导出成 Markdown 再导入。'
  }
  return '可以先把这个文件导出成 Markdown 再导入；如果还是失败，把原文件和这条报错一起反馈给我们。'
}
const SKIP_DIR = new Set(['node_modules', '.git', '.obsidian', '__MACOSX'])

/** 递归读取拖入的目录：排除隐藏文件/隐藏目录与 node_modules 之类的噪音目录 */
async function readDirectoryEntries(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader()
  const all: FileSystemEntry[] = []
  // readEntries 一次只返回一批，需要反复读到空数组为止
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject))
    if (!batch.length) break
    all.push(...batch)
    if (all.length > 20000) break
  }
  return all
}

async function walkEntry(entry: FileSystemEntry, out: File[], stats: { skipped: number }): Promise<void> {
  if (entry.name.startsWith('.') || SKIP_DIR.has(entry.name)) {
    stats.skipped += 1
    return
  }
  if (entry.isFile) {
    const file = await new Promise<File | null>((resolve) => (entry as FileSystemFileEntry).file(resolve, () => resolve(null)))
    if (!file) return
    if (!DROP_EXT.test(file.name)) {
      stats.skipped += 1
      return
    }
    out.push(file)
    return
  }
  if (entry.isDirectory) {
    const children = await readDirectoryEntries(entry as FileSystemDirectoryEntry)
    for (const child of children) await walkEntry(child, out, stats)
  }
}

export function ImportModal({ onClose, initialFiles }: { onClose: () => void; initialFiles?: File[] }) {
  const state = useVault()
  const [jobs, setJobs] = useState<Job[]>([])
  const [activeId, setActiveId] = useState<string | null>(null)
  const [dragOver, setDragOver] = useState(false)
  // 拖拽读取结果/提示：目录里读了几个文件、跳过了多少噪音、浏览器不支持目录时说清楚
  const [dropNote, setDropNote] = useState('')
  const [folder, setFolder] = useState('导入')
  const [showPreview, setShowPreview] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const folderRef = useRef<HTMLInputElement | null>(null)
  const modalRef = useRef<HTMLDivElement | null>(null)
  useDialogA11y(modalRef, onClose)

  const active = jobs.find((j) => j.id === activeId) ?? null
  // 目录拖拽依赖 Chromium 的 entry API；不支持时按钮路径照旧，只把文案说清楚
  const entryApi = typeof DataTransferItem !== 'undefined' && typeof (DataTransferItem.prototype as any).webkitGetAsEntry === 'function'

  useEffect(() => {
    if (initialFiles?.length) void addFiles(initialFiles)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const update = (id: string, patch: Partial<Job>) => setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, ...patch } : j)))

  const addFiles = async (files: FileList | File[]) => {
    const incoming = Array.from(files)
    const list: File[] = []
    const zipErrors: { fileName: string; error: string }[] = []
    for (const file of incoming) {
      if (!/\.zip$/i.test(file.name)) {
        list.push(file)
        continue
      }
      try {
        const { default: JSZip } = await import('jszip')
        const zip = await JSZip.loadAsync(file)
        const entries = Object.values(zip.files).filter((entry) => !entry.dir)
        for (const entry of entries) {
          if (!/\.(md|markdown|txt|html?|docx|pdf|epub)$/i.test(entry.name)) continue
          const blob = await entry.async('blob')
          const name = entry.name.split('/').pop() || entry.name
          list.push(new File([blob], name, { type: blob.type }))
        }
        if (!entries.length) zipErrors.push({ fileName: file.name, error: '压缩包是空的' })
      } catch (e: any) {
        zipErrors.push({ fileName: file.name, error: `无法解压：${e?.message ?? e}` })
      }
    }

    const created: Job[] = list.map((f) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      fileName: f.name,
      size: f.size,
      status: 'queued',
      progress: 0,
      mode: 'split',
      excluded: new Set(),
      ack: true,
    }))
    const failed: Job[] = zipErrors.map((z) => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      fileName: z.fileName,
      size: 0,
      status: 'failed',
      progress: 0,
      mode: 'merge',
      excluded: new Set(),
      ack: true,
      error: z.error,
    }))
    const allCreated = [...created, ...failed]
    setJobs((prev) => [...prev, ...allCreated])
    if (!activeId && allCreated[0]) setActiveId(allCreated[0].id)

    for (let i = 0; i < list.length; i++) {
      const file = list[i]
      const job = created[i]
      update(job.id, { status: 'parsing', progress: 0.05 })
      try {
        const result = await importFile(file, (p) => update(job.id, { progress: p }))
        update(job.id, {
          status: 'ready',
          progress: 1,
          result,
          mode: result.chapters.length > 1 ? 'split' : 'merge',
          ack: !result.needsConfirmation,
        })
      } catch (e: any) {
        update(job.id, { status: 'failed', error: e?.message ?? String(e) })
      }
    }
    if (list.length) vault.flash(`已加入 ${list.length} 个文件${zipErrors.length ? `，${zipErrors.length} 个压缩包失败` : ''}`, zipErrors.length ? 'info' : 'success')
  }

  /** 真正读取拖入内容：优先用 items + webkitGetAsEntry 递归读取目录，不支持时退回 files */
  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    setDragOver(false)
    const dt = e.dataTransfer
    const items = dt?.items ? Array.from(dt.items) : []
    const entries: FileSystemEntry[] = []
    if (typeof DataTransferItem !== 'undefined' && typeof (DataTransferItem.prototype as any).webkitGetAsEntry === 'function') {
      for (const item of items) {
        if (item.kind !== 'file') continue
        const entry = (item as any).webkitGetAsEntry?.() as FileSystemEntry | null
        if (entry) entries.push(entry)
      }
    }
    if (!entries.length) {
      const files = Array.from(dt?.files ?? [])
      if (files.length) {
        setDropNote(`当前浏览器不支持拖入文件夹，已按文件读取 ${files.length} 个`)
        void addFiles(files)
      } else {
        setDropNote('当前浏览器不支持拖入文件夹，请用下面「选择文件 / 选择文件夹」按钮')
      }
      return
    }
    const out: File[] = []
    const stats = { skipped: 0 }
    let dirs = 0
    try {
      for (const entry of entries) {
        if (entry.isDirectory) dirs += 1
        await walkEntry(entry, out, stats)
      }
    } catch (err: any) {
      setDropNote(`读取拖入内容失败：${err?.message ?? err}`)
      return
    }
    const where = dirs ? `${dirs} 个文件夹里的 ` : ''
    const skipped = stats.skipped ? `，跳过 ${stats.skipped} 个隐藏项或非文档文件` : ''
    if (!out.length) {
      setDropNote(`${where}没有找到可导入的文档${skipped}`)
      return
    }
    setDropNote(`已从${where}${out.length} 个文件开始解析${skipped}`)
    void addFiles(out)
  }

  const commit = async () => {
    let count = 0
    let firstId: string | null = null
    const ready = jobs.filter((j) => j.status === 'ready' && j.result)
    const unconfirmed = ready.filter((j) => j.result!.needsConfirmation && !j.ack)
    if (unconfirmed.length) {
      const ok = await confirmDialog({
        title: '质量较低，仍要导入？',
        message: `${unconfirmed.map((j) => j.fileName).join('、')} 的文本还原或结构可能存在明显缺口（质量低于 90% 或含高风险诊断）。导入后仍可手动修正。`,
        confirmText: '仍然导入',
        danger: true,
      })
      if (!ok) return
    }
    const pending: { doc: ReturnType<typeof toDocuments>[number]; job: Job }[] = []
    for (const job of ready) {
      const result = job.result!
      const chapters = result.chapters.filter((_, i) => !job.excluded.has(i))
      if (!chapters.length && job.mode === 'split') continue
      const docs = toDocuments({ ...result, chapters }, job.mode, folder.trim() || '导入')
      for (const d of docs) pending.push({ doc: d, job })
    }

    // 批量导入时把指向同批文件的链接改写成双链，Notion 的 UUID 文件名也能对上
    const titleMap = new Map<string, string>()
    const uuidMap = new Map<string, string>()
    const firstTitle = new Map<string, string>()
    for (const { doc, job } of pending) {
      const base = (doc.path.split('/').pop() ?? '').replace(/\.md$/i, '').toLowerCase()
      titleMap.set(base, doc.frontMatter.title)
      titleMap.set(doc.frontMatter.title.toLowerCase(), doc.frontMatter.title)
      if (!firstTitle.has(job.fileName)) firstTitle.set(job.fileName, doc.frontMatter.title)
      const uuid = job.fileName.match(/[0-9a-f]{32}/i)?.[0]?.toLowerCase()
      if (uuid && !uuidMap.has(uuid)) uuidMap.set(uuid, doc.frontMatter.title)
    }
    for (const [name, title] of firstTitle) {
      titleMap.set(name.replace(/\.[^.]+$/, '').toLowerCase(), title)
    }
    const repairLinks = (content: string) =>
      content.replace(/\[([^\]]+)\]\(([^)\s]+\.md)(#[^)]*)?\)/g, (whole, label: string, href: string) => {
        if (/^(https?:|mailto:)/i.test(href)) return whole
        let clean = href.split('#')[0].split('/').pop() ?? ''
        try {
          clean = decodeURIComponent(clean)
        } catch {
          /* 保留原文件名 */
        }
        clean = clean.replace(/\.md$/i, '').trim().toLowerCase()
        const uuid = clean.match(/[0-9a-f]{32}/i)?.[0]
        const target = (uuid && uuidMap.get(uuid)) || titleMap.get(clean)
        if (!target) return whole
        const text = label.trim()
        return `[[${target}${text && text !== target ? `|${text}` : ''}]]`
      })

    // 每篇文档会插到列表最前；倒序写入，最终章节顺序才和书里一致。
    // 同时给同批章节分配递增顺序，之后编辑正文不会把文章顶到最上面。
    const baseOrder = vault.nextTreeOrder('bottom')
    const progress = new Map<string, { job: Job; total: number; done: number }>()
    for (const { job } of pending) {
      const row = progress.get(job.id) ?? { job, total: 0, done: 0 }
      row.total += 1
      progress.set(job.id, row)
    }
    try {
      for (let i = pending.length - 1; i >= 0; i--) {
        const { doc, job } = pending[i]
        const created = await vault.importDoc({ ...doc, content: repairLinks(doc.content) } as any, baseOrder + i * 1000)
        firstId = created.id
        count++
        const row = progress.get(job.id)
        if (row) row.done += 1
      }
    } catch (e: any) {
      for (const row of progress.values()) {
        if (row.done < row.total) update(row.job.id, { status: 'failed', error: `导入失败：${e?.message ?? e}` })
        else update(row.job.id, { status: 'done' })
      }
      vault.flash(`导入失败：${e?.message ?? e}`, 'error')
      return
    }
    for (const row of progress.values()) update(row.job.id, { status: 'done' })
    if (count) {
      vault.flash(`已导入 ${count} 篇文档`, 'success')
      vault.pet('happy', '都搬进来啦！', 2400)
      if (vault.state.settings.qiniu.enabled) void vault.uploadAllImagesToQiniu()
      if (firstId) await vault.setActive(firstId)
      onClose()
    } else {
      vault.flash('没有可导入的文档', 'error')
    }
  }

  // 脚注按当前状态说话：没有文件时不要出现「0 个文件待导入」这种没信息量的句子
  const readyJobs = jobs.filter((j) => j.status === 'ready')
  const parsingJobs = jobs.filter((j) => j.status === 'queued' || j.status === 'parsing')
  const failedJobs = jobs.filter((j) => j.status === 'failed')
  const splitJob = readyJobs.find((j) => j.mode === 'split')
  const footText = !jobs.length
    ? '还没有选择文件 · 支持 .md / .txt / .html / .docx / .pdf / .epub 与 .zip 压缩包'
    : parsingJobs.length
      ? `正在解析 ${parsingJobs.length} 个文件…`
      : readyJobs.length
        ? [
            `${readyJobs.length} 个文件待导入`,
            splitJob ? '章节可在上方逐条取消' : '',
            failedJobs.length ? `${failedJobs.length} 个失败，点开可以看原因和建议` : '',
          ].filter(Boolean).join(' · ')
        : `${failedJobs.length} 个文件没能解析，点开可以看原因和修改建议`

  const qualityColor = (v: number) => (v >= 0.85 ? 'var(--mint)' : v >= 0.6 ? 'var(--yellow)' : 'var(--coral)')
  const qualityTextColor = (v: number) => (v >= 0.85 ? 'var(--mint-strong)' : v >= 0.6 ? 'var(--yellow-strong)' : 'var(--coral-strong)')

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal wide" ref={modalRef} role="dialog" aria-modal="true" aria-label="导入文件">
        <div className="modal-head">
          <Momo mood="happy" className="momo-mini" />
          <h3>导入文件</h3>
          <span style={{ fontSize: 11, color: 'var(--ink-faint)' }}>Markdown / TXT / HTML / DOCX / PDF / EPUB</span>
          <button className="close" onClick={onClose} aria-label="关闭导入">
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="modal-body">
          <div
            className={`dropzone${dragOver ? ' over' : ''}`}
            onClick={() => inputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault()
              setDragOver(true)
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => void handleDrop(e)}
          >
            <Momo mood="thinking" className="big" />
            <div>{entryApi ? '把文件或文件夹拖到这里，也可以选择（可多选）' : '把文件拖到这里（当前浏览器不支持拖入文件夹）'}</div>
            {dropNote && <div className="dropzone-note">{dropNote}</div>}
            <div style={{ fontSize: 10.5, marginTop: 4 }}>章节识别会按标题层级与内容长度收敛，避免把每个段落切成一章</div>
            <div className="dropzone-actions">
              <button type="button" className="tbtn" onClick={(e) => { e.stopPropagation(); inputRef.current?.click() }}>
                <Icon name="file" size={14} /> 选择文件
              </button>
              <button type="button" className="tbtn" onClick={(e) => { e.stopPropagation(); folderRef.current?.click() }}>
                <Icon name="folder" size={14} /> 选择文件夹
              </button>
              <span>支持 .zip 压缩包与整目录导入</span>
            </div>
            <input ref={inputRef} type="file" multiple accept=".md,.markdown,.txt,.html,.htm,.docx,.pdf,.epub,.zip" style={{ display: 'none' }} onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = '' }} />
            <input
              ref={folderRef}
              type="file"
              multiple
              style={{ display: 'none' }}
              {...({ webkitdirectory: 'true', directory: 'true' } as any)}
              onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = '' }}
            />
          </div>

          {jobs.length > 0 && (
            <div style={{ marginTop: 14 }}>
              {jobs.map((j) => (
                <div
                  key={j.id}
                  className="import-job"
                  style={{ cursor: 'pointer', background: activeId === j.id ? 'var(--brand-soft)' : 'transparent', borderRadius: 8, padding: '8px 6px' }}
                  onClick={() => setActiveId(j.id)}
                >
                  <Momo mood={j.status === 'failed' ? 'surprised' : j.status === 'ready' ? 'happy' : 'thinking'} className="momo-mini" />
                  <span className="name">{j.fileName}</span>
                  {j.status === 'parsing' && <span className="pbar"><i style={{ width: `${Math.round(j.progress * 100)}%` }} /></span>}
                  {j.status === 'ready' && j.result && <span className="badge">质量 {(j.result.quality.overall * 100).toFixed(0)}%</span>}
                  {j.status === 'failed' && <span className="badge" style={{ background: 'var(--coral-soft)', color: 'var(--coral-strong)' }}>失败</span>}
                  {j.status === 'done' && <span className="badge">已导入</span>}
                  <button
                    className="icon-btn"
                    style={{ color: 'var(--ink-faint)' }}
                    aria-label={`移除 ${j.fileName}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      setJobs((prev) => prev.filter((x) => x.id !== j.id))
                      if (activeId === j.id) setActiveId(null)
                    }}
                  >
                    <Icon name="close" size={13} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {active?.status === 'failed' && (
            <div className="diag high" style={{ marginTop: 10 }}>
              <span className="sev">失败</span>
              <span>
                {active.error}
                <span className="import-advice">{failAdvice(active.error)}</span>
              </span>
            </div>
          )}

          {active?.status === 'ready' && active.result && (
            <div style={{ marginTop: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <b style={{ fontSize: 13 }}>{active.fileName}</b>
                <span className="badge" style={{ background: 'var(--brand-soft)', color: 'var(--brand)', fontSize: 10, padding: '2px 7px', borderRadius: 99 }}>
                  {active.result.importer.toUpperCase()} · {active.result.tier} 档
                </span>
                <span style={{ fontSize: 11, color: 'var(--ink-faint)' }}>
                  {active.result.stats.characters.toLocaleString()} 字 · {active.result.chapters.length} 章
                  {active.result.stats.pageCount ? ` · ${active.result.stats.pageCount} 页` : ''}
                </span>
                <span style={{ marginLeft: 'auto', fontSize: 12, fontWeight: 800, color: qualityTextColor(active.result.quality.overall) }}>
                  质量 {(active.result.quality.overall * 100).toFixed(0)}%
                </span>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 18px', marginTop: 8 }}>
                {Object.entries(active.result.quality.scores).map(([k, v]) => (
                  <div className="quality-row" key={k}>
                    <span className="label">{SCORE_LABEL[k] ?? k}</span>
                    <span className="bar">
                      <i style={{ width: `${Math.round(v * 100)}%`, background: qualityColor(v) }} />
                    </span>
                    <span className="val">{Math.round(v * 100)}</span>
                  </div>
                ))}
              </div>

              {active.result.diagnostics.map((d, i) => (
                <div key={i} className={`diag ${d.severity}`}>
                  <span className="sev">{d.severity}</span>
                  <span>{d.message}</span>
                </div>
              ))}

              {active.result.needsConfirmation && (
                <div className="diag high" style={{ marginTop: 8, alignItems: 'center' }}>
                  <Checkbox
                    checked={active.ack}
                    ariaLabel="确认低质量导入"
                    onChange={(checked) => update(active.id, { ack: checked })}
                  />
                  <span>质量偏低或含高风险诊断；我确认仍要导入这个文件。</span>
                </div>
              )}

              <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 12, flexWrap: 'wrap' }}>
                <div className="seg">
                  <button className={active.mode === 'split' ? 'on' : ''} onClick={() => update(active.id, { mode: 'split' })}>
                    拆成 {active.result.chapters.length} 篇
                  </button>
                  <button className={active.mode === 'merge' ? 'on' : ''} onClick={() => update(active.id, { mode: 'merge' })}>
                    合并为 1 篇
                  </button>
                </div>
                <label style={{ fontSize: 11.5, color: 'var(--ink-soft)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  导入到
                  <input
                    value={folder}
                    onChange={(e) => setFolder(e.target.value)}
                    style={{ width: 110, height: 28, border: '2px solid var(--line-soft)', borderRadius: 7, padding: '0 7px', fontSize: 11.5, background: 'var(--card)', outline: 'none' }}
                  />
                </label>
                <button className="chip clickable" onClick={() => setShowPreview((v) => !v)}>
                  {showPreview ? '收起' : '预览'} Markdown
                </button>
              </div>

              {active.mode === 'split' && (
                <div className="chapter-list">
                  {active.result.chapters.map((ch, i) => (
                    <div
                      className="chapter-item"
                      key={i}
                      onClick={() => {
                        const next = new Set(active.excluded)
                        next.has(i) ? next.delete(i) : next.add(i)
                        update(active.id, { excluded: next })
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      <Checkbox
                        checked={!active.excluded.has(i)}
                        ariaLabel={`导入 ${ch.title}`}
                        onChange={(checked) => {
                          const next = new Set(active.excluded)
                          checked ? next.delete(i) : next.add(i)
                          update(active.id, { excluded: next })
                        }}
                      />
                      <span className="idx">{String(i + 1).padStart(2, '0')}</span>
                      <span className="ct">{ch.title}</span>
                      <span className="cl">{ch.markdown.replace(/\s/g, '').length} 字</span>
                    </div>
                  ))}
                </div>
              )}

              {showPreview && (
                <pre
                  style={{
                    marginTop: 10,
                    maxHeight: 220,
                    overflow: 'auto',
                    background: 'var(--code-bg)',
                    border: '2px solid var(--line-soft)',
                    borderRadius: 10,
                    padding: 10,
                    fontSize: 11,
                    lineHeight: 1.6,
                    whiteSpace: 'pre-wrap',
                    fontFamily: 'var(--mono)',
                  }}
                >
                  {active.result.markdown.slice(0, 3000)}
                </pre>
              )}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <span style={{ fontSize: 11, color: 'var(--ink-faint)' }}>
            {footText}
          </span>
          <div className="right">
            <button className="tbtn" onClick={onClose}>
              取消
            </button>
            <button className="tbtn primary" disabled={!jobs.some((j) => j.status === 'ready')} onClick={() => void commit()}>
              确认导入
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
