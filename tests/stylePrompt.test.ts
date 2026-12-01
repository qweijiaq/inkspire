import test from 'node:test'
import assert from 'node:assert/strict'
import { buildMessages } from '../src/lib/ai'

const ctx = {
  title: '测试文档',
  headings: ['背景'],
  selection: '这段话说得有点绕。',
  before: '前面一段。',
  after: '后面一段。',
}

test('没有偏好时不往 prompt 里塞空话', () => {
  const msgs = buildMessages('rewrite-human', ctx)
  const text = msgs.map((m) => m.content).join('\n')
  assert.ok(!text.includes('写作偏好'))
})

test('有偏好时提示词带上这句话', () => {
  const msgs = buildMessages('rewrite-human', { ...ctx, styleHint: '作者更常采纳「更口语」的版本。' })
  const text = msgs.map((m) => m.content).join('\n')
  assert.match(text, /写作偏好/)
  assert.match(text, /更常采纳「更口语」/)
})

test('整篇重写同样带偏好', () => {
  const msgs = buildMessages('rewrite-human-doc', { ...ctx, styleHint: '作者更常丢弃「更书面」的版本。' })
  const text = msgs.map((m) => m.content).join('\n')
  assert.match(text, /更常丢弃「更书面」/)
})
