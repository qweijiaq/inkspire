import type katex from 'katex'

/**
 * KaTeX 只在文档真的出现公式时才需要，所以单独懒加载，避免把 240KB 的引擎压进首屏。
 *
 * 行内公式是同步 widget，不能改成 async 渲染，因此这里用「预加载 + 缓存 + 就绪回调」：
 * - renderKatexHtml 在模块未就绪时返回 null 并触发加载；
 * - 调用方先显示公式源码占位，再用 whenKatexReady 在自己的节点上重绘。
 * 模块只加载一次，之后 renderKatexHtml 始终同步返回。
 */
type Katex = typeof katex

let katexModule: Katex | null = null
let loading: Promise<Katex> | null = null
const readyCallbacks = new Set<(mod: Katex) => void>()

export function loadKatex(): Promise<Katex> {
  if (katexModule) return Promise.resolve(katexModule)
  if (!loading) {
    loading = import('katex')
      .then((mod) => {
        const resolved = (((mod as { default?: Katex }).default ?? mod) as Katex)
        katexModule = resolved
        const pending = Array.from(readyCallbacks)
        readyCallbacks.clear()
        pending.forEach((cb) => {
          try {
            cb(resolved)
          } catch {
            /* 单个公式重绘失败不影响其它公式 */
          }
        })
        return resolved
      })
      .catch((error) => {
        // 加载失败时允许下次公式出现时重试，而不是永久卡在失败状态
        loading = null
        throw error
      })
  }
  return loading
}

/** 注册「KaTeX 就绪」回调，返回取消函数；模块已就绪时同步触发。 */
export function whenKatexReady(cb: (mod: Katex) => void): () => void {
  if (katexModule) {
    cb(katexModule)
    return () => {}
  }
  readyCallbacks.add(cb)
  void loadKatex().catch(() => {
    readyCallbacks.delete(cb)
  })
  return () => {
    readyCallbacks.delete(cb)
  }
}

/** 同步渲染公式；模块尚未就绪时触发加载并返回 null。 */
export function renderKatexHtml(expr: string, displayMode: boolean): string | null {
  if (!katexModule) {
    void loadKatex().catch(() => {})
    return null
  }
  return katexModule.renderToString(expr, displayMode ? { displayMode: true, throwOnError: false, output: 'html' } : { displayMode: false, throwOnError: false })
}
