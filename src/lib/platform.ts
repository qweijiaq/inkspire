/** 运行环境适配层：Tauri 桌面端走 Rust 命令，浏览器预览走 IndexedDB 回退 */

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

async function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke: call } = await import('@tauri-apps/api/core')
  return call<T>(cmd, args)
}

export interface VaultSignature {
  files: number
  modified: number
  bytes: number
  hash: string
}

export interface VaultFile {
  path: string
  content: string
  modified: number
  size: number
}

/** 一次扫描的结果：没能读入的文件单独列出，前端据此提示而不是当成"已删除" */
export interface VaultListResult {
  files: VaultFile[]
  skipped: { path: string; reason: string }[]
}

export interface VaultInfo {
  root: string
  files: number
}

/** 回收站条目：桌面端来自 vault/.trash，浏览器端来自 IndexedDB 的 trash 表 */
export interface TrashEntry {
  /** 恢复/删除时用的键：桌面端是 .trash 内的相对路径，浏览器端是记录 id */
  key: string
  /** 原文件在 vault 内的相对路径（浏览器端为文档 path） */
  original: string
  /** 展示名（文件名，含扩展名） */
  name: string
  /** 删除时间（毫秒时间戳） */
  deletedAt: number
  /** 字节数，未知为 0 */
  size: number
}

export interface RustBlock {
  kind: string
  level: number
  line: number
  start: number
  end: number
  text: string
}

export interface DocSnapshot {
  text: string
  revision: number
  blocks: RustBlock[]
}

export interface DocPatch {
  revision: number
  blocks: RustBlock[]
}

export interface RemoteSearchHit {
  path: string
  title: string
  line: number
  snippet: string
  score: number
}

export interface AiStreamRequest {
  id: string
  provider: string
  baseUrl: string
  apiKey: string
  model: string
  temperature: number
  maxTokens: number
  messages: { role: string; content: string }[]
}

export interface AiTestRequest {
  provider: string
  baseUrl: string
  apiKey: string
  model: string
  temperature: number
  maxTokens: number
}

export interface EmbeddingsRequest {
  provider: string
  baseUrl: string
  apiKey: string
  model: string
  input: string[]
}

export interface ImageRequest {
  provider: string
  baseUrl: string
  apiKey: string
  model: string
  prompt: string
  size: string
  /** 参考图 data URL；传了就按图编辑 */
  image?: string
}

