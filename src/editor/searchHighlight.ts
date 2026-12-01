import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view'

/** 一次查找里命中的区间；current 是当前停靠的那一处 */
export interface SearchRange {
  from: number
  to: number
  current?: boolean
}

const matchMark = Decoration.mark({ class: 'cm-find-match' })
const currentMark = Decoration.mark({ class: 'cm-find-current' })

export const setSearchRanges = StateEffect.define<SearchRange[]>()

/**
 * 自研查找条的高亮层。默认的 @codemirror/search 面板会带一套英文界面和原生复选框，
 * 这里只保留命中高亮，界面交给 React。
 */
export const searchHighlight = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setSearchRanges)) {
        const marks = effect.value
          .filter((range) => range.to > range.from)
          .map((range) => (range.current ? currentMark : matchMark).range(range.from, range.to))
        return Decoration.set(marks, true)
      }
    }
    // 正文一改，旧的坐标就不可信了；查找条会重新算一遍
    return tr.docChanged ? Decoration.none : value
  },
  provide: (field) => EditorView.decorations.from(field),
})
