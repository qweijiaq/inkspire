/**
 * 磁盘同步的判定逻辑：refreshFromDisk 该不该把磁盘内容收进内存，
 * 以及写盘前该不该认为「别人改过」。抽成纯函数是为了能单测 ——
 * 之前这里漏过一次性 bug：内存留着旧版本却把 lastDisk 记成新内容，
 * 下一次自动保存就以为没人动过，把外部改动静默覆盖了。
 */

export type DiskMergeAction =
  /** 内存与磁盘一致，什么都不用做 */
  | 'keep-equal'
  /** 磁盘上被改过，收下这一版 */
  | 'adopt'
  /** 磁盘上有更新，但这份文档正等用户决定，先保留内存版本 */
  | 'keep-awaiting-choice'
  /** 上次保存失败，内存版本还没落盘，先保留内存版本 */
  | 'keep-save-error'
  /** 正在写盘，中途读到的磁盘内容不可信，先保留内存版本 */
  | 'keep-saving'
  /** 内存里还没有这篇，作为新文档收进来 */
  | 'adopt-new'

export interface DiskMergeInput {
  hasMemory: boolean
  sameContent: boolean
  /** 这篇正等用户决定「留谁的」 */
  awaitingChoice: boolean
  hasSaveError: boolean
  saving: boolean
}

export function decideDiskMerge(input: DiskMergeInput): DiskMergeAction {
  if (input.sameContent) return 'keep-equal'
  if (!input.hasMemory) return 'adopt-new'
  if (input.awaitingChoice) return 'keep-awaiting-choice'
  if (input.hasSaveError) return 'keep-save-error'
  if (input.saving) return 'keep-saving'
  return 'adopt'
}

/** 这一次的磁盘内容是不是真的进了内存 —— 只有进了内存才能记成「磁盘上现在就是它」 */
export function adoptsDiskContent(action: DiskMergeAction): boolean {
  return action === 'adopt' || action === 'adopt-new' || action === 'keep-equal'
}

/** 内存里这份文档是不是还停在旧版本（不能再拿磁盘上的新内容当基准） */
export function keepsMemoryVersion(action: DiskMergeAction): boolean {
  return action === 'keep-awaiting-choice' || action === 'keep-save-error' || action === 'keep-saving'
}

/**
 * 写盘前比对：lastDisk 是我们相信磁盘上现在是什么；onDisk 是刚读到的。
 * 两者不同、并且要写的也不是磁盘那一版，说明别处改过 —— 停下来问用户。
 */
export function diskDiverged(expected: string | undefined, onDisk: string | null, content: string): boolean {
  if (expected === undefined || onDisk === null) return false
  const norm = (s: string) => s.replace(/\r\n/g, '\n')
  const theirs = norm(onDisk)
  return theirs !== norm(expected) && theirs !== norm(content)
}
