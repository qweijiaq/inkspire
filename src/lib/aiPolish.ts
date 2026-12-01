/** 纯函数工具：AI 改写往返（图片占位、分段）与采纳建议时的区间重定位。
 *  抽出来是为了能脱离 CodeMirror / React 做单元测试，EditorPane 直接复用。 */

export interface TextRange {
  from: number
  to: number
}

export interface ProtectedImage {
  token: string
  markdown: string
}

export function clampPos(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}

/**
 * 块编辑器写回 / AI 建议采纳前重新定位：from/to 是发起时的快照，文档改过就不能直接拿来写。
 * 原位文本仍然一致就用原位；否则按原文在文档里重新查找（多处时取离原位最近的）。
 * 返回 to > from 的区间才能用于「替换」；返回 null 表示原文已经不在文档里。
 */
export function locateBlockRange(full: string, from: number, to: number, original: string): TextRange | null {
  const start = clampPos(from, 0, full.length)
  const end = clampPos(to, start, full.length)
  if (!original) return { from: start, to: end }
  if (full.slice(start, end) === original) return { from: start, to: end }
  let best = -1
  let at = full.indexOf(original)
  while (at >= 0) {
    if (best < 0 || Math.abs(at - start) < Math.abs(best - start)) best = at
    at = full.indexOf(original, at + original.length)
  }
  if (best < 0) return null
  return { from: best, to: best + original.length }
}

/** 在指定位置插入整段文字：按上文补齐空行，避免和上一行粘成一段 */
export function blockInsert(full: string, at: number, text: string, trailing: boolean): string {
  const before = full.slice(Math.max(0, at - 2), at)
  const prefix = at === 0 || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n'
  return prefix + text + (trailing ? '\n\n' : '')
}

/** 润色时把图片换成短占位符，避免 base64/data URI 被模型截断或改写。 */
export function protectImagesForPolish(body: string): { text: string; images: ProtectedImage[] } {
  const images: ProtectedImage[] = []
  const text = body.replace(/!\[[^\]]*\]\([^)\n]+\)/g, (markdown) => {
    const token = `[[INKSPIRE_IMAGE_${images.length + 1}]]`
    images.push({ token, markdown })
    return token
  })
  return { text, images }
}

export function restoreImagesAfterPolish(text: string, images: ProtectedImage[]): string {
  let out = text
  for (const image of images) out = out.split(image.token).join(image.markdown)
  return out
}

/** 长文在内部按段落切片润色；不限制用户输入，也不要求用户手动分章 */
export function splitBodyForPolish(body: string, maxChars = 6000): string[] {
  const lines = body.split('\n')
  const chunks: string[] = []
  let buf: string[] = []
  let len = 0
  let inFence = false
  const flush = () => {
    const text = buf.join('\n').trim()
    if (text) chunks.push(text)
    buf = []
    len = 0
  }
  for (const line of lines) {
    const isFence = /^\s*(```|~~~)/.test(line)
    if (isFence) inFence = !inFence
    buf.push(line)
    len += line.length + 1
    if (len >= maxChars && !inFence && (!line.trim() || len >= maxChars * 1.5)) flush()
  }
  flush()
  return chunks.length ? chunks : [body]
}