export const platform = {
  isTauri,

  async vaultInfo(): Promise<VaultInfo | null> {
    if (!isTauri) return null
    return invoke<VaultInfo>('vault_root_info')
  },

  async vaultList(): Promise<VaultListResult> {
    if (!isTauri) return { files: [], skipped: [] }
    // 旧后端直接返回数组，新后端返回 { files, skipped }，两种都兼容
    const res = await invoke<VaultFile[] | VaultListResult>('vault_list')
    if (Array.isArray(res)) return { files: res, skipped: [] }
    return { files: res?.files ?? [], skipped: res?.skipped ?? [] }
  },

  async vaultSignature(): Promise<VaultSignature> {
    if (!isTauri) return { files: 0, modified: 0, bytes: 0, hash: '' }
    return invoke<VaultSignature>('vault_signature')
  },

  async vaultRead(path: string): Promise<string> {
    if (!isTauri) return ''
    return invoke<string>('vault_read', { path })
  },

  async vaultWrite(path: string, content: string): Promise<{ modified: number; size: number }> {
    if (!isTauri) return { modified: Date.now(), size: content.length }
    return invoke('vault_write', { path, content })
  },

  async vaultDirs(): Promise<string[]> {
    return invoke<string[]>('vault_dirs')
  },

  async vaultMkdir(path: string): Promise<string> {
    return invoke<string>('vault_mkdir', { path })
  },

  async vaultDelete(path: string): Promise<void> {
    if (!isTauri) return
    await invoke('vault_delete', { path })
  },

  async vaultRename(from: string, to: string): Promise<void> {
    if (!isTauri) return
    await invoke('vault_rename', { from, to })
  },

  async vaultRenameDir(from: string, to: string): Promise<void> {
    if (!isTauri) return
    await invoke('vault_rename_dir', { from, to })
  },

  async vaultDeleteDir(path: string): Promise<void> {
    if (!isTauri) return
    await invoke('vault_delete_dir', { path })
  },

  /** 列出回收站（桌面端读 vault/.trash/docs 与 vault/.trash/folders） */
  async vaultTrashList(): Promise<TrashEntry[]> {
    if (!isTauri) return []
    return invoke<TrashEntry[]>('vault_trash_list')
  },

  /** 从回收站恢复到原相对路径；返回最终落盘路径（重名会自动加后缀） */
  async vaultTrashRestore(key: string): Promise<string> {
    if (!isTauri) return key
    return invoke<string>('vault_trash_restore', { key })
  },

  /** 永久删除回收站里的一条 */
  async vaultTrashPurge(key: string): Promise<void> {
    if (!isTauri) return
    await invoke('vault_trash_purge', { key })
  },

  /** 清空回收站 */
  async vaultTrashEmpty(): Promise<number> {
    if (!isTauri) return 0
    return invoke<number>('vault_trash_empty')
  },

  async revealVault(): Promise<void> {
    if (!isTauri) return
    await invoke('vault_reveal')
  },

  async loadSettings(): Promise<Record<string, unknown> | null> {
    if (!isTauri) return null
    const raw = await invoke<string | null>('settings_load')
    if (!raw) return null
    try {
      return JSON.parse(raw)
    } catch {
      return null
    }
  },

  async saveSettings(settings: unknown): Promise<void> {
    if (!isTauri) return
    await invoke('settings_save', { json: JSON.stringify(settings) })
  },

  async saveExport(name: string, blob: Blob): Promise<string> {
    if (!isTauri) return ''
    const buf = new Uint8Array(await blob.arrayBuffer())
    return invoke<string>('save_export', { name, data: Array.from(buf) })
  },

  async openPath(path: string): Promise<void> {
    if (!isTauri || !path) return
    await invoke('open_path', { path })
  },

  async openExternal(url: string): Promise<void> {
    if (!url) return
    if (isTauri) {
      await invoke('open_external', { url })
      return
    }
    window.open(url, '_blank', 'noopener')
  },

  async petOpen(): Promise<void> {
    if (!isTauri) return
    await invoke('pet_open')
  },

  async petClose(): Promise<void> {
    if (!isTauri) return
    await invoke('pet_close')
  },

  async petMood(mood: string, line?: string | null): Promise<void> {
    if (!isTauri) return
    await invoke('pet_mood', { mood, line: line ?? null })
  },

  async petActivate(): Promise<void> {
    if (!isTauri) return
    await invoke('pet_activate')
  },

  /** 记住桌宠被拖到哪里，下次打开按这个位置出现；失败不打扰用户 */
  async petSavePos(x: number, y: number): Promise<void> {
    if (!isTauri) return
    await invoke('pet_save_pos', { x, y })
  },

  async startWindowDrag(): Promise<void> {
    if (!isTauri) return
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    await getCurrentWindow().startDragging()
  },

  async listen<T>(event: string, cb: (payload: T) => void): Promise<() => void> {
    if (!isTauri) return () => {}
    const { listen } = await import('@tauri-apps/api/event')
    return listen<T>(event, (e) => cb(e.payload))
  },

  async emit(event: string, payload?: unknown): Promise<void> {
    if (!isTauri) return
    const { emit } = await import('@tauri-apps/api/event')
    await emit(event, payload)
  },

  async docOpen(path: string): Promise<DocSnapshot> {
    return invoke<DocSnapshot>('doc_open', { path })
  },

  async docApply(path: string, baseRevision: number, changes: { from: number; to: number; insert: string }[]): Promise<DocPatch> {
    return invoke<DocPatch>('doc_apply', { path, baseRevision, changes })
  },

  async docReset(path: string, text: string): Promise<DocPatch> {
    return invoke<DocPatch>('doc_reset', { path, text })
  },

  async indexRebuild(): Promise<number> {
    if (!isTauri) return 0
    return invoke<number>('index_rebuild')
  },

  async searchDocs(query: string, limit = 50): Promise<RemoteSearchHit[]> {
    if (!isTauri) return []
    return invoke<RemoteSearchHit[]>('search_docs', { query, limit })
  },

  async secretSet(provider: string, value: string): Promise<void> {
    if (!isTauri) return
    await invoke('secret_set', { provider, value })
  },

  async secretGet(provider: string): Promise<string> {
    if (!isTauri) return ''
    return (await invoke<string | null>('secret_get', { provider })) ?? ''
  },

  async secretDelete(provider: string): Promise<void> {
    if (!isTauri) return
    await invoke('secret_delete', { provider })
  },

  async aiModels(req: { provider: string; baseUrl: string; apiKey: string }): Promise<string[]> {
    if (!isTauri) return []
    return invoke<string[]>('ai_models', { req })
  },

  /** 桌面端：连接测试同样走 Rust，避免 CORS 误报 */
  async aiTest(req: AiTestRequest): Promise<string> {
    if (!isTauri) throw new Error('not in tauri')
    return invoke<string>('ai_test', { req })
  },

  /** 桌面端：embedding 同样走 Rust，避免 webview CORS */
  async aiEmbeddings(req: EmbeddingsRequest): Promise<number[][]> {
    if (!isTauri) throw new Error('not in tauri')
    return invoke<number[][]>('ai_embeddings', { req })
  },

  async aiImage(req: ImageRequest): Promise<{ b64?: string; url?: string }> {
    if (!isTauri) throw new Error('not in tauri')
    return invoke<{ b64?: string; url?: string }>('ai_image', { req })
  },

  async vaultAssetWrite(path: string, data: Uint8Array): Promise<string> {
    if (!isTauri) return path
    return invoke<string>('vault_asset_write', { path, data: Array.from(data) })
  },

  async vaultAssetRead(path: string): Promise<Uint8Array> {
    if (!isTauri) return new Uint8Array()
    const rows = await invoke<number[]>('vault_asset_read', { path })
    return new Uint8Array(rows)
  },

  /** 桌面端：AI 流式请求走 Rust（避免 webview CORS 限制） */
  async aiStream(req: AiStreamRequest, onDelta: (text: string) => void, signal?: AbortSignal): Promise<string> {
    if (!isTauri) throw new Error('not in tauri')
    const offs: (() => void)[] = []
    let full = ''
    let settled = false
    let resolveDone: () => void = () => {}
    let rejectDone: (e: Error) => void = () => {}
    const done = new Promise<void>((resolve, reject) => {
      resolveDone = () => {
        if (!settled) {
          settled = true
          resolve()
        }
      }
      rejectDone = (e) => {
        if (!settled) {
          settled = true
          reject(e)
        }
      }
    })

    offs.push(
      await this.listen<{ id: string; delta: string }>('inkspire:ai:delta', (p) => {
        if (p.id !== req.id) return
        full += p.delta
        onDelta(p.delta)
      }),
    )
    offs.push(await this.listen<{ id: string }>('inkspire:ai:done', (p) => p.id === req.id && resolveDone()))
    offs.push(
      await this.listen<{ id: string; message: string }>('inkspire:ai:error', (p) => {
        if (p.id === req.id) rejectDone(new Error(p.message))
      }),
    )
    const onAbort = () => resolveDone()
    signal?.addEventListener('abort', onAbort)

    try {
      await invoke('ai_stream', { req })
      await done
    } finally {
      offs.splice(0).forEach((f) => f())
      signal?.removeEventListener('abort', onAbort)
    }
    return full
  }
}
