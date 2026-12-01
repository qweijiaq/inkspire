import { useMemo, useRef, useState } from 'react'
import { Momo } from './Momo'
import { Icon } from './ui/Icon'
import { useDialogA11y } from './ui/useDialogA11y'
import { DiffView } from './ui/DiffView'
import { diffLines, diffStats } from '../lib/textDiff'

interface Props {
  docTitle: string
  /** 编辑器里的版本（含没落盘的编辑） */
  mine: string
  /** 磁盘上的版本 */
  theirs: string
  /** 磁盘文件的修改时间 */
  theirsAt: number
  onKeepMine: () => void | Promise<void>
  onTakeTheirs: () => void | Promise<void>
  onKeepBoth: () => void | Promise<void>
  onLater: () => void
}

function fmtAt(ts: number): string {
  const d = new Date(ts || Date.now())
  const now = new Date()
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (d.toDateString() === now.toDateString()) return `今天 ${time}`
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 ${time}`
}

/**
 * 外部改动冲突：磁盘上的这篇被别人改过，而编辑器里也有没保存的改动。
 * 三个出口都必须保住版本——「用磁盘的」会先把你这边的内容存成一篇备份文档。
 */
export function ConflictModal({ docTitle, mine, theirs, theirsAt, onKeepMine, onTakeTheirs, onKeepBoth, onLater }: Props) {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const [busy, setBusy] = useState<'' | 'mine' | 'theirs' | 'both'>('')
  const [showDiff, setShowDiff] = useState(false)
  useDialogA11y(dialogRef, onLater)

  const stats = useMemo(() => diffStats(diffLines(theirs, mine)), [mine, theirs])

  const run = async (kind: 'mine' | 'theirs' | 'both', fn: () => void | Promise<void>) => {
    if (busy) return
    setBusy(kind)
    try {
      await fn()
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onLater()}>
      <div className="modal conflict-modal" ref={dialogRef} role="dialog" aria-modal="true" aria-label="外部改动冲突">
        <div className="modal-head">
          <Momo mood="thinking" className="momo-mini" />
          <h3>《{docTitle}》在磁盘上被改过了</h3>
          <button className="close" onClick={onLater} aria-label="稍后再说" disabled={!!busy}>
            <Icon name="close" size={16} />
          </button>
        </div>

        <div className="conflict-body">
          <p className="conflict-lead">
            磁盘上的文件在 <b>{fmtAt(theirsAt)}</b> 被别的程序改过，而你这边还有没保存的改动。下面两个版本都还在，选一个处理方式即可。
          </p>
          <div className="conflict-cols">
            <div className="conflict-col">
              <span className="conflict-col-k">你这边（编辑器）</span>
              <span className="conflict-col-v">
                {mine.split('\n').length.toLocaleString()} 行 · {mine.length.toLocaleString()} 字符
              </span>
            </div>
            <div className="conflict-col">
              <span className="conflict-col-k">磁盘上（外部改动）</span>
              <span className="conflict-col-v">
                {theirs.split('\n').length.toLocaleString()} 行 · {theirs.length.toLocaleString()} 字符
              </span>
            </div>
          </div>
          <div className="conflict-stats">
            以磁盘版本为基准：{stats.added} 行只在你的版本里 · {stats.removed} 行只在磁盘版本里 · {stats.unchanged} 行两边相同
            <button type="button" className="tbtn ghost conflict-link" onClick={() => setShowDiff((v) => !v)}>
              {showDiff ? '收起差异' : '看差异'}
            </button>
          </div>
          {showDiff && <DiffView before={theirs} after={mine} className="conflict-diff" maxRows={400} />}
          <p className="conflict-note">
            选「用磁盘的」时，你这边没保存的内容会先存成一篇《{docTitle}（我的版本）》放进同一个文件夹，随时能找回。
          </p>
        </div>

        <div className="modal-foot">
          <span>没处理之前自动保存会暂停；点「稍后再说」恢复保存，下次检测到外部改动再提醒。</span>
          <div className="right conflict-actions">
            <button className="tbtn" onClick={onLater} disabled={!!busy}>
              稍后再说
            </button>
            <button className="tbtn" onClick={() => void run('theirs', onTakeTheirs)} disabled={!!busy}>
              {busy === 'theirs' ? '处理中…' : '用磁盘的'}
            </button>
            <button className="tbtn" onClick={() => void run('mine', onKeepMine)} disabled={!!busy}>
              {busy === 'mine' ? '处理中…' : '保留我的'}
            </button>
            <button className="tbtn primary" onClick={() => void run('both', onKeepBoth)} disabled={!!busy}>
              {busy === 'both' ? '处理中…' : '两边都留'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
