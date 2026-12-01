import test from 'node:test'
import assert from 'node:assert/strict'
import {
  protectImagesForPolish,
  restoreImagesAfterPolish,
  splitBodyForPolish,
} from '../src/lib/aiPolish'

test('protectImagesForPolish / restoreImagesAfterPolish：图片往返还原', () => {
  const body = [
    '前言段落。',
    '',
    '![架构图](data:image/png;base64,AAAABBBBCCCC)',
    '',
    '![外链图](https://example.com/a.png "标题")',
    '',
    '结尾段落。',
  ].join('\n')

  const { text, images } = protectImagesForPolish(body)
  assert.equal(images.length, 2)
  assert.deepEqual(
    images.map((img) => img.token),
    ['[[INKSPIRE_IMAGE_1]]', '[[INKSPIRE_IMAGE_2]]'],
  )
  assert.ok(text.includes('[[INKSPIRE_IMAGE_1]]'))
  assert.ok(text.includes('[[INKSPIRE_IMAGE_2]]'))
  // 占位后正文里不应再残留 base64 / 图片语法
  assert.ok(!text.includes('base64'))
  assert.ok(!text.includes('!['))

  assert.equal(restoreImagesAfterPolish(text, images), body)
})

test('protectImagesForPolish：不改动普通链接，无图片时原样返回', () => {
  const body = '参见 [文档](https://example.com/doc) 以及 ![只有一个](https://example.com/b.png)'
  const { text, images } = protectImagesForPolish(body)
  assert.equal(images.length, 1)
  assert.ok(text.includes('[文档](https://example.com/doc)'))
  assert.equal(restoreImagesAfterPolish(text, images), body)

  const plain = '没有任何图片的段落'
  const result = protectImagesForPolish(plain)
  assert.equal(result.text, plain)
  assert.deepEqual(result.images, [])
  assert.equal(restoreImagesAfterPolish(result.text, result.images), plain)
})

test('restoreImagesAfterPolish：模型重复引用占位符时也全部还原', () => {
  const body = '![图](https://example.com/a.png)'
  const { text, images } = protectImagesForPolish(body)
  const echoed = text + '\n\n' + text
  const restored = restoreImagesAfterPolish(echoed, images)
  assert.equal(restored, body + '\n\n' + body)
})

const longBody = [
  '# 标题',
  '',
  '第一段。'.repeat(30),
  '',
  '| 列一 | 列二 |',
  '| --- | --- |',
  '| a | b |',
  '',
  '```ts',
  'const a = 1',
  'const b = 2',
  '```',
  '',
  '结尾段落。'.repeat(15),
].join('\n')

test('splitBodyForPolish：分段后按空行拼回原文', () => {
  const chunks = splitBodyForPolish(longBody, 120)
  assert.ok(chunks.length > 1, '长文应被切成多段')
  assert.equal(chunks.join('\n\n'), longBody)
})

test('splitBodyForPolish：不会把表格切到两段', () => {
  const rows = Array.from({ length: 20 }, (_, i) => '| 行 ' + i + ' | 值 ' + i + ' |')
  const table = ['| 名称 | 值 |', '| --- | --- |', ...rows].join('\n')
  const body = ['# 表格', '', table, '', '收尾段落。'].join('\n')
  // 表格本身超过 maxChars，但没到“必须硬切”的阈值
  const maxChars = Math.floor(table.length * 0.75)

  const chunks = splitBodyForPolish(body, maxChars)
  assert.equal(chunks.join('\n\n'), body)

  const tableChunk = chunks.find((chunk) => chunk.includes('| 行 0 |'))
  assert.ok(tableChunk, '应有一段包含表格')
  assert.ok(tableChunk!.includes('| --- |'), '表格表头分隔行必须和内容在同一段')
  assert.ok(tableChunk!.includes('| 行 19 |'), '表格最后一行不能被切走')
  const tableRowCount = tableChunk!.split('\n').filter((line) => line.startsWith('| 行 ')).length
  assert.equal(tableRowCount, 20)
})

test('splitBodyForPolish：不会把列表切到两段', () => {
  const list = Array.from({ length: 30 }, (_, i) => '- 列表项 ' + i).join('\n')
  const body = ['# 列表', '', list, '', '收尾段落。'].join('\n')
  const maxChars = Math.floor(list.length * 0.75)

  const chunks = splitBodyForPolish(body, maxChars)
  assert.equal(chunks.join('\n\n'), body)

  const listChunk = chunks.find((chunk) => chunk.includes('- 列表项 0'))
  assert.ok(listChunk, '应有一段包含列表')
  assert.ok(listChunk!.includes('- 列表项 29'), '列表最后一项不能被切走')
  const items = listChunk!.split('\n').filter((line) => line.startsWith('- 列表项 ')).length
  assert.equal(items, 30)
})

test('splitBodyForPolish：不会把代码围栏切断', () => {
  const code = Array.from({ length: 60 }, (_, i) => 'const line' + i + ' = ' + i)
  const body = ['# 代码', '', '~~~ts', ...code, '~~~', '', '收尾段落。'].join('\n')

  const chunks = splitBodyForPolish(body, 120)
  assert.equal(chunks.join('\n\n'), body)

  const fenceChunk = chunks.find((chunk) => chunk.includes('const line0 '))
  assert.ok(fenceChunk, '应有一段包含代码块')
  assert.equal(fenceChunk!.split('~~~').length - 1, 2, '代码块的开闭围栏必须在同一段内')
  assert.ok(fenceChunk!.includes('const line59 '), '代码块最后一行不能被切走')
})

test('splitBodyForPolish：空正文与短正文的边界', () => {
  assert.deepEqual(splitBodyForPolish(''), [''])
  assert.deepEqual(splitBodyForPolish('# 标题\n\n段落'), ['# 标题\n\n段落'])
})

test('splitBodyForPolish：多段长正文按空行切分，内容不丢失', () => {
  const paragraphs = Array.from({ length: 12 }, (_, i) => '第 ' + i + ' 段。' + '正文内容。'.repeat(30))
  const body = paragraphs.join('\n\n')
  const chunks = splitBodyForPolish(body, 200)

  assert.ok(chunks.length > 1)
  assert.ok(chunks.every((chunk) => chunk.trim().length > 0))
  assert.equal(chunks.join('\n\n'), body)
})
