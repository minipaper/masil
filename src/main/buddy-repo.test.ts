import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))

import Database from 'better-sqlite3'
import { migrate, type DB } from './db'
import * as repo from './repo'

let db: DB

beforeEach(() => {
  db = new Database(':memory:')
  db.pragma('foreign_keys = ON')
  migrate(db)
})

afterEach(() => {
  db.close()
})

describe('buddy_candidates 마이그레이션', () => {
  it('v7까지 마이그레이션하고 후보함·내 네이버 이웃·공감 테이블을 만든다', () => {
    expect(db.pragma('user_version', { simple: true })).toBe(7)
    const cols = (db.pragma('table_info(buddy_candidates)') as { name: string }[]).map((c) => c.name)
    expect(cols).toEqual([
      'blog_id',
      'name',
      'source',
      'status',
      'note',
      'sample_comment',
      'sample_post_title',
      'discovered_at',
      'requested_at',
      'updated_at'
    ])
    const nbCols = (db.pragma('table_info(naver_buddies)') as { name: string }[]).map((c) => c.name)
    expect(nbCols).toEqual(['blog_id', 'relation', 'synced_at'])
    const vlCols = (db.pragma('table_info(visitor_likes)') as { name: string }[]).map((c) => c.name)
    expect(vlCols).toEqual(['log_no', 'blog_id', 'post_title', 'nick', 'found_at'])
    const mlCols = (db.pragma('table_info(my_likes)') as { name: string }[]).map((c) => c.name)
    expect(mlCols).toEqual(['id', 'blog_id', 'log_no', 'liked_at'])
  })
})

describe('upsertBuddyCandidates', () => {
  it('같은 ID는 한 번만 넣고, 내 블로그는 뺀다', () => {
    const added = repo.upsertBuddyCandidates(
      db,
      [
        { blogId: 'spring', name: '봄', source: 'visitor' },
        { blogId: 'spring', name: '다른 이름', source: 'browse' },
        { blogId: 'me', name: '나', source: 'manual' }
      ],
      'me'
    )
    expect(added).toBe(1)
    const list = repo.listBuddyCandidates(db)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ blogId: 'spring', name: '봄', source: 'visitor', status: 'pending' })
  })

  it('이미 이웃인 블로그는 넣지 않는다', () => {
    repo.insertNeighbor(db, 'friend', '친구')
    const added = repo.upsertBuddyCandidates(db, [{ blogId: 'friend', name: '친구', source: 'visitor' }], null)
    expect(added).toBe(0)
    expect(repo.listBuddyCandidates(db)).toEqual([])
  })

  it('이미 신청한 후보의 상태는 지키고, 빈 이름과 새 댓글 발췌를 채운다', () => {
    repo.upsertBuddyCandidates(db, [{ blogId: 'spring', name: '', source: 'visitor' }], null)
    repo.updateBuddyCandidateStatus(db, 'spring', 'requested', '이미 신청함')
    repo.upsertBuddyCandidates(
      db,
      [{ blogId: 'spring', name: '봄', source: 'post-comment', sampleComment: '직접 다녀오신 후기 좋네요!', samplePostTitle: '캠핑 후기' }],
      null
    )
    const c = repo.getBuddyCandidate(db, 'spring')
    expect(c).toMatchObject({
      blogId: 'spring',
      name: '봄',
      source: 'visitor',
      status: 'requested',
      note: '이미 신청함',
      sampleComment: '직접 다녀오신 후기 좋네요!',
      samplePostTitle: '캠핑 후기'
    })
    expect(c?.requestedAt).not.toBeNull()
  })
})

