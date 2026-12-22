import { describe, expect, it } from 'vitest'
import {
  buildRollView,
  latestPerNeighbor,
  normalizeRollSort,
  pickVisitTarget,
  rollCounts,
  rollRows,
  roundOrder
} from './roll'
import type { Post, ReturnVisitItem } from './types'
import { groupReturnVisits, pickReturnVisits } from './visitors'

const post = (over: Partial<Post>): Post => ({
  id: 1,
  neighborId: 1,
  blogId: 'springrain',
  neighborName: '봄비',
  logNo: '1',
  title: 't',
  url: 'u',
  category: null,
  tags: [],
  excerpt: '',
  publishedAt: '2026-11-21T00:00:00.000Z',
  discoveredAt: '2026-11-21T00:00:00.000Z',
  status: 'new',
  liked: false,
  openedAt: null,
  actedAt: null,
  ...over
})

const visit = (over: Partial<ReturnVisitItem>): ReturnVisitItem => ({
  blogId: 'rain',
  nick: 'rain',
  lastAt: '2026-11-21T00:00:00.000Z',
  logNo: '1',
  postTitle: '내 글',
  groupLogNo: '1',
  groupTitle: '내 글',
  count: 1,
  visitedAt: null,
  neighborId: 1,
  name: '비',
  ...over
})

const posts = [
  post({ id: 1, publishedAt: '2026-11-21T01:00:00.000Z' }),
  post({ id: 2, publishedAt: '2026-11-21T03:00:00.000Z' }),
  post({ id: 3, publishedAt: '2026-11-21T02:00:00.000Z' }),
  post({ id: 4, blogId: 'sunny', neighborName: '햇살', publishedAt: '2026-11-20T09:00:00.000Z', status: 'commented' }),
  post({ id: 5, blogId: 'cloud', neighborName: '구름', publishedAt: '2026-11-19T09:00:00.000Z' })
]

describe('출석부 정리', () => {
  it('이웃마다 가장 최근 글 하나만, 가린 글 수와 함께', () => {
    const rows = latestPerNeighbor(posts)
    expect(rows.map((r) => [r.post.id, r.more])).toEqual([
      [2, 2],
      [4, 0],
      [5, 0]
    ])
  })

  it('남은 글이 있으면 더 최근에 처리한 글이 있어도 남은 글을 고른다', () => {
    const rows = latestPerNeighbor([
      post({ id: 10, status: 'commented', publishedAt: '2026-11-22T00:00:00.000Z' }),
      post({ id: 11, status: 'new', publishedAt: '2026-11-20T00:00:00.000Z' }),
      post({ id: 12, status: 'read', publishedAt: '2026-11-21T00:00:00.000Z' }),
      post({ id: 13, status: 'new', publishedAt: '2026-11-19T00:00:00.000Z' })
    ])
    // 가린 수는 남은 글 중 나머지(11, 13)만 센다. 처리한 글(10)은 세지 않는다
    expect(rows.map((r) => [r.post.id, r.more])).toEqual([[12, 2]])
  })

  it('남은 글이 없으면 가장 최근에 처리한 글을 보이고 old는 내지 않는다', () => {
    const rows = latestPerNeighbor([
      post({ id: 20, status: 'old', publishedAt: '2026-11-22T00:00:00.000Z' }),
      post({ id: 21, status: 'skipped', publishedAt: '2026-11-20T00:00:00.000Z' }),
      post({ id: 22, status: 'commented', publishedAt: '2026-11-21T00:00:00.000Z' })
    ])
    expect(rows.map((r) => [r.post.id, r.more])).toEqual([[22, 0]])
  })

  it('최신순과 오래된순', () => {
    expect(rollRows(posts, 'all', 'newest').map((r) => r.post.id)).toEqual([2, 4, 5])
    expect(rollRows(posts, 'all', 'oldest').map((r) => r.post.id)).toEqual([5, 4, 2])
  })

  it('예전 답방 먼저 정렬은 최신순으로 이어 간다', () => {
    expect(normalizeRollSort('visits-first')).toBe('newest')
    expect(normalizeRollSort('oldest')).toBe('oldest')
    expect(normalizeRollSort(null)).toBe('newest')
  })

  it('필터와 줄 수', () => {
    expect(rollRows(posts, 'pending', 'newest').map((r) => r.post.id)).toEqual([2, 5])
    expect(rollRows(posts, 'done', 'newest').map((r) => r.post.id)).toEqual([4])
    expect(rollRows(posts, 'visits', 'newest', new Set(['cloud'])).map((r) => r.post.id)).toEqual([5])
    expect(rollCounts(posts, new Set(['cloud']))).toEqual({ all: 3, pending: 2, visits: 1, done: 1 })
  })
})

