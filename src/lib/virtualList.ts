/**
 * 长列表按行等高的可视窗口计算。
 *
 * 大纲在长文里可能有上千个标题：全部挂到 DOM 上，任何一次样式变化都会让浏览器重排整张列表，
 * 编辑器每输入一个字都要为它付十几毫秒。这里只算「当前滚动位置真正需要渲染的行」，
 * 用前后两个等高占位块撑住滚动高度。
 */
export interface ListWindow {
  /** 第一行（含） */
  start: number
  /** 最后一行（不含） */
  end: number
}

export function computeWindow(
  total: number,
  rowH: number,
  scrollTop: number,
  viewportH: number,
  overscan = 6,
): ListWindow {
  if (total <= 0 || rowH <= 0) return { start: 0, end: 0 }
  const safeScroll = Math.max(0, scrollTop)
  const first = Math.floor(safeScroll / rowH)
  const visible = Math.ceil(Math.max(0, viewportH) / rowH) + 1
  const start = Math.max(0, Math.min(total, first - Math.max(0, overscan)))
  const end = Math.max(start, Math.min(total, first + visible + Math.max(0, overscan)))
  return { start, end }
}

/** 前后占位块的高度，写回滚动容器时保持滚动条位置不变 */
export function windowPadding(total: number, win: ListWindow, rowH: number): { before: number; after: number } {
  return {
    before: Math.max(0, win.start) * rowH,
    after: Math.max(0, total - win.end) * rowH,
  }
}