describe('listBuddyCandidates', () => {
  it('대기 → 신청함 → 불가·제외 순으로 보여 주고 이웃은 뺀다', () => {
    repo.upsertBuddyCandidates(
      db,
      [
        { blogId: 'p', name: '', source: 'manual' },
        { blogId: 'r', name: '', source: 'manual' },
        { blogId: 'u', name: '', source: 'manual' },
        { blogId: 'd', name: '', source: 'manual' },
        { blogId: 'n', name: '', source: 'manual' }
      ],
      null
    )
    repo.updateBuddyCandidateStatus(db, 'r', 'requested')
    repo.updateBuddyCandidateStatus(db, 'u', 'unavailable')
    repo.updateBuddyCandidateStatus(db, 'd', 'dismissed')
    repo.insertNeighbor(db, 'n', '이웃')
    expect(repo.listBuddyCandidates(db).map((c) => c.blogId)).toEqual(['p', 'r', 'u', 'd'])
  })
})

describe('후보 상태와 삭제', () => {
  it('상태와 메모를 고치고, 삭제한다', () => {
    repo.upsertBuddyCandidates(db, [{ blogId: 'spring', name: '봄', source: 'manual' }], null)
    repo.updateBuddyCandidateStatus(db, 'spring', 'dismissed', '다음에')
    expect(repo.getBuddyCandidate(db, 'spring')).toMatchObject({ status: 'dismissed', note: '다음에' })
    repo.updateBuddyCandidateStatus(db, 'spring', 'pending')
    expect(repo.getBuddyCandidate(db, 'spring')).toMatchObject({ status: 'pending', note: '다음에' })
    repo.deleteBuddyCandidate(db, 'spring')
    expect(repo.getBuddyCandidate(db, 'spring')).toBeNull()
  })

  it('이웃으로 등록되면 후보에서 지운다', () => {
    repo.upsertBuddyCandidates(db, [{ blogId: 'spring', name: '봄', source: 'visitor' }], null)
    expect(repo.pruneNeighborCandidates(db)).toBe(0)
    repo.insertNeighbor(db, 'spring', '봄')
    expect(repo.getBuddyCandidate(db, 'spring')).toBeNull()
  })
})

describe('backfillBuddyCandidatesFromVisitors', () => {
  it('예전에 읽은 비이웃 댓글 작성자를 후보로 채운다', () => {
    repo.upsertVisitorComments(db, [
      {
        commentNo: 'c1',
        logNo: '10',
        postTitle: '내 글',
        blogId: 'visitor',
        nick: '방문자',
        at: '2026-12-01T00:00:00.000Z',
        text: '댓글'
      },
      {
        commentNo: 'c2',
        logNo: '10',
        postTitle: '내 글',
        blogId: 'me',
        nick: '나',
        at: '2026-12-01T01:00:00.000Z',
        text: '내 댓글'
      },
      {
        commentNo: 'c3',
        logNo: '10',
        postTitle: '내 글',
        blogId: 'friend',
        nick: '친구',
        at: '2026-12-01T02:00:00.000Z',
        text: '친구 댓글'
      }
    ])
    repo.insertNeighbor(db, 'friend', '친구')
    expect(repo.backfillBuddyCandidatesFromVisitors(db, 'me')).toBe(1)
    expect(repo.listBuddyCandidates(db)).toMatchObject([
      { blogId: 'visitor', name: '방문자', source: 'visitor', sampleComment: '댓글', samplePostTitle: '내 글' }
    ])
  })
})

describe('naver_buddies (내 네이버 이웃 제외 명단)', () => {
  it('동기화한 네이버 이웃은 후보함에서 즉시 빠지고 새로 담기지도 않는다', () => {
    repo.upsertBuddyCandidates(
      db,
      [
        { blogId: 'already', name: '기존이웃', source: 'browse' },
        { blogId: 'fresh', name: '새후보', source: 'browse' }
      ],
      'me'
    )
    const { saved, pruned } = repo.upsertNaverBuddies(db, [
      { blogId: 'already', relation: '서로이웃' },
      { blogId: 'other', relation: '이웃' }
    ])
    expect(saved).toBe(2)
    expect(pruned).toBe(1)
    expect(repo.isNaverBuddy(db, 'already')).toBe(true)
    expect(repo.naverBuddySyncStats(db).count).toBe(2)
    expect(repo.listBuddyCandidates(db).map((c) => c.blogId)).toEqual(['fresh'])
    // 이미 네이버 이웃으로 동기화된 블로그는 다시 담겨도 무시한다
    expect(repo.upsertBuddyCandidates(db, [{ blogId: 'other', name: '다른이웃', source: 'visitor' }], 'me')).toBe(0)
  })

  it('replaceNaverBuddies는 최신 목록으로 갈아 끼운다', () => {
    repo.upsertNaverBuddies(db, [{ blogId: 'old_buddy', relation: '이웃' }])
    repo.replaceNaverBuddies(db, [{ blogId: 'new_buddy', relation: '서로이웃' }])
    expect(repo.isNaverBuddy(db, 'old_buddy')).toBe(false)
    expect(repo.isNaverBuddy(db, 'new_buddy')).toBe(true)
    expect(repo.naverBuddySyncStats(db).count).toBe(1)
  })
})

