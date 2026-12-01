import { Momo } from './Momo'
import { Icon } from './ui/Icon'
import { DiffView } from './ui/DiffView'
import type { ChangeBlock } from '../lib/textDiff'
import type { AISuggestion, SourceRef } from '../types'

export interface HunkInfo {
  blocks: ChangeBlock[]
  accepted: Set<number>
  preview: string
}

interface Props {
  suggestion: AISuggestion
  hunkInfo: HunkInfo | null
  /** 被手动保留原文的改动块，块号集合 */
  skippedBlocks: Set<number>
  /** 只有改写类建议才提供「换个说法」，其它模式不渲染这个按钮 */
  canVariant: boolean
  onClose: () => void
  onSelectVariant: (index: number) => void
  onToggleBlock: (id: number) => void
  onUseAllBlocks: () => void
  onAccept: () => void
  onDiscard: () => void
  onAnotherWay: () => void
  onRetry: () => void
  onOpenSource: (docId: string, line: number) => void
}

/**
 * AI 建议卡：候选版本、按块采纳、diff、改动理由、来源、底部操作。
 * 所有会改文档的动作都交给调用方（它要维护撤销记录和光标位置）。
 */
export function AiSuggestionSheet({
  suggestion,
  hunkInfo,
  skippedBlocks,
  canVariant,
  onClose,
  onSelectVariant,
  onToggleBlock,
  onUseAllBlocks,
  onAccept,
  onDiscard,
  onAnotherWay,
  onRetry,
  onOpenSource,
}: Props) {
  const previewText = hunkInfo?.preview ?? suggestion.text
  const originalText = suggestion.displayOriginal ?? suggestion.original ?? ''

  return (
    <div className="ai-sheet">
      <div className="ai-sheet-head">
        <Momo mood={suggestion.streaming ? 'thinking' : 'happy'} className="momo-mini" />
        <span>墨墨 · {suggestion.title}</span>
        {(suggestion.displayOriginal ?? suggestion.original) && (
          <span style={{ fontWeight: 600, opacity: 0.7 }}>{suggestion.wholeDoc ? '（将替换全文）' : '（将替换选区）'}</span>
        )}
        {suggestion.original && !suggestion.streaming && (
          <span className="ai-diff-stat">
            <b>+{previewText.length}</b> / <em>-{originalText.length}</em> 字符
          </span>
        )}
        <span className="grow" />
        {suggestion.streaming && <span style={{ fontSize: 10.5, fontWeight: 600 }}>生成中…</span>}
        <button onClick={onClose}>esc 关闭</button>
      </div>
      <div className="ai-body">
        {!!suggestion.variants?.length && suggestion.variants.length > 1 && (
          <div className="ai-variants" role="tablist" aria-label="候选版本">
            {suggestion.variants.map((v, i) => (
              <button
                key={`${v.label}-${i}`}
                role="tab"
                aria-selected={suggestion.variantIdx === i}
                className={`ai-variant${suggestion.variantIdx === i ? ' on' : ''}`}
                onClick={() => onSelectVariant(i)}
              >
                {v.label}
              </button>
            ))}
          </div>
        )}
        {hunkInfo && (
          <div className="ai-blocks" role="group" aria-label="按块采纳">
            <span className="ai-blocks-label">改动块</span>
            {hunkInfo.blocks.map((b) => {
              const keep = skippedBlocks.has(b.id)
              const head = (b.after.length ? b.after : b.before).join(' ／ ').slice(0, 60)
              return (
                <button
                  key={b.id}
                  className={`ai-block${keep ? ' off' : ''}`}
                  aria-pressed={!keep}
                  data-tip={`${keep ? '这一块保留原文：' : '这一块会写进去：'}${head || '（空行）'}`}
                  onClick={() => onToggleBlock(b.id)}
                >
                  {keep ? '第 ' + (b.id + 1) + ' 块 · 保留原文' : '第 ' + (b.id + 1) + ' 块'}
                </button>
              )
            })}
            {hunkInfo.accepted.size < hunkInfo.blocks.length && (
              <button className="ai-block-all" onClick={onUseAllBlocks}>
                全用
              </button>
            )}
          </div>
        )}
        {suggestion.original && suggestion.streaming && <span className="orig">{originalText}</span>}
        {suggestion.original && !suggestion.streaming ? (
          <DiffView before={originalText} after={previewText} className="ai-diff" />
        ) : (
          <span className={suggestion.streaming ? 'ai-cursor' : ''}>{suggestion.text || '…'}</span>
        )}
        {suggestion.reason && !suggestion.streaming && (
          <div className="ai-reason">
            <b>改动理由</b>
            {suggestion.reason}
          </div>
        )}
        {suggestion.error && <div style={{ color: 'var(--coral-strong)', marginTop: 6 }}>{suggestion.error}</div>}
        {!!suggestion.sources?.length && (
          <div className="ai-sources">
            <span className="ai-sources-label">来源</span>
            {suggestion.sources.map((src: SourceRef, i: number) => (
              <button key={`${src.docId}-${i}`} className="ai-source" data-tip={src.excerpt} onClick={() => onOpenSource(src.docId, src.line)}>
                {src.title} · L{src.line + 1}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="ai-actions">
        <button
          className="tbtn primary"
          disabled={suggestion.streaming || !previewText.trim() || !!suggestion.error || (!!hunkInfo && hunkInfo.accepted.size === 0)}
          data-tip={hunkInfo && hunkInfo.accepted.size === 0 ? '所有改动块都选了保留原文，没有可写入的内容' : undefined}
          onClick={onAccept}
        >
          <Icon name="check" size={15} /> 采纳
        </button>
        <button className="tbtn" onClick={onDiscard}>丢弃</button>
        {canVariant && suggestion.original && !suggestion.streaming && (
          <button className="tbtn" data-tip="同一处再生成一版，风格不同，可对比着挑" onClick={onAnotherWay}>
            换个说法
          </button>
        )}
        <button className="tbtn ghost" onClick={onRetry}>重试</button>
        <span className="hint">建议态不会自动写入，你点头它才落笔</span>
      </div>
    </div>
  )
}
