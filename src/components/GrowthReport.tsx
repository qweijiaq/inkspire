import { useRef } from 'react'
import { createPortal } from 'react-dom'
import { dueCards, type LearningCard, type LearningState } from '../lib/learning'
import { readingAgo, type ReadingSpot } from '../lib/reading'
import { Momo } from './Momo'
import { Icon } from './ui/Icon'
import { useDialogA11y } from './ui/useDialogA11y'

const DAY = 86_400_000
// learning.ts 只存 due 与 interval，不存每次复习的时间戳。为了把「最近一次复习」显示成一个
// 可读的时间点，这里按 reviewCard 的调度规则反推：记得时 due = 复习时刻 + INTERVALS[interval] 天，
// 忘了时 due = 复习时刻 + 10 分钟（与 src/lib/learning.ts 的 INTERVALS 保持一致）。
const INTERVALS = [1, 3, 7, 14, 30]

function lastReviewedAt(cards: LearningCard[]) {
  let latest = 0
  for (const card of cards) {
    if (!card.reviews) continue
    const interval = Math.min(card.interval, INTERVALS.length - 1)
    const at = card.interval > 0 ? card.due - INTERVALS[interval] * DAY : card.due - 10 * 60_000
    if (at > latest) latest = at
  }
  return latest
}

/**
 * 本周回顾：只呈现能准确算出来的数据（新增卡片、读过的文档、累计复习次数、待复习）。
 * 不做徽章、连续天数、等级这类把学习关系变成打卡任务的东西。
 */
export function GrowthReport({
  learning,
  reading,
  onClose,
  onOpenDoc,
}: {
  learning: LearningState
  reading: ReadingSpot[]
  onClose: () => void
  onOpenDoc?: (id: string, line?: number) => void
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  useDialogA11y(dialogRef, onClose)

  const weekCards = learning.cards.filter((c) => Date.now() - c.createdAt < 7 * DAY).length
  const due = dueCards(learning.cards).length
  // reading 按文档去重，只保留最近 30 篇，at 是最后一次阅读时间
  const weekReading = reading.filter((r) => Date.now() - r.at < 7 * DAY)
  const latestRead = reading[0]
  const lastReview = lastReviewedAt(learning.cards)
  const empty = weekCards === 0 && learning.reviews === 0 && weekReading.length === 0

  const openDoc = (docId: string, line: number) => {
    onClose()
    onOpenDoc?.(docId, Math.max(0, line - 1))
  }

  return createPortal(
    <div className="report-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="report-dialog" ref={dialogRef} role="dialog" aria-modal="true" aria-label="本周回顾">
        <div className="report-head">
          <Momo mood="happy" className="momo-mini" />
          <div>
            <b>本周回顾</b>
            <span>只统计你主动读、记、复习的内容</span>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭"><Icon name="close" size={16} /></button>
        </div>

        {empty ? (
          <>
            <p className="report-lede">
              <b>做一张卡就开始了。</b>选中一段想记住的话，点「记住」，这里就会记下你读过什么、复习了多少次。
            </p>
            <div className="report-actions">
              {latestRead && onOpenDoc ? (
                <button className="tbtn primary" type="button" onClick={() => openDoc(latestRead.docId, latestRead.line)}>
                  打开最近读的「{latestRead.title}」
                </button>
              ) : (
                <button className="tbtn" type="button" onClick={onClose}>知道了</button>
              )}
            </div>
          </>
        ) : (
          <>
            <p className="report-lede">
              这周新增了 <b>{weekCards}</b> 张卡片，读过 <b>{weekReading.length}</b> 篇文档；累计复习 <b>{learning.reviews}</b> 次。
              {lastReview
                ? ` 最近一次复习是 ${readingAgo(lastReview)}。`
                : ' 还没有复习记录，到期的卡片会出现在共学里。'}
              这些只是记录，什么时候来都行。
            </p>

            <div className="report-stats">
              <div><b>{weekCards}</b><span>本周新增卡片</span></div>
              <div><b>{weekReading.length}</b><span>本周读过文档</span></div>
              <div><b>{learning.reviews}</b><span>累计复习次数</span></div>
              <div><b>{due}</b><span>待复习</span></div>
            </div>

            <div className="report-docs">
              <div className="report-docs-title">这周读过的文档</div>
              {weekReading.length === 0 && <p className="report-docs-empty">这周还没有阅读记录，打开一篇文档就会记在这里。</p>}
              {weekReading.slice(0, 5).map((r) => (
                <button key={r.docId} type="button" onClick={() => openDoc(r.docId, r.line)} data-tip={r.section ?? `第 ${r.line} 行`}>
                  <b>{r.title}</b>
                  <span>{r.section ? r.section : `第 ${r.line} 行`} · {readingAgo(r.at)}</span>
                </button>
              ))}
            </div>

            <div className="report-note">
              {due > 0
                ? `现在有 ${due} 张卡到期。想复习的时候点开共学就行，不用赶进度。`
                : '现在没有到期卡片。看点什么、记点什么，都会被记下来。'}
            </div>

            <div className="report-actions">
              <button className="tbtn primary" type="button" onClick={onClose}>知道了</button>
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}