describe('visitor_likes & my_likes (공감 답방)', () => {
  it('내 글 공감 기록을 저장하고 중복 저장 시 최초 발견 시각을 유지한다', () => {
    const added1 = repo.upsertVisitorLikes(db, '200', '내 새 글', [
      { blogId: 'liker1', nick: '하트1' },
      { blogId: 'liker2', nick: '하트2' }
    ])
    expect(added1).toBe(2)
    const before = repo.returnVisitInputs(db, '2000-01-01T00:00:00.000Z').visitorLikes
    const firstAt = before.find((x) => x.blogId === 'liker1')?.at

    const added2 = repo.upsertVisitorLikes(db, '200', '내 새 글', [{ blogId: 'liker1', nick: '하트1수정' }])
    expect(added2).toBe(0)
    const after = repo.returnVisitInputs(db, '2000-01-01T00:00:00.000Z').visitorLikes
    const updated = after.find((x) => x.blogId === 'liker1')
    expect(updated?.at).toBe(firstAt)
    expect(updated?.nick).toBe('하트1수정')
  })

  it('내가 누른 공감을 기록하고 취소하면 오늘 기록을 지운다', () => {
    repo.recordMyLike(db, 'liker1', '999', true)
    expect(repo.returnVisitInputs(db, '2000-01-01T00:00:00.000Z').myLikes).toHaveLength(1)
    repo.recordMyLike(db, 'liker1', '999', false)
    expect(repo.returnVisitInputs(db, '2000-01-01T00:00:00.000Z').myLikes).toHaveLength(0)
  })
})

describe('listBuddyCandidatesPage (페이징과 검색)', () => {
  it('후보가 많아도 지정한 쪽 크기만큼 나눠 읽고 검색·댓글 필터가 동작한다', () => {
    const bulk = Array.from({ length: 65 }, (_, i) => ({
      blogId: `user_${String(i).padStart(3, '0')}`,
      name: i === 5 ? '캠핑러버' : `블로거${i}`,
      source: 'browse' as const,
      sampleComment: i < 12 ? `좋은 글이에요 ${i}` : ''
    }))
    repo.upsertBuddyCandidates(db, bulk, 'me')

    const p1 = repo.listBuddyCandidatesPage(db, { filter: 'pending', page: 1, pageSize: 25 })
    expect(p1.items).toHaveLength(25)
    expect(p1.total).toBe(65)
    expect(p1.counts).toEqual({ pending: 65, requested: 0, excluded: 0 })

    const p3 = repo.listBuddyCandidatesPage(db, { filter: 'pending', page: 3, pageSize: 25 })
    expect(p3.items).toHaveLength(15)
    expect(p3.page).toBe(3)

    const onlyCmt = repo.listBuddyCandidatesPage(db, { filter: 'pending', onlyWithComment: true, page: 1, pageSize: 50 })
    expect(onlyCmt.total).toBe(12)
    expect(onlyCmt.items).toHaveLength(12)

    const searched = repo.listBuddyCandidatesPage(db, { filter: 'pending', query: '캠핑', page: 1, pageSize: 50 })
    expect(searched.items.map((c) => c.blogId)).toEqual(['user_005'])

    expect(repo.listPendingBuddyIds(db)).toHaveLength(65)
  })
})