import test from 'node:test'
import assert from 'node:assert/strict'
import { diffChangeBlocks, diffLines, diffStats, mergeChangeBlocks } from '../src/lib/textDiff'
import { diffWords } from '../src/lib/diff'

const rebuildAfter = (rows: { type: 'same' | 'add' | 'del'; text: string }[]) =>
  rows.filter((row) => row.type !== 'del').map((row) => row.text).join('\n')

const rebuildBefore = (rows: { type: 'same' | 'add' | 'del'; text: string }[]) =>
  rows.filter((row) => row.type !== 'add').map((row) => row.text).join('\n')

test('diffLines：改动行被标记，且两个方向都能拼回原文', () => {
  const before = '# 标题\n\n第一段\n\n第二段\n\n第三段'
  const after = '# 标题\n\n第一段（改）\n\n第二段\n\n新增一段\n\n第三段'

  const rows = diffLines(before, after)
  assert.ok(rows.some((row) => row.type === 'del'))
  assert.ok(rows.some((row) => row.type === 'add'))
  assert.ok(rows.some((row) => row.type === 'same'))
  assert.equal(rebuildAfter(rows), after)
  assert.equal(rebuildBefore(rows), before)
})

test('diffLines：内容相同时全部是 same，统计无增删', () => {
  const text = '同一段\n第二行'
  const rows = diffLines(text, text)
  assert.deepEqual(rows, [
    { type: 'same', text: '同一段' },
    { type: 'same', text: '第二行' },
  ])
  assert.deepEqual(diffStats(rows), { added: 0, removed: 0, unchanged: 2 })
})

test('diffLines：空文档边界', () => {
  const rows = diffLines('', '')
  assert.deepEqual(rows, [{ type: 'same', text: '' }])

  const added = diffLines('', 'a\nb')
  // 空串按一行空内容处理：先删掉空行，再新增两行
  assert.deepEqual(added.map((row) => row.type), ['del', 'add', 'add'])
  assert.equal(rebuildAfter(added), 'a\nb')
  assert.equal(rebuildBefore(added), '')

  const removed = diffLines('a\nb', '')
  assert.deepEqual(removed.map((row) => row.type), ['del', 'del', 'add'])
  assert.equal(rebuildAfter(removed), '')
  assert.equal(rebuildBefore(removed), 'a\nb')
})

test('diffStats：统计新增 / 删除 / 未变行数', () => {
  const before = 'a\nb\nc'
  const after = 'a\nB\nc\nd'
  assert.deepEqual(diffStats(diffLines(before, after)), {
    added: 2,
    removed: 1,
    unchanged: 2,
  })
})

test('diffWords：词级 diff 能拼回 before 与 after', () => {
  const before = 'hello world'
  const after = 'hello there world'
  const parts = diffWords(before, after)
  assert.ok(parts.every((part) => ['equal', 'add', 'remove'].includes(part.op)))
  assert.equal(parts.filter((part) => part.op !== 'remove').map((part) => part.text).join(''), after)
  assert.equal(parts.filter((part) => part.op !== 'add').map((part) => part.text).join(''), before)
})

test('diffWords：中文按字比较同样能往返', () => {
  const before = '你好世界'
  const after = '你好朋友'
  const parts = diffWords(before, after)
  assert.equal(parts.filter((part) => part.op !== 'remove').map((part) => part.text).join(''), after)
  assert.equal(parts.filter((part) => part.op !== 'add').map((part) => part.text).join(''), before)
})

test('diffWords：完全相同的文本只产生 equal', () => {
  const parts = diffWords('保持不变的一段', '保持不变的一段')
  assert.deepEqual(parts, [{ op: 'equal', text: '保持不变的一段' }])
})
test('diffChangeBlocks：连续改动行聚成一块，中间有相同行才断块', () => {
  const adjacent = diffChangeBlocks('a\nb\nc\nd', 'a\nB\nC\nd')
  assert.equal(adjacent.length, 1)
  assert.deepEqual(adjacent[0].before, ['b', 'c'])
  assert.deepEqual(adjacent[0].after, ['B', 'C'])

  const split = diffChangeBlocks('a\nb\nsame\nc\nd', 'a\nB\nsame\nC\nd')
  assert.equal(split.length, 2)
  assert.deepEqual(split[0].before, ['b'])
  assert.deepEqual(split[1].after, ['C'])
  assert.deepEqual(split.map((b) => b.id), [0, 1])
})

test('diffChangeBlocks：只删或只增的块另一侧为空', () => {
  const onlyAdd = diffChangeBlocks('a\nb', 'a\nx\ny\nb')
  assert.equal(onlyAdd.length, 1)
  assert.deepEqual(onlyAdd[0].before, [])
  assert.deepEqual(onlyAdd[0].after, ['x', 'y'])

  const onlyDel = diffChangeBlocks('a\nx\nb', 'a\nb')
  assert.equal(onlyDel.length, 1)
  assert.deepEqual(onlyDel[0].before, ['x'])
  assert.deepEqual(onlyDel[0].after, [])
})

test('mergeChangeBlocks：全勾等同新版本，全不勾等同原文', () => {
  const before = '# 标题\n\n原句一。\n\n原句二。'
  const after = '# 标题\n\n改句一。\n\n原句二。\n\n新增段。'
  const blocks = diffChangeBlocks(before, after)
  const all = new Set(blocks.map((b) => b.id))
  assert.equal(mergeChangeBlocks(before, after, all), after)
  assert.equal(mergeChangeBlocks(before, after, new Set()), before)
})

test('mergeChangeBlocks：只采纳其中一块时，另一块保留原文', () => {
  const before = '甲\n乙\n丙\n丁'
  const after = '甲\n乙改\n丙\n丁改'
  const blocks = diffChangeBlocks(before, after)
  assert.equal(blocks.length, 2)
  // 只采纳第二块
  const merged = mergeChangeBlocks(before, after, new Set([1]))
  assert.equal(merged, '甲\n乙\n丙\n丁改')
})
