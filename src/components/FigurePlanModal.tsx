import { createPortal } from 'react-dom'
import { Momo } from './Momo'
import { Icon } from './ui/Icon'
import { Checkbox } from './ui/Checkbox'
import { FIGURE_LABEL, type FigureIssue, type FigureSpec } from '../lib/figures'

export interface FigurePlanItem {
  section: string
  body: string
  spec: FigureSpec
  selected: boolean
  busy?: boolean
  issues?: FigureIssue[]
}

export interface FigurePlanDraft {
  loading?: boolean
  error?: string
  items?: FigurePlanItem[]
}

interface Props {
  plan: FigurePlanDraft | null
  onClose: () => void
  onRegenerateAll: () => void
  onInsert: () => void
  /** 单张重画，参数是提纲里的序号 */
  onRetryItem: (index: number) => void
  onToggleItem: (index: number, checked: boolean) => void
}

/** 整篇配图的视觉提纲。勾选与插入都在调用方落笔，这里只排版。 */
export function FigurePlanModal({ plan, onClose, onRegenerateAll, onInsert, onRetryItem, onToggleItem }: Props) {
  if (!plan) return null
  const { loading, error, items } = plan

  return createPortal(
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal figure-plan-modal" role="dialog" aria-modal="true" aria-label="整篇配图提纲">
        <div className="modal-head">
          <Momo mood={loading ? 'thinking' : error ? 'surprised' : 'happy'} className="momo-mini" />
          <h3>整篇配图 · 视觉提纲</h3>
          <button className="close" onClick={onClose} aria-label="关闭配图提纲">
            <Icon name="close" size={16} />
          </button>
        </div>
        <div className="modal-body">
          {loading && (
            <div className="figure-loading">
              <Momo mood="thinking" className="big" />
              <p>正在按章节整理视觉提纲…</p>
            </div>
          )}
          {error && (
            <div className="figure-error">
              <b>没有拿到可用提纲</b>
              <p>{error}</p>
            </div>
          )}
          {!!items?.length && (
            <div className="figure-plan-list">
              {items.map((item, i) => {
                const hasError = (item.issues ?? []).some((x) => x.level === 'error')
                return (
                  <div key={`${item.section}-${i}`} className={`figure-plan-item${item.selected ? ' on' : ''}${hasError ? ' invalid' : ''}`}>
                    <Checkbox
                      checked={item.selected && !hasError}
                      ariaLabel={`为 ${item.section} 配图`}
                      onChange={(checked) => onToggleItem(i, checked)}
                    />
                    <div className="figure-plan-main">
                      <div className="figure-plan-title">
                        <span>{item.section}</span>
                        <em>{FIGURE_LABEL[item.spec.kind]}</em>
                        <button type="button" className="figure-plan-retry" disabled={item.busy} onClick={() => onRetryItem(i)}>
                          {item.busy ? '生成中…' : '重生成'}
                        </button>
                      </div>
                      <b>{item.spec.title}</b>
                      {item.spec.focus && <p>{item.spec.focus}</p>}
                      {hasError ? (
                        <div className="figure-plan-issues">
                          {(item.issues ?? []).filter((x) => x.level === 'error').map((x, k) => <span key={k}>{x.message}</span>)}
                        </div>
                      ) : (item.issues ?? []).length > 0 ? (
                        <div className="figure-plan-issues warn">{(item.issues ?? [])[0].message}</div>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <span>先选图，再插入；有“必须修”的图不会写入</span>
          <div className="right">
            <button className="tbtn" onClick={onClose}>取消</button>
            <button className="tbtn" disabled={!!loading} onClick={onRegenerateAll}>重新生成全部</button>
            <button className="tbtn primary" disabled={!items?.some((i) => i.selected) || !!loading} onClick={onInsert}>
              <Icon name="check" size={15} /> 插入选中的图解
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  )
}
