import test from 'node:test'
import assert from 'node:assert/strict'
import {
  clearStyleProfile,
  describeStyleProfile,
  loadStyleProfile,
  recordStyleOutcome,
  styleHint,
} from '../src/lib/styleProfile'

/** 造一个最小 localStorage：Node 里默认没有，模块读不到时会自动降级，测试要显式装上 */
function installStorage() {
  const map = new Map<string, string>()
  const shim = {
    getItem: (k: string) => (map.has(k) ? (map.get(k) as string) : null),
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size
    },
  }
  Object.defineProperty(globalThis, 'localStorage', { value: shim, configurable: true })
  return map
}

test('初稿与空标签不计入档案', () => {
  installStorage()
  clearStyleProfile()
  recordStyleOutcome('初稿', true)
  recordStyleOutcome('', false)
  recordStyleOutcome(undefined, true)
  const p = loadStyleProfile()
  assert.deepEqual(p.accepted, {})
  assert.deepEqual(p.rejected, {})
})

test('采纳与丢弃会累计，并写进 localStorage', () => {
  installStorage()
  clearStyleProfile()
  recordStyleOutcome('更口语', true)
  recordStyleOutcome('更口语', true)
  recordStyleOutcome('更书面', false)
  const p = loadStyleProfile()
  assert.equal(p.accepted['更口语'], 2)
  assert.equal(p.rejected['更书面'], 1)
})

test('样本不足时不给偏好提示', () => {
  installStorage()
  clearStyleProfile()
  recordStyleOutcome('更简洁', true)
  recordStyleOutcome('更书面', false)
  assert.equal(styleHint(loadStyleProfile()), undefined)
})

test('样本够多时给出喜欢和不喜欢的倾向', () => {
  installStorage()
  clearStyleProfile()
  for (let i = 0; i < 3; i++) recordStyleOutcome('更口语', true)
  for (let i = 0; i < 3; i++) recordStyleOutcome('更书面', false)
  const hint = styleHint(loadStyleProfile())
  assert.ok(hint)
  assert.match(hint as string, /更常采纳「更口语」的版本/)
  assert.match(hint as string, /更常丢弃「更书面」的版本/)
})

test('采纳率居中时既不夸也不贬', () => {
  installStorage()
  clearStyleProfile()
  recordStyleOutcome('更简洁', true)
  recordStyleOutcome('更简洁', false)
  recordStyleOutcome('更简洁', true)
  recordStyleOutcome('更简洁', false)
  assert.equal(styleHint(loadStyleProfile()), undefined)
})

test('损坏的存档不会抛错，按空档案处理', () => {
  const map = installStorage()
  map.set('inkspire:style-profile', '{ 这不是 JSON')
  const p = loadStyleProfile()
  assert.deepEqual(p, { accepted: {}, rejected: {} })
})

test('清空档案后读到空值', () => {
  installStorage()
  recordStyleOutcome('更口语', true)
  clearStyleProfile()
  assert.deepEqual(loadStyleProfile(), { accepted: {}, rejected: {} })
})

test('摘要列出每个标签的采纳/丢弃次数', () => {
  installStorage()
  clearStyleProfile()
  recordStyleOutcome('更口语', true)
  recordStyleOutcome('更书面', false)
  const text = describeStyleProfile(loadStyleProfile())
  assert.match(text, /更口语 采纳 1 \/ 丢弃 0/)
  assert.match(text, /更书面 采纳 0 \/ 丢弃 1/)
})
