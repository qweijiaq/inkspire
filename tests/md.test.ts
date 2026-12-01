import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseFrontMatter,
  serializeFrontMatter,
  composeDocument,
  countWords,
  extractHeadings,
  extractWikiLinks,
  extractTags,
} from '../src/lib/md'

test('parseFrontMatter：空文件返回空 front matter 与空正文', () => {
  const { fm, body, fmRaw, bodyLineOffset } = parseFrontMatter('')
  assert.deepEqual(fm, { tags: [], aliases: [], extra: {} })
  assert.equal(body, '')
  assert.equal(fmRaw, '')
  assert.equal(bodyLineOffset, 0)
})

test('parseFrontMatter：没有 front matter 时原样返回正文', () => {
  const text = '# Hi\n\ntext'
  const { fm, body, fmRaw, bodyLineOffset } = parseFrontMatter(text)
  assert.deepEqual(fm.tags, [])
  assert.deepEqual(fm.aliases, [])
  assert.equal(body, text)
  assert.equal(fmRaw, '')
  assert.equal(bodyLineOffset, 0)
})

test('parseFrontMatter：解析字段、tags 与 extra，正文偏移正确', () => {
  const text = '---\ntitle: 我的笔记\ntags: [a, b]\nauthor: wei\ncustom: 1\n---\n\n# Hi\n\nbody'
  const { fm, body, fmRaw, bodyLineOffset } = parseFrontMatter(text)
  assert.equal(fm.title, '我的笔记')
  assert.deepEqual(fm.tags, ['a', 'b'])
  assert.equal(fm.author, 'wei')
  assert.equal(fm.extra.custom, 1)
  assert.equal(fmRaw, '---\ntitle: 我的笔记\ntags: [a, b]\nauthor: wei\ncustom: 1\n---')
  assert.equal(body.trimStart(), '# Hi\n\nbody')
  assert.equal(bodyLineOffset, 6)
  // 偏移用于把正文行号换算回整篇文档行号（0 基）
  assert.deepEqual(
    extractHeadings(text).map((h) => ({ level: h.level, text: h.text, line: h.line })),
    [{ level: 1, text: 'Hi', line: 7 }],
  )
})

test('parseFrontMatter：front matter 没有闭合时不解析，整体当正文', () => {
  const text = '---\ntitle: x\n'
  const { fm, body, fmRaw, bodyLineOffset } = parseFrontMatter(text)
  assert.equal(body, text)
  assert.equal(fmRaw, '')
  assert.equal(bodyLineOffset, 0)
  assert.equal(fm.title, undefined)
})

test('parseFrontMatter：只有 front matter 没有正文时 body 为空', () => {
  const { fm, body, fmRaw } = parseFrontMatter('---\ntitle: x\n---')
  assert.equal(fm.title, 'x')
  assert.equal(body, '')
  assert.equal(fmRaw, '---\ntitle: x\n---')
})

test('parseFrontMatter：块状列表与嵌套对象', () => {
  const text = '---\ntags:\n  - one\n  - two\nsource:\n  importer: obsidian\n---\nbody'
  const { fm, body } = parseFrontMatter(text)
  assert.deepEqual(fm.tags, ['one', 'two'])
  assert.equal((fm as any).source.importer, 'obsidian')
  assert.equal(body, 'body')
})

test('serializeFrontMatter / composeDocument：含冒号的值能安全往返', () => {
  const fm = { tags: ['x', 'y'], aliases: [], extra: {}, title: '带: 冒号' }
  const doc = composeDocument(fm, 'body')
  assert.ok(doc.startsWith('---\n'))
  assert.ok(doc.endsWith('---\nbody'))

  const parsed = parseFrontMatter(doc)
  assert.equal(parsed.fm.title, '带: 冒号')
  assert.deepEqual(parsed.fm.tags, ['x', 'y'])
  assert.equal(parsed.body, 'body')
  assert.ok(serializeFrontMatter(fm as any).includes('"带: 冒号"'), '含冒号的值需要加引号')
})

test('composeDocument：没有 front matter 字段时直接返回正文', () => {
  const empty = { tags: [], aliases: [], extra: {} }
  assert.equal(composeDocument(empty, 'body\n'), 'body\n')
  assert.equal(composeDocument(empty, '\n\nbody'), '\n\nbody')

  const doc = composeDocument({ tags: ['a'], aliases: [], extra: {} }, '\n\nbody')
  assert.equal(parseFrontMatter(doc).body, 'body')
})

test('countWords：中英文、标点、front matter、代码块的边界', () => {
  assert.equal(countWords(''), 0)
  assert.equal(countWords('hello world'), 2)
  assert.equal(countWords('你好世界'), 4)
  assert.equal(countWords('# 标题\n\nHello 世界, foo-bar!'), 7)
  assert.equal(countWords('before\n\n```ts\nconst a = 1\n```\n\nafter'), 2)
  assert.equal(countWords('---\ntitle: 标题\n---\n\n正文'), 2)
})

test('extractHeadings：代码围栏里的 # 不算标题', () => {
  const text = '# A\n\n```\n# not heading\n```\n\n## B ##\n'
  const headings = extractHeadings(text).map((h) => ({ level: h.level, text: h.text, line: h.line }))
  assert.deepEqual(headings, [
    { level: 1, text: 'A', line: 0 },
    { level: 2, text: 'B', line: 6 },
  ])
})

test('extractHeadings：front matter 之后的行号带偏移', () => {
  const text = '---\ntitle: x\n---\n\n# A\n\n### C\n'
  const headings = extractHeadings(text).map((h) => ({ level: h.level, text: h.text, line: h.line }))
  assert.deepEqual(headings, [
    { level: 1, text: 'A', line: 4 },
    { level: 3, text: 'C', line: 6 },
  ])
})

test('extractHeadings：7 个 # 与空的 # 不是标题，6 级标题有效', () => {
  const headings = extractHeadings('###\n####### deep\ntext # not\n###### six').map((h) => ({
    level: h.level,
    text: h.text,
    line: h.line,
  }))
  assert.deepEqual(headings, [{ level: 6, text: 'six', line: 3 }])
})

test('extractWikiLinks：目标 / 别名 / 小标题，且忽略行内代码与围栏里的语法', () => {
  const text =
    '[[目标]]\n[[目标二|别名]]\n[[目标三#小节]]\n[[ |空]]\n\n`[[行内代码]]`\n\n```\n[[围栏内]]\n```\n'
  const links = extractWikiLinks(text)
  assert.equal(links.length, 3)
  assert.equal(links[0].target, '目标')
  assert.equal(links[1].target, '目标二')
  assert.equal(links[1].alias, '别名')
  assert.equal(links[2].target, '目标三')
  assert.equal(links[2].heading, '小节')
  assert.ok(!links.some((link) => link.target === '行内代码'))
  assert.ok(!links.some((link) => link.target === '围栏内'))
})

test('extractTags：小写去重、支持嵌套标签、跳过纯数字与代码里的标签', () => {
  const text = '#tag #中文标签 #a/b #TAG #123 #123abc （#括号）\n\n```\n#nope\n```\n\n`#inline`\n'
  assert.deepEqual(extractTags(text), ['tag', '中文标签', 'a/b', '123abc', '括号'])
})