describe('답방 묶음', () => {
  const now = new Date('2026-11-20T00:00:00Z')
  const v = (blogId: string, at: string, logNo: string) => ({
    commentNo: `${blogId}-${at}-${logNo}`,
    logNo,
    blogId,
    nick: `${blogId}닉`,
    at,
    text: '',
    postTitle: `내 글 ${logNo}`
  })

  it('가장 최근 댓글이 아니라 댓글 단 내 글 중 가장 최근 글을 기준으로 묶는다', () => {
    const list = pickReturnVisits(
      [v('rain', '2026-11-18T00:00:00.000Z', '9'), v('rain', '2026-11-17T00:00:00.000Z', '10')],
      [],
      'me',
      now
    )
    expect(list[0]).toMatchObject({
      lastAt: '2026-11-18T00:00:00.000Z',
      logNo: '9',
      groupLogNo: '10',
      groupTitle: '내 글 10'
    })
  })

  it('내 글은 logNo를 숫자로 비교해 최근 글부터, 묶음 안은 최근 댓글 순', () => {
    const groups = groupReturnVisits([
      visit({ blogId: 'rain', groupLogNo: '9', lastAt: '2026-11-18T00:00:00.000Z' }),
      visit({ blogId: 'sky', groupLogNo: '10', lastAt: '2026-11-17T00:00:00.000Z' }),
      visit({ blogId: 'cloud', groupLogNo: '10', lastAt: '2026-11-19T00:00:00.000Z' }),
      visit({ blogId: 'wind', groupLogNo: '223000000001', lastAt: '2026-11-16T00:00:00.000Z' })
    ])
    expect(groups.map((g) => g.logNo)).toEqual(['223000000001', '10', '9'])
    expect(groups[1]!.visits.map((x) => x.blogId)).toEqual(['cloud', 'sky'])
  })
})

describe('합친 출석부', () => {
  const rainPost = post({ id: 101, blogId: 'rain', neighborId: 1, status: 'new', publishedAt: '2026-11-21T00:00:00.000Z' })
  const skyPost = post({ id: 102, blogId: 'sky', neighborId: 2, status: 'new', publishedAt: '2026-11-20T00:00:00.000Z' })
  const cloudDone = post({ id: 103, blogId: 'cloud', neighborId: 3, status: 'commented', publishedAt: '2026-11-19T00:00:00.000Z' })
  const sunDone = post({ id: 104, blogId: 'sun', neighborId: 4, status: 'skipped', publishedAt: '2026-11-18T00:00:00.000Z' })
  const visits = [
    visit({ blogId: 'rain', neighborId: 1, name: '비', groupLogNo: '10', lastAt: '2026-11-21T01:00:00.000Z' }),
    visit({ blogId: 'visitor', neighborId: null, name: 'visitor', groupLogNo: '9', lastAt: '2026-11-20T01:00:00.000Z' }),
    visit({
      blogId: 'sun',
      neighborId: 4,
      name: '해',
      groupLogNo: '8',
      lastAt: '2026-11-19T01:00:00.000Z',
      visitedAt: '2026-11-19T02:00:00.000Z'
    })
  ]
  const newestPosts = [rainPost, skyPost, cloudDone, sunDone]

  it('답방할 사람은 새 글 섹션에서 빼고, 다녀옴은 글과 답방 완료를 합친다', () => {
    const view = buildRollView({ posts: [rainPost, skyPost, cloudDone, sunDone], visits, newestPosts, sort: 'newest' })
    expect(view.newRows.map((r) => r.post.blogId)).toEqual(['sky'])
    expect(view.doneEntries.map((e) => (e.kind === 'post' ? e.row.post.blogId : e.visit.blogId))).toEqual(['cloud', 'sun'])
    const sun = view.doneEntries.find((e) => e.kind === 'post' && e.row.post.blogId === 'sun')
    expect(sun?.kind === 'post' && sun.visit?.blogId).toBe('sun')
  })

  it('칩 숫자: 남은 글 = 답방 + 새 글, 답방 = 30일 전부, 다녀옴 = 다녀옴 섹션', () => {
    const view = buildRollView({ posts: [rainPost, skyPost, cloudDone, sunDone], visits, newestPosts, sort: 'newest' })
    expect(view.counts).toEqual({ all: 5, pending: 3, visits: 3, done: 2 })
  })

  it('답방 완료한 사람에게 처리한 글이 없으면 다녀옴에 따로 넣는다', () => {
    const windVisit = visit({
      blogId: 'wind',
      neighborId: null,
      name: 'wind',
      visitedAt: '2026-11-19T02:00:00.000Z',
      lastAt: '2026-11-19T01:00:00.000Z'
    })
    const view = buildRollView({
      posts: [rainPost],
      visits: [...visits, windVisit],
      newestPosts: [rainPost],
      sort: 'newest'
    })
    expect(view.counts.done).toBe(2)
    expect(view.doneEntries.at(-1)).toMatchObject({ kind: 'visit', visit: { blogId: 'wind' } })
  })
})

