import { createPortal } from 'react-dom'
import { Momo } from './Momo'
import { Icon } from './ui/Icon'

export interface CoverDraft {
  loading?: boolean
  error?: string
  dataUrl?: string
  url?: string
  blob?: Blob
}

interface Props {
  draft: CoverDraft | null
  title: string
  editPrompt: string
  onEditPromptChange: (value: string) => void
  /** 参考图编辑只支持阿里云百炼，其它服务商这里传 false 并给出说明 */
  canEdit: boolean
  editPlaceholder: string
  remaining: number
  onClose: () => void
  onRegenerate: () => void
  onEdit: () => void
  onDownload: () => void
  onInsert: () => void
}

/** AI 封面预览。落盘与插图由调用方负责，这里只负责预览和四个出口。 */
export function CoverPreviewModal({
  draft,
  title,
  editPrompt,
  onEditPromptChange,
  canEdit,
  editPlaceholder,
  remaining,
  onClose,
  onRegenerate,
  onEdit,
  onDownload,
  onInsert,
}: Props) {
  if (!draft) return null
  const { loading, error, dataUrl, url } = draft
  const hasImage = !!(dataUrl || url)
  const editDisabled = !canEdit || !!loading || !hasImage

  return createPortal(
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal cover-modal" role="dialog" aria-modal="true" aria-label="AI 封面预览">
        <div className="modal-head">
          <Momo mood={loading ? 'thinking' : error ? 'surprised' : 'happy'} className="momo-mini" />
          <h3>AI 封面 · {title}</h3>
          <button className="close" onClick={onClose} aria-label="关闭封面预览">
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="modal-body cover-preview-body">
          {loading && (
            <div className="figure-loading">
              <Momo mood="thinking" className="big" />
              <p>正在画封面，通常需要十几秒…</p>
            </div>
          )}
          {error && (
            <div className="figure-error">
              <b>封面没有生成</b>
              <p>{error}</p>
            </div>
          )}
          {hasImage && <img src={dataUrl || url} alt={`${title} 封面`} />}
        </div>
        <div className="cover-edit-bar">
          <input
            value={editPrompt}
            onChange={(e) => onEditPromptChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !loading) onEdit()
            }}
            placeholder={editPlaceholder}
            aria-label="封面修改要求"
            disabled={editDisabled}
          />
          <button className="tbtn" onClick={onEdit} disabled={editDisabled || !editPrompt.trim()} data-tip="只支持阿里云百炼；会再消耗 1 张封面额度">
            <Icon name="wand" size={15} /> 按这张修改
          </button>
        </div>
        <div className="modal-foot">
          <span>
            封面会保存到 \`assets/covers/\`，并在 H1 后插入图片引用 · 今日该文档还可生成 {remaining} 张
          </span>
          <div className="right">
            <button className="tbtn" onClick={onClose}>取消</button>
            <button className="tbtn" onClick={onRegenerate} disabled={!!loading}>重新生成</button>
            <button className="tbtn" onClick={onDownload} disabled={!hasImage}>
              <Icon name="download" size={15} /> 下载 PNG
            </button>
            <button className="tbtn primary" onClick={onInsert} disabled={!hasImage}>
              <Icon name="check" size={15} /> 保存并插入
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
