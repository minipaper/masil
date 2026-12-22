import { VISIT_SCAN_FRESH_DAYS, VISIT_SCAN_MAX_AGE_DAYS, VISIT_SCAN_MID_INTERVAL_MS } from './policy'

const DAY_MS = 24 * 60 * 60 * 1000

export interface ScanPost {
  logNo: string
  /** ISO 시각 */
  publishedAt: string
}

export interface PickPostsOptions {
  /** 내 RSS에서 볼 최신 글 수 */
  replyCheckPosts: number
  /** RSS 확인 주기(분). 새 글은 이 주기마다 다시 본다 */
  checkIntervalMinutes: number
  /** 수동 확인: 나이와 지난 확인 시각을 무시하고 최신 N편을 모두 본다 */
  manual?: boolean
}

/**
 * 답방 확인에서 열 내 글을 고른다.
 * - 후보는 언제나 내 RSS의 최신 replyCheckPosts편까지다.
 * - 3일 미만: 확인 주기가 지났으면 다시 본다 (자동 확인은 매 확인 주기마다).
 * - 3~14일: 6시간이 지났으면 다시 본다.
 * - 14일 초과: 자동으로 열지 않는다. 수동 확인은 그대로 모두 연다.
 */
export function pickPostsToScan<T extends ScanPost>(
  myPosts: readonly T[],
  lastScannedByLogNo: Readonly<Record<string, string>>,
  now: Date,
  opts: PickPostsOptions
): T[] {
  const newest = [...myPosts]
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, Math.max(0, Math.floor(opts.replyCheckPosts)))
  if (opts.manual) return newest

  const nowMs = now.getTime()
  const freshMs = VISIT_SCAN_FRESH_DAYS * DAY_MS
  const maxAgeMs = VISIT_SCAN_MAX_AGE_DAYS * DAY_MS
  const intervalMs = opts.checkIntervalMinutes * 60_000
  return newest.filter((p) => {
    const published = new Date(p.publishedAt).getTime()
    if (Number.isNaN(published)) return false
    const age = nowMs - published
    if (age > maxAgeMs) return false
    const last = lastScannedByLogNo[p.logNo]
    const lastMs = last ? new Date(last).getTime() : Number.NaN
    const elapsed = Number.isNaN(lastMs) ? Number.POSITIVE_INFINITY : nowMs - lastMs
    return age < freshMs ? elapsed >= intervalMs : elapsed >= VISIT_SCAN_MID_INTERVAL_MS
  })
}

/**
 * 자동 확인 뒤 새로 답방할 집이 된 사람.
 * 확인 전에는 답방할 집이 아니었고, 지금도 답방을 마치지 않은 블로그 ID만 고른다.
 */
export function pickNewPendingVisits<T extends { blogId: string; visitedAt: string | null }>(
  beforePendingBlogIds: readonly string[],
  after: readonly T[]
): T[] {
  const before = new Set(beforePendingBlogIds)
  const seen = new Set<string>()
  const out: T[] = []
  for (const v of after) {
    if (v.visitedAt !== null || before.has(v.blogId) || seen.has(v.blogId)) continue
    seen.add(v.blogId)
    out.push(v)
  }
  return out
}