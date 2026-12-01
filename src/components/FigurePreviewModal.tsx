import { createPortal } from 'react-dom'
import { Momo } from './Momo'
import { Icon } from './ui/Icon'
import { FIGURE_LABEL, renderFigureSvg, type FigureIssue, type FigureSpec } from '../lib/figures'

export interface FigureDraft {
  spec?: FigureSpec
  loading?: boolean
  error?: string
  range: { from: number; to: number }
  issues?: FigureIssue[]
}

interface Props {
  draft: FigureDraft | null
  /** 校验阶段的检查项 + 渲染后像素检查的检查项，已在外部合并好 */
  issues: FigureIssue[]
  onClose: () => void
  onRegenerate: () => void
  onExportPng: () => void
  onInsert: () => void
}

/**
 * AI 图解预览。写盘逻辑留调用方（它才知道光标位置和撤销记录），
 * 这里只管展示、检查项、四个出口按钮。
 */
export function FigurePreviewModal({ draft, issues, onClose, onRegenerate, onExportPng, onInsert }: Props) {
  if (!draft) return null
  const { spec, loading, error } = draft
  const hasErrorIssue = issues.some((i) => i.level === 'error')

  return createPortal(
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal figure-preview-modal" role="dialog" aria-modal="true" aria-label="AI 图解预览">
        <div className="modal-head">
          <Momo mood={loading ? 'thinking' : error ? 'surprised' : 'happy'} className="momo-mini" />
          <h3>AI 图解 · {spec ? FIGURE_LABEL[spec.kind] : '生成中'}</h3>
          <button className="close" onClick={onClose} aria-label="关闭图解预览">
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="modal-body figure-preview-body">
          {loading && (
            <div className="figure-loading">
              <Momo mood="thinking" className="big" />
              <p>正在把这段内容整理成图…</p>
            </div>
          )}
          {error && (
            <div className="figure-error">
              <b>这次没有生成合格的图</b>
              <p>{error}</p>
            </div>
          )}
          {spec && (
            <div className="cm-md-figure figure-preview-figure">
              <div className="cm-md-figure-body" dangerouslySetInnerHTML={{ __html: renderFigureSvg(spec) }} />
            </div>
          )}
          {!!issues.length && (
            <div className="figure-issues">
              <b>质量检查</b>
              {issues.map((issue, i) => (
                <div key={i} className={issue.level}>
                  <span>{issue.level === 'error' ? '必须修' : '建议改'}</span>
                  {issue.message}
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <span>图规格会以 \`\`\`figure 代码块写入，随时可在源码模式修改</span>
          <div className="right">
            <button className="tbtn" onClick={onClose}>取消</button>
            <button className="tbtn" onClick={onExportPng} disabled={!spec || !!loading}>
              <Icon name="download" size={15} /> 导出 PNG
            </button>
            <button className="tbtn" onClick={onRegenerate} disabled={loading}>重新生成</button>
            <button className="tbtn primary" disabled={!spec || !!loading || !!error || hasErrorIssue} onClick={onInsert}>
              <Icon name="check" size={15} /> 插入图解
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
