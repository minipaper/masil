import { describe, expect, it } from 'vitest'
import {
  buildRollSections,
  buildRollView,
  lastCommentMap,
  normalizeRollSort,
  pickVisitTarget,
  roundOrder
} from './roll'
import { cboxLogNo } from './blog-id'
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
  likeCount: 0,
  kind: 'comment',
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

// 이 PC 시각 기준 "오늘"을 쓰므로 시간대와 상관없게 로컬 시각으로 만든다
const now = new Date(2026, 10, 21, 20, 0)
const at = (day: number, hour: number): string => new Date(2026, 10, day, hour).toISOString()
const none = new Map<string, string>()

describe('출석부 정리: 이웃마다 한 번만 들른다', () => {
  const ids = (rows: { post: Post }[]): number[] => rows.map((r) => r.post.id)

  it('글이 몇 편이든 가장 최근 글 하나만, 가린 글 수와 함께', () => {
    const { newRows, doneRows } = buildRollSections(posts, none, 'newest', now)
    expect(newRows.map((r) => [r.post.id, r.more])).toEqual([
      [2, 2],
      [5, 0]
    ])
    expect(ids(doneRows)).toEqual([4])
  })

  it('오늘 그 블로그에 댓글을 남겼으면 어느 글이었든, 그 뒤에 새 글이 올라와도 오늘은 다녀옴', () => {
    const list = [
      post({ id: 10, blogId: 'rain', publishedAt: at(21, 9) }),
      post({ id: 11, blogId: 'rain', publishedAt: at(21, 15) }),
      post({ id: 12, blogId: 'sky', publishedAt: at(21, 9) })
    ]
    const { newRows, doneRows } = buildRollSections(list, new Map([['rain', at(21, 12)]]), 'newest', now)
    expect(ids(newRows)).toEqual([12])
    expect(doneRows).toEqual([{ post: list[1], more: 0, commentedAt: at(21, 12) }])
  })

  it('다음 날에는 댓글을 남긴 뒤에 올라온 글만 새 글', () => {
    const last = new Map([['rain', at(20, 12)]])
    const before = post({ id: 20, blogId: 'rain', publishedAt: at(20, 9) })
    const after = post({ id: 21, blogId: 'rain', publishedAt: at(20, 15) })
    expect(buildRollSections([before, after], last, 'newest', now).newRows.map((r) => [r.post.id, r.more])).toEqual([[21, 0]])
    const covered = buildRollSections([before], last, 'newest', now)
    expect(covered.newRows).toEqual([])
    expect(covered.doneRows).toEqual([{ post: before, more: 0, commentedAt: at(20, 12) }])
  })

  it('건너뛰면 그 이웃의 예전 글이 대신 올라오지 않고, 그 뒤에 올라온 글은 나온다', () => {
    const skipped = post({ id: 30, blogId: 'rain', status: 'skipped', publishedAt: at(21, 9), actedAt: at(21, 10) })
    const older = post({ id: 31, blogId: 'rain', publishedAt: at(20, 9) })
    const newer = post({ id: 32, blogId: 'rain', publishedAt: at(21, 11) })
    const first = buildRollSections([skipped, older], none, 'newest', now)
    expect(first.newRows).toEqual([])
    expect(first.doneRows).toEqual([{ post: skipped, more: 0, commentedAt: null }])
    expect(ids(buildRollSections([skipped, older, newer], none, 'newest', now).newRows)).toEqual([32])
  })

  it('오래전에 남긴 댓글은 오늘 건너뛴 글에 댓글 표시를 붙이지 않는다', () => {
    const skipped = post({ id: 40, blogId: 'rain', status: 'skipped', publishedAt: at(21, 9), actedAt: at(21, 10) })
    expect(buildRollSections([skipped], new Map([['rain', at(1, 9)]]), 'newest', now).doneRows[0]?.commentedAt).toBeNull()
  })

  it('이미 본 글(old)은 내지 않고, 최신순과 오래된순으로 정렬한다', () => {
    expect(buildRollSections([post({ status: 'old' })], none, 'newest', now)).toEqual({ newRows: [], doneRows: [] })
    expect(ids(buildRollSections(posts, none, 'oldest', now).newRows)).toEqual([5, 2])
  })

  it('예전 답방 먼저 정렬은 최신순으로 이어 간다', () => {
    expect(normalizeRollSort('visits-first')).toBe('newest')
    expect(normalizeRollSort('oldest')).toBe('oldest')
    expect(normalizeRollSort(null)).toBe('newest')
  })

  it('이웃 목록에서 블로그마다 마지막 댓글 시각', () => {
    expect([...lastCommentMap([{ blogId: 'rain', lastCommentAt: at(21, 1) }, { blogId: 'sky', lastCommentAt: null }])]).toEqual([['rain', at(21, 1)]])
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
    const view = buildRollView({ posts: [rainPost, skyPost, cloudDone, sunDone], visits, newestPosts, lastComments: none, sort: 'newest', now })
    expect(view.newRows.map((r) => r.post.blogId)).toEqual(['sky'])
    expect(view.doneEntries.map((e) => (e.kind === 'post' ? e.row.post.blogId : e.visit.blogId))).toEqual(['cloud', 'sun'])
    const sun = view.doneEntries.find((e) => e.kind === 'post' && e.row.post.blogId === 'sun')
    expect(sun?.kind === 'post' && sun.visit?.blogId).toBe('sun')
  })

  it('칩 숫자: 남은 글 = 답방 + 새 글, 답방 = 30일 전부, 다녀옴 = 다녀옴 섹션', () => {
    const view = buildRollView({ posts: [rainPost, skyPost, cloudDone, sunDone], visits, newestPosts, lastComments: none, sort: 'newest', now })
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
      lastComments: none,
      sort: 'newest',
      now
    })
    expect(view.counts.done).toBe(2)
    expect(view.doneEntries.at(-1)).toMatchObject({ kind: 'visit', visit: { blogId: 'wind' } })
  })
})

