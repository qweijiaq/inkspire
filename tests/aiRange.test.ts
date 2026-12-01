import test from 'node:test'
import assert from 'node:assert/strict'
import { locateBlockRange, clampPos, blockInsert } from '../src/lib/aiPolish'

const applyRange = (full: string, range: { from: number; to: number }, text: string) =>
  full.slice(0, range.from) + text + full.slice(range.to)

test('采纳改写：区间内文本未变时落在原选区，做替换而不是在选区后插入', () => {
  const full = '# 标题\n\n原文段落\n\n结尾\n'
  const from = full.indexOf('原文段落')
  const to = from + '原文段落'.length

  const range = locateBlockRange(full, from, to, '原文段落')
  assert.deepEqual(range, { from, to })
  assert.ok(range!.to > range!.from, '必须是非空区间，走替换分支')

  const next = applyRange(full, range!, '改后段落')
  assert.equal(next, '# 标题\n\n改后段落\n\n结尾\n')
  assert.ok(!next.includes('原文段落'), '不能保留原文（否则是插在选区后）')
  assert.ok(next.indexOf('改后段落') === from, '新文本应出现在原选区位置')
})

test('采纳改写：文档在前面插入内容后，按原文重新定位而不是用过期的坐标', () => {
  const original = '原文段落'
  const staleFrom = 5
  const staleTo = staleFrom + original.length
  const full = '# 标题\n\n新增的一段\n\n' + original + '\n\n结尾\n'
  const expectedFrom = full.indexOf(original)

  const range = locateBlockRange(full, staleFrom, staleTo, original)
  assert.deepEqual(range, { from: expectedFrom, to: expectedFrom + original.length })

  const next = applyRange(full, range!, '改后段落')
  assert.equal(next, '# 标题\n\n新增的一段\n\n改后段落\n\n结尾\n')
  assert.ok(!next.includes(original))
})

test('采纳改写：原文重复出现时取离原位置最近的一处', () => {
  const original = '重复段落'
  const full = original + '\n\n中间\n\n' + original + '\n'
  const nearSecond = full.lastIndexOf(original)

  const range = locateBlockRange(full, nearSecond, nearSecond + original.length, original)
  assert.deepEqual(range, { from: nearSecond, to: nearSecond + original.length })

  const nearFirst = locateBlockRange(full, 0, original.length, original)
  assert.deepEqual(nearFirst, { from: 0, to: original.length })
})

test('采纳改写：原文已不在文档中时返回 null（调用方不应替换也不应插入）', () => {
  const full = '# 标题\n\n完全不同的段落\n'
  assert.equal(locateBlockRange(full, 5, 13, '原文段落'), null)
})

test('采纳改写：original 为空时保留 clamp 后的区间；越界坐标被夹到文档范围内', () => {
  assert.deepEqual(locateBlockRange('abcdef', 2, 99, ''), { from: 2, to: 6 })
  assert.deepEqual(locateBlockRange('abcdef', -5, 999, ''), { from: 0, to: 6 })
  assert.deepEqual(locateBlockRange('abcdef', -5, 999, 'abc'), { from: 0, to: 3 })
  assert.equal(clampPos(-5, 0, 6), 0)
  assert.equal(clampPos(99, 0, 6), 6)
  assert.equal(clampPos(3, 0, 6), 3)
})

test('全文润色：带 front matter 时区间应覆盖整段正文，替换后 front matter 不变', () => {
  const full = '---\ntitle: 笔记\n---\n\n# 标题\n\n正文\n'
  const body = '# 标题\n\n正文\n'
  const from = full.length - body.length
  const to = full.length

  const range = locateBlockRange(full, from, to, body)
  assert.deepEqual(range, { from: full.indexOf('# 标题'), to: full.length })

  const next = applyRange(full, range!, '# 标题\n\n改写后的正文\n')
  assert.equal(next, '---\ntitle: 笔记\n---\n\n# 标题\n\n改写后的正文\n')
  assert.ok(next.startsWith('---\ntitle: 笔记\n---\n'), 'front matter 必须保留')
})
test('blockInsert：返回待插入片段，按上文补齐空行，摘要追加带尾随空行', () => {
  assert.equal(blockInsert('abc', 0, 'X', false), 'X')
  assert.equal(blockInsert('a\n', 2, 'X', false), '\nX')
  assert.equal(blockInsert('a\nb', 3, 'X', false), '\n\nX')
  assert.equal(blockInsert('abc', 3, 'X', true), '\n\nX\n\n')
})
