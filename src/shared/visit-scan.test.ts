import { describe, expect, it } from 'vitest'
import { pickNewPendingVisits, pickPostsToScan } from './visit-scan'

const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const NOW = new Date('2026-12-22T12:00:00.000Z')
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString()
const post = (logNo: string, publishedAt: string): { logNo: string; publishedAt: string } => ({ logNo, publishedAt })

describe('pickPostsToScan', () => {
  const opts = { replyCheckPosts: 3, checkIntervalMinutes: 30 }

  it('내 최신 N편만 후보로 삼는다', () => {
    const posts = [1, 2, 3, 4, 5].map((i) => post(String(i), ago(i * DAY)))
    const picked = pickPostsToScan(posts, {}, NOW, opts)
    expect(picked.map((p) => p.logNo)).toEqual(['1', '2', '3'])
  })

  it('3일 미만은 확인 주기가 지났을 때만 다시 본다', () => {
    const posts = [post('a', ago(2 * DAY))]
    expect(pickPostsToScan(posts, {}, NOW, opts)).toHaveLength(1)
    expect(pickPostsToScan(posts, { a: ago(29 * MIN) }, NOW, opts)).toHaveLength(0)
    expect(pickPostsToScan(posts, { a: ago(30 * MIN) }, NOW, opts)).toHaveLength(1)
  })

  it('정확히 3일이면 6시간 기준을 쓴다', () => {
    const posts = [post('a', ago(3 * DAY))]
    expect(pickPostsToScan(posts, { a: ago(6 * HOUR - 1) }, NOW, opts)).toHaveLength(0)
    expect(pickPostsToScan(posts, { a: ago(6 * HOUR) }, NOW, opts)).toHaveLength(1)
  })

  it('3~14일은 6시간이 지났을 때만 다시 본다', () => {
    const posts = [post('a', ago(10 * DAY))]
    expect(pickPostsToScan(posts, { a: ago(5 * HOUR) }, NOW, opts)).toHaveLength(0)
    expect(pickPostsToScan(posts, { a: ago(7 * HOUR) }, NOW, opts)).toHaveLength(1)
  })

  it('14일까지만 자동으로 보고, 그보다 오래되면 뺀다', () => {
    expect(pickPostsToScan([post('a', ago(14 * DAY))], {}, NOW, opts)).toHaveLength(1)
    expect(pickPostsToScan([post('a', ago(14 * DAY + 1))], {}, NOW, opts)).toHaveLength(0)
  })

  it('수동 확인은 나이와 지난 확인을 무시하고 최신 N편을 모두 본다', () => {
    const posts = [post('a', ago(DAY)), post('b', ago(30 * DAY)), post('c', ago(2 * DAY)), post('d', ago(100 * DAY))]
    const last = { a: ago(MIN), b: ago(MIN), c: ago(MIN), d: ago(MIN) }
    const picked = pickPostsToScan(posts, last, NOW, { ...opts, manual: true })
    expect(picked.map((p) => p.logNo)).toEqual(['a', 'c', 'b'])
  })
})

describe('pickNewPendingVisits', () => {
  const v = (blogId: string, visitedAt: string | null = null): { blogId: string; visitedAt: string | null } => ({
    blogId,
    visitedAt
  })

  it('전에 답방할 집이 아니었던 사람만 고른다', () => {
    const after = [v('a'), v('b'), v('c', '2026-12-22T00:00:00.000Z')]
    expect(pickNewPendingVisits(['a'], after).map((x) => x.blogId)).toEqual(['b'])
  })

  it('이미 답방할 집이던 사람은 다시 알리지 않는다', () => {
    expect(pickNewPendingVisits(['a', 'b'], [v('a'), v('b')])).toEqual([])
  })

  it('같은 사람이 여러 번 나와도 한 번만 센다', () => {
    expect(pickNewPendingVisits([], [v('a'), v('a')]).map((x) => x.blogId)).toEqual(['a'])
  })
})