describe('답방 줄을 눌렀을 때 열 곳', () => {
  const pending = post({ id: 1, blogId: 'rain', status: 'read', publishedAt: '2026-11-20T00:00:00.000Z' })
  const done = post({ id: 2, blogId: 'rain', status: 'commented', publishedAt: '2026-11-21T00:00:00.000Z' })
  const old = post({ id: 3, blogId: 'sky', status: 'old', publishedAt: '2026-11-22T00:00:00.000Z' })

  it('이웃은 남은 글 → 아무 글(old 포함) → 블로그 홈 순', () => {
    expect(pickVisitTarget({ blogId: 'rain', neighborId: 1 }, [done, pending])).toEqual({ kind: 'post', post: pending })
    expect(pickVisitTarget({ blogId: 'sky', neighborId: 2 }, [old])).toEqual({ kind: 'post', post: old })
    expect(pickVisitTarget({ blogId: 'cloud', neighborId: 3 }, [old])).toEqual({ kind: 'blog', blogId: 'cloud' })
  })

  it('이웃이 아니면 글이 있어도 블로그 홈', () => {
    expect(pickVisitTarget({ blogId: 'rain', neighborId: null }, [pending])).toEqual({ kind: 'blog', blogId: 'rain' })
  })
})

describe('마실 모드 순서', () => {
  it('답방 섹션 순서로 글 대상만, 그다음 새 글 섹션 순서', () => {
    const rainPending = post({ id: 201, blogId: 'rain', neighborId: 1, status: 'new', publishedAt: '2026-11-21T00:00:00.000Z' })
    const skyOld = post({ id: 202, blogId: 'sky', neighborId: 2, status: 'old', publishedAt: '2026-11-19T00:00:00.000Z' })
    const cloudNew = post({ id: 203, blogId: 'cloud', neighborId: 3, status: 'new', publishedAt: '2026-11-20T00:00:00.000Z' })
    const dawnNew = post({ id: 204, blogId: 'dawn', neighborId: 4, status: 'new', publishedAt: '2026-11-22T00:00:00.000Z' })
    const visits = [
      visit({ blogId: 'wind', neighborId: null, name: 'wind', groupLogNo: '11', lastAt: '2026-11-22T00:00:00.000Z' }),
      visit({ blogId: 'rain', neighborId: 1, name: '비', groupLogNo: '10', lastAt: '2026-11-21T00:00:00.000Z' }),
      visit({ blogId: 'sky', neighborId: 2, name: '하늘', groupLogNo: '9', lastAt: '2026-11-20T00:00:00.000Z' })
    ]
    const view = buildRollView({
      posts: [cloudNew, dawnNew],
      visits,
      newestPosts: [rainPending, skyOld],
      sort: 'newest'
    })
    // wind는 블로그 홈만 열므로 빼고, sky는 old 글이라도 글 대상이므로 넣는다
    expect(roundOrder(view).map((p) => p.id)).toEqual([201, 202, 204, 203])
  })
})

describe('답방: 모바일 댓글 화면', () => {
  it('댓글이 펼쳐진 모바일 화면 주소', async () => {
    const { mobileCommentsUrl, parsePostRef } = await import('./blog-id')
    const url = mobileCommentsUrl('springrain', '223000000001')
    expect(url).toBe('https://m.blog.naver.com/PostView.naver?blogId=springrain&logNo=223000000001&modal=comment')
    // 웹뷰가 이 화면에서 보낸 보고를 내 글로 알아본다
    expect(parsePostRef(url)).toEqual({ blogId: 'springrain', logNo: '223000000001' })
  })
  it('모바일 프로필 링크에서 블로그 ID', async () => {
    const { blogHomeId } = await import('./buddy')
    expect(blogHomeId('https://m.blog.naver.com/PostList.naver?blogId=sunny&trackingCode=blog_comment')).toBe('sunny')
    expect(blogHomeId('https://blog.naver.com/sunny')).toBe('sunny')
  })
})