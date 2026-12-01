import test from 'node:test'
import assert from 'node:assert/strict'
import { figureNeedsRetry, repairFillerLabels, validateFigure, withFigureRetry, type FigureAttempt, type FigureSpec } from '../src/lib/figures'

const flow = (labels: string[]): FigureSpec => ({
  kind: 'flow',
  title: '列表结构',
  nodes: labels.map((label, i) => ({ id: `n${i}`, label })),
})

test('空壳节点：开始/项目1 占多数时判为硬错误', () => {
  const issues = validateFigure(flow(['开始', '项目1', '项目2', '结束']), '')
  const hit = issues.find((i) => i.code === 'FILLER_LABELS')
  assert.ok(hit, '应报 FILLER_LABELS')
  assert.equal(hit!.level, 'error', '空壳应是硬错误，挡住插入')
})

test('用原文说法画的图不报空壳', () => {
  const issues = validateFigure(flow(['收集素材', '整理大纲', '写初稿']), '收集素材\n整理大纲\n写初稿')
  assert.ok(!issues.some((i) => i.code === 'FILLER_LABELS'))
})

test('figureNeedsRetry：硬错误与原文不沾边都要重来', () => {
  assert.equal(figureNeedsRetry([{ level: 'error', code: 'X', message: 'x' }]), true)
  assert.equal(figureNeedsRetry([{ level: 'warn', code: 'SOURCE_LOW_MATCH', message: 'x' }]), true)
  assert.equal(figureNeedsRetry([{ level: 'warn', code: 'FEW_NODES', message: 'x' }]), false)
})

test('repairFillerLabels：空壳换成原文短句，不编造', () => {
  const spec = flow(['开始', '项目1', '结束'])
  const source = '# 列表\n\n- 第一点：续写\n- 第二点：润色\n\n表格还没做'
  const fixed = repairFillerLabels(spec, source)
  const labels = fixed.nodes!.map((n) => n.label)
  assert.ok(labels.every((l) => source.includes(l)), `节点应来自原文，实际 ${labels.join('/')}`)
  assert.ok(!labels.includes('开始') && !labels.includes('结束'))
  assert.ok(fixed.annotations?.includes('节点文字取自原文短句'))
})

test('repairFillerLabels：没有空壳时原样返回', () => {
  const spec = flow(['收集素材', '整理大纲'])
  const fixed = repairFillerLabels(spec, '收集素材\n整理大纲')
  assert.deepEqual(fixed, spec)
})

test('repairFillerLabels：原文没有可用短句时原样返回，不乱写', () => {
  const spec = flow(['开始', '结束'])
  const fixed = repairFillerLabels(spec, '。')
  assert.deepEqual(fixed.nodes!.map((n) => n.label), ['开始', '结束'])
})
test('提示词泄漏：图里混进「请重做」这类说明时判错，并会被替换成原文短句', () => {
  const spec = flow(['上一次的结果不合格', '请重做', '节点必须用原文里的具体说法'])
  const issues = validateFigure(spec, '收集素材\n整理大纲')
  assert.ok(issues.some((i) => i.code === 'META_LEAK'), '应报 META_LEAK')
  assert.equal(figureNeedsRetry(issues), true)
  const fixed = repairFillerLabels(spec, '收集素材\n整理大纲')
  assert.ok(fixed.nodes!.every((n) => !/不合格|请重做|原文里的/.test(n.label)))
})
test('withFigureRetry：首轮合格就只问一次', async () => {
  const notes: (string | undefined)[] = []
  const out = await withFigureRetry(async (note) => {
    notes.push(note)
    return { spec: flow(['收集素材', '整理大纲']), issues: validateFigure(flow(['收集素材', '整理大纲']), '收集素材\n整理大纲') }
  }, '收集素材\n整理大纲')
  assert.equal(notes.length, 1)
  assert.equal(out.retried, false)
  assert.equal(out.repaired, false)
})

test('withFigureRetry：空壳会带着问题再要一次，第二次合格就用第二次的', async () => {
  const notes: (string | undefined)[] = []
  const source = '收集素材\n整理大纲'
  const out = await withFigureRetry(async (note) => {
    notes.push(note)
    const spec = note ? flow(['收集素材', '整理大纲']) : flow(['开始', '项目1', '结束'])
    return { spec, issues: validateFigure(spec, source) }
  }, source)
  assert.equal(notes.length, 2)
  assert.match(String(notes[1]), /占位词|不合格|问题/)
  assert.equal(out.retried, true)
  assert.equal(out.repaired, false)
  assert.deepEqual(out.spec.nodes!.map((n) => n.label), ['收集素材', '整理大纲'])
})

test('withFigureRetry：两次都空壳时用原文短句兜底，并把错误清掉', async () => {
  const source = '# 列表\n\n- 第一点：续写\n- 第二点：润色'
  const out = await withFigureRetry(async () => {
    const spec = flow(['开始', '项目1', '结束'])
    return { spec, issues: validateFigure(spec, source) }
  }, source)
  assert.equal(out.repaired, true)
  assert.ok(out.spec.nodes!.every((n) => source.includes(n.label)), out.spec.nodes!.map((n) => n.label).join('/'))
  assert.ok(!out.issues.some((i) => i.code === 'FILLER_LABELS'), '兜底后不应再报空壳')
})
