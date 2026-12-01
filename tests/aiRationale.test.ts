import test from 'node:test'
import assert from 'node:assert/strict'
import { splitRationale, stripRationale } from '../src/lib/ai'

test('splitRationale：摘掉末行理由，正文其余不动', () => {
  const raw = '改好的段落一\n\n改好的段落二\n\n改动理由：把三个长句拆短，删掉「此外」'
  const out = splitRationale(raw)
  assert.equal(out.text, '改好的段落一\n\n改好的段落二')
  assert.equal(out.reason, '把三个长句拆短，删掉「此外」')
})

test('splitRationale：理由行被 > 或 ** 包住也能认', () => {
  assert.equal(splitRationale('正文\n> 改动理由：更口语').reason, '更口语')
  assert.equal(splitRationale('正文\n**改动理由**：更书面').reason, '更书面')
})

test('splitRationale：正文中间提到「改动理由」不会被误切', () => {
  const raw = '改动理由：这个词在本文里有专门含义\n后面还有正文'
  const out = splitRationale(raw)
  assert.equal(out.reason, undefined)
  assert.equal(out.text, raw)
})

test('splitRationale：末尾有多余空行时先跳过再匹配', () => {
  const out = splitRationale('正文\n\n改动理由：缩短\n\n')
  assert.equal(out.text, '正文')
  assert.equal(out.reason, '缩短')
})

test('stripRationale：多段输出里的每一条理由都摘掉，只留最后一条', () => {
  const raw = '第一段\n改动理由：第一段的理由\n\n第二段\n改动理由：第二段的理由'
  const out = stripRationale(raw)
  assert.equal(out.text, '第一段\n\n第二段')
  assert.equal(out.reason, '第二段的理由')
})

test('stripRationale：没有理由行时原样返回（只去尾部空白）', () => {
  const out = stripRationale('一段正文\n\n')
  assert.equal(out.text, '一段正文')
  assert.equal(out.reason, undefined)
})
