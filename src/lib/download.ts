/**
 * 浏览器里的「存成文件」。
 *
 * 单独放一个文件，是为了让编辑器这类首屏模块只依赖这 8 行，
 * 不用把 markdown-it / docx / epub 这些只在导出时才用得到的库拖进主包。
 */
export function downloadBlob(blob: Blob, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 4000)
}
