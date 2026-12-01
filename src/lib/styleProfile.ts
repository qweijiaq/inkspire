/**
 * 本地风格档案：只根据「你说的算」的记录学偏好，不上传任何内容。
 *
 * 记录的是候选版本的标签（更简洁 / 更口语 / 更书面）被采纳、被丢弃的次数。
 * 次数够多之后给模型一句偏好提示；不写进正文、不写进记忆列表，也不外传。
 */

export interface StyleCounts {
  accepted: Record<string, number>
  rejected: Record<string, number>
}

const STORAGE_KEY = 'inkspire:style-profile'
const MAX_COUNT = 999
/** 至少看过这么多次，才敢下结论 */
const MIN_SAMPLES = 3
/** 采纳率高于它算「喜欢」，低于它算「不喜欢」 */
const LIKE_RATE = 0.6
const DISLIKE_RATE = 0.3

const EMPTY: StyleCounts = { accepted: {}, rejected: {} }

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** 读档案；损坏或没有记录时给出空档案，绝不抛错 */
export function loadStyleProfile(): StyleCounts {
  const store = storage()
  if (!store) return { accepted: {}, rejected: {} }
  try {
    const raw = store.getItem(STORAGE_KEY)
    if (!raw) return { accepted: {}, rejected: {} }
    const parsed = JSON.parse(raw) as Partial<StyleCounts> | null
    const clean = (src: unknown): Record<string, number> => {
      const out: Record<string, number> = {}
      if (!src || typeof src !== 'object') return out
      for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) out[k] = Math.min(MAX_COUNT, Math.round(v))
      }
      return out
    }
    return { accepted: clean(parsed?.accepted), rejected: clean(parsed?.rejected) }
  } catch {
    return { accepted: {}, rejected: {} }
  }
}

function save(profile: StyleCounts) {
  const store = storage()
  if (!store) return
  try {
    store.setItem(STORAGE_KEY, JSON.stringify(profile))
  } catch {
    // 隐私模式或配额满了：记不住就不记，不影响写作
  }
}

/**
 * 记一次结果。label 为空（比如「初稿」没经过「换个说法」）时不计，
 * 因为初稿的偏好信息全在用户后来点了哪个候选上。
 */
export function recordStyleOutcome(label: string | undefined | null, accepted: boolean): StyleCounts {
  const profile = loadStyleProfile()
  const key = (label ?? '').trim()
  if (!key || key === '初稿') return profile
  const bucket = accepted ? profile.accepted : profile.rejected
  bucket[key] = Math.min(MAX_COUNT, (bucket[key] ?? 0) + 1)
  save(profile)
  return profile
}

/**
 * 把统计变成一句给模型看的偏好提示。样本不足时返回 undefined，
 * 让 prompt 保持干净——宁可不说，也不要凭两次点击就给人贴标签。
 */
export function styleHint(profile: StyleCounts): string | undefined {
  const labels = new Set([...Object.keys(profile.accepted), ...Object.keys(profile.rejected)])
  const liked: string[] = []
  const disliked: string[] = []
  for (const label of labels) {
    const yes = profile.accepted[label] ?? 0
    const no = profile.rejected[label] ?? 0
    const total = yes + no
    if (total < MIN_SAMPLES) continue
    const rate = yes / total
    if (rate >= LIKE_RATE) liked.push(label)
    else if (rate <= DISLIKE_RATE) disliked.push(label)
  }
  if (!liked.length && !disliked.length) return undefined
  const parts: string[] = []
  if (liked.length) parts.push(`作者更常采纳「${liked.join('」「')}」的版本`)
  if (disliked.length) parts.push(`更常丢弃「${disliked.join('」「')}」的版本`)
  return `${parts.join('，')}。写的时候往这个方向靠，但不要为了迎合而改变原意。`
}

/** 清空档案（设置页「忘掉我的偏好」用） */
export function clearStyleProfile() {
  const store = storage()
  if (!store) return
  try {
    store.removeItem(STORAGE_KEY)
  } catch {
    // 同上，清不掉也不影响使用
  }
}

/** 当前档案的一句话摘要，设置页展示用；没有记录时返回空串 */
export function describeStyleProfile(profile: StyleCounts): string {
  const labels = new Set([...Object.keys(profile.accepted), ...Object.keys(profile.rejected)])
  const rows = [...labels].map((label) => {
    const yes = profile.accepted[label] ?? 0
    const no = profile.rejected[label] ?? 0
    return `${label} 采纳 ${yes} / 丢弃 ${no}`
  })
  return rows.join('、')
}

export { EMPTY as EMPTY_STYLE_PROFILE }