describe('답방을 마친 사람 (2026-12-24)', () => {
  const mine = new Map([['rain', at(21, 12)]])
  const first = post({ id: 301, blogId: 'rain', status: 'commented', publishedAt: at(21, 9), actedAt: at(21, 12) })
  const other = post({ id: 302, blogId: 'rain', publishedAt: at(20, 9) })
  const visited = visit({ blogId: 'rain', name: '비', lastAt: at(21, 8), visitedAt: at(21, 12) })

  it('오늘 답방했으면 그 사람의 다른 글이 새 글과 마실에 나오지 않는다', () => {
    const view = buildRollView({ posts: [first, other], visits: [visited], newestPosts: [other], lastComments: mine, sort: 'newest', now })
    expect(view.newRows).toEqual([])
    expect(roundOrder(view)).toEqual([])
    expect(view.doneEntries).toHaveLength(1)
    expect(view.doneEntries[0]).toMatchObject({ kind: 'post', row: { post: { id: 301 } }, visit: { blogId: 'rain' } })
  })

  it('다음 날 새 글을 올리면 새 글에만 나오고 다녀옴에 겹치지 않는다', () => {
    const next = post({ id: 303, blogId: 'rain', publishedAt: at(22, 9) })
    const view = buildRollView({
      posts: [first, other, next],
      visits: [visited],
      newestPosts: [next],
      lastComments: mine,
      sort: 'newest',
      now: new Date(2026, 10, 22, 20)
    })
    expect(view.newRows.map((r) => r.post.id)).toEqual([303])
    expect(view.doneEntries).toEqual([])
  })

  it('오늘 답방한 뒤 또 내 글에 댓글을 달아도 오늘은 완료, 다음 날 다시 답방할 집', () => {
    const v = { commentNo: '1', logNo: '10', blogId: 'rain', nick: '비', at: at(21, 15), text: '', postTitle: '내 글' }
    const c = [{ blogId: 'rain', at: at(21, 12) }]
    expect(pickReturnVisits([v], c, 'me', now)[0]?.visitedAt).toBe(at(21, 12))
    expect(pickReturnVisits([v], c, 'me', new Date(2026, 10, 22, 9))[0]?.visitedAt).toBeNull()
  })
})

describe('댓글 상자 id에서 글 번호', () => {
  it('첫 화면에 글이 여러 편이어도 어느 글의 댓글인지 안다', () => {
    expect(cboxLogNo('naverComment_201_224000000001')).toBe('224000000001')
    expect(cboxLogNo('naverComment_201_224000000001_ct')).toBe('224000000001')
    expect(cboxLogNo('')).toBeNull()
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
      lastComments: none,
      sort: 'newest',
      now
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