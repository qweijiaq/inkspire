import { useMemo, useState } from 'react'
import { dueCards, removeCard, reviewCard, staleCards, useLearning, type LearningCard } from '../lib/learning'
import { readingAgo, useReading } from '../lib/reading'
import { Momo } from './Momo'
import { QuizModal } from './QuizModal'
import { GrowthReport } from './GrowthReport'

function dueLabel(card: LearningCard) {
  const days = Math.ceil((card.due - Date.now()) / 86_400_000)
  if (days <= 0) return '今天'
  if (days === 1) return '明天'
  return `${days} 天后`
}

export function LearningPanel({ onOpenDoc }: { onOpenDoc: (id: string, line?: number) => void }) {
  const state = useLearning()
  const reading = useReading()
  const due = useMemo(() => dueCards(state.cards), [state.cards])
  const weekCards = useMemo(() => state.cards.filter((c) => Date.now() - c.createdAt < 7 * 86_400_000).length, [state.cards])
  const stale = useMemo(() => staleCards(state.cards), [state.cards])
  const [revealed, setRevealed] = useState<Set<string>>(new Set())
  const [tab, setTab] = useState<'due' | 'all'>('due')
  const [quiz, setQuiz] = useState(false)
  const [report, setReport] = useState(false)

  const reveal = (id: string) => setRevealed((prev) => new Set(prev).add(id))
  // 空态给一个真的能点的下一步：有阅读记录就回到那篇文档，没有就把建卡路径说清楚
  const lastRead = reading[0]
  const emptyAction = lastRead ? (
    <div className="learning-empty-action">
      <button type="button" className="tbtn" onClick={() => onOpenDoc(lastRead.docId, Math.max(0, lastRead.line - 1))}>
        回到《{lastRead.title}》
      </button>
    </div>
  ) : null

  return (
    <div className="learning-panel">
      <div className="learning-panel-head">
        <Momo mood="thinking" className="momo-mini" />
        <div>
          <b>共学</b>
          <span>墨墨帮你把读过的内容留久一点</span>
        </div>
      </div>

      {/* 只展示能准确算出来的数字：不显示连续天数/徽章，避免把共学变成打卡 */}
      <div className="learning-stats">
        <div><b>{due.length}</b><span>待复习</span></div>
        <div><b>{weekCards}</b><span>本周新增</span></div>
        <div><b>{state.cards.length}</b><span>卡片总数</span></div>
      </div>

      <div className="learning-week">本周新增 {weekCards} 张 · 累计复习 {state.reviews} 次</div>

      <div className="learning-report-row">
        <button type="button" onClick={() => setReport(true)}>本周回顾</button>
        {stale.length > 0 && <span>有 {stale.length} 张卡超过 14 天没复习</span>}
      </div>

      {reading.length > 0 && (
        <div className="learning-recent">
          <div className="learning-recent-title">最近阅读</div>
          {reading.slice(0, 3).map((r) => (
            <button key={r.docId} type="button" onClick={() => onOpenDoc(r.docId, Math.max(0, r.line - 1))}>
              <b>{r.title}</b>
              <span>{r.section ? `${r.section} · ` : `第 ${r.line} 行 · `}{readingAgo(r.at)}</span>
            </button>
          ))}
        </div>
      )}

      <div className="learning-tabs">
        <button type="button" className={tab === 'due' ? 'on' : ''} onClick={() => setTab('due')}>待复习 {due.length}</button>
        <button type="button" className={tab === 'all' ? 'on' : ''} onClick={() => setTab('all')}>全部 {state.cards.length}</button>
        <button type="button" onClick={() => setQuiz(true)} disabled={!state.cards.length}>考考我</button>
      </div>

      {quiz && <QuizModal cards={state.cards} onClose={() => setQuiz(false)} />}
      {report && <GrowthReport learning={state} reading={reading} onClose={() => setReport(false)} onOpenDoc={onOpenDoc} />}

      {tab === 'due' && (
        <div className="learning-list">
          {!due.length && (
            <div className="learning-empty">
              今天没有到期卡片。在正文里选中一段话，工具条上点「记住」，墨墨会帮你做一张卡。
              {emptyAction}
            </div>
          )}
          {due.map((card) => (
            <div className="learning-card" key={card.id}>
              <div className="learning-card-meta">{card.docTitle}<span>复习 {card.reviews} 次</span></div>
              <b className="learning-question">{card.question}</b>
              {revealed.has(card.id) ? (
                <>
                  <p className="learning-answer">{card.answer}</p>
                  <div className="learning-card-actions">
                    <button type="button" className="tbtn" onClick={() => reviewCard(card.id, false)}>忘了</button>
                    <button type="button" className="tbtn primary" onClick={() => reviewCard(card.id, true)}>记得</button>
                  </div>
                </>
              ) : (
                <div className="learning-card-actions">
                  <button type="button" className="tbtn" onClick={() => onOpenDoc(card.docId)}>看原文</button>
                  <button type="button" className="tbtn primary" onClick={() => reveal(card.id)}>显示答案</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {tab === 'all' && (
        <div className="learning-list">
          {!state.cards.length && (
            <div className="learning-empty">
              还没有卡片。选中一段想留住的话，点工具条上的「记住」，它就会出现在这里。
              {emptyAction}
            </div>
          )}
          {state.cards.map((card) => (
            <div className="learning-card" key={card.id}>
              <div className="learning-card-meta">{card.docTitle}<span>{dueLabel(card)}</span></div>
              <b className="learning-question">{card.question}</b>
              <p className="learning-answer muted">{card.answer}</p>
              <div className="learning-card-actions">
                <button type="button" className="tbtn" onClick={() => onOpenDoc(card.docId)}>看原文</button>
                <button type="button" className="tbtn" onClick={() => removeCard(card.id)}>删除</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
