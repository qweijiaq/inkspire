import test from 'node:test'
import assert from 'node:assert/strict'
import { computeWindow, windowPadding } from '../src/lib/virtualList'

test('列表短的时候整段渲染', () => {
  const win = computeWindow(20, 26, 0, 600, 6)
  assert.deepEqual(win, { start: 0, end: 20 })
})

test('滚到中间只渲染视口附近的行', () => {
  const win = computeWindow(1500, 26, 26 * 700, 600, 6)
  assert.equal(win.start, 694)
  // 视口 600/26 ≈ 23 行 + 多留一行，再各加 6 行缓冲
  assert.equal(win.end, 731)
})

test('滚到顶部时不越过 0', () => {
  const win = computeWindow(1500, 26, 0, 520, 6)
  assert.equal(win.start, 0)
  assert.equal(win.end, 27)
})

test('滚到底部时不越过总数', () => {
  const win = computeWindow(1500, 26, 26 * 1450, 600, 6)
  assert.equal(win.start, 1444)
  assert.equal(win.end, 1481)
  // 剩下的行交给后面的占位块撑高度，滚动条长度不变
  assert.equal(windowPadding(1500, win, 26).after, 19 * 26)
})

test('空列表与异常参数', () => {
  assert.deepEqual(computeWindow(0, 26, 0, 600), { start: 0, end: 0 })
  assert.deepEqual(computeWindow(10, 0, 0, 600), { start: 0, end: 0 })
  assert.deepEqual(computeWindow(10, 26, -50, -10, 3), { start: 0, end: 4 })
})

test('占位块高度让总高度保持不变', () => {
  const total = 1500
  const rowH = 26
  for (const scroll of [0, 26 * 300, 26 * 1450]) {
    const win = computeWindow(total, rowH, scroll, 600, 6)
    const pad = windowPadding(total, win, rowH)
    assert.equal(pad.before + (win.end - win.start) * rowH + pad.after, total * rowH)
  }
})
