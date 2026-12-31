import { describe, expect, it } from 'vitest'
import { sympathyListUrl } from './blog-id'
import { groupReturnVisits, pickReturnVisits } from './visitors'

const NOW = new Date('2026-12-31T12:00:00.000Z')

describe('sympathyListUrl', () => {
  it('내 글의 공감 목록 주소를 만든다', () => {
    expect(sympathyListUrl('myblog', '224537314625')).toBe(
      'https://blog.naver.com/SympathyHistoryList.naver?blogId=myblog&logNo=224537314625&categoryId=POST'
    )
  })
})

describe('pickReturnVisits (공감만 누른 분 포함)', () => {
  it('댓글 없이 공감만 누른 사람도 답방 목록에 넣는다', () => {
    const out = pickReturnVisits(
      [],
      [],
      'me',
      NOW,
      30,
      [
        { logNo: '200', blogId: 'liker1', nick: '하트님', at: '2026-12-31T10:00:00.000Z', postTitle: '새 글' },
        { logNo: '200', blogId: 'me', nick: '나', at: '2026-12-31T10:05:00.000Z', postTitle: '새 글' }
      ],
      []
    )
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({
      blogId: 'liker1',
      nick: '하트님',
      kind: 'like',
      count: 0,
      likeCount: 1,
      visitedAt: null
    })
  })

  it('같은 사람이 댓글과 공감을 모두 남겼으면 하나로 합치고 댓글 답방을 요구한다', () => {
    const out = pickReturnVisits(
      [
        {
          commentNo: '1',
          logNo: '200',
          postTitle: '새 글',
          blogId: 'both',
          nick: '둘다님',
          at: '2026-12-31T09:00:00.000Z',
          text: '잘 봤어요'
        }
      ],
      [],
      'me',
      NOW,
      30,
      [{ logNo: '200', blogId: 'both', nick: '둘다님', at: '2026-12-31T09:01:00.000Z', postTitle: '새 글' }],
      // 내가 공감만 눌렀을 때는 댓글 답방이 완료되지 않는다
      [{ blogId: 'both', at: '2026-12-31T11:00:00.000Z' }]
    )
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ blogId: 'both', kind: 'both', count: 1, likeCount: 1, visitedAt: null })
  })

  it('공감만 누른 분은 내가 공감 버튼만 눌러도 답방 완료로 표시한다', () => {
    const out = pickReturnVisits(
      [],
      [],
      'me',
      NOW,
      30,
      [{ logNo: '200', blogId: 'liker', nick: '하트님', at: '2026-12-31T09:00:00.000Z', postTitle: '새 글' }],
      [{ blogId: 'liker', at: '2026-12-31T11:00:00.000Z' }]
    )
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({
      blogId: 'liker',
      kind: 'like',
      visitedAt: '2026-12-31T11:00:00.000Z'
    })
  })

  it('이전 댓글은 이미 답방했고 새 글에 공감만 누른 경우 공감 답방으로 표시하고 공감으로 완료된다', () => {
    const out = pickReturnVisits(
      [
        {
          commentNo: '1',
          logNo: '100',
          postTitle: '옛 글',
          blogId: 'friend',
          nick: '친구',
          at: '2026-12-20T09:00:00.000Z',
          text: '좋은 글'
        }
      ],
      [{ blogId: 'friend', at: '2026-12-20T12:00:00.000Z' }],
      'me',
      NOW,
      30,
      [{ logNo: '200', blogId: 'friend', nick: '친구', at: '2026-12-31T09:00:00.000Z', postTitle: '새 글' }],
      []
    )
    expect(out[0]).toMatchObject({
      blogId: 'friend',
      kind: 'like',
      groupLogNo: '200',
      visitedAt: null
    })
  })

  it('같은 글 묶음 안에서 댓글 단 분을 먼저, 공감만 누른 분을 그 아래에 둔다', () => {
    const visits = pickReturnVisits(
      [
        {
          commentNo: '1',
          logNo: '200',
          postTitle: '새 글',
          blogId: 'commenter',
          nick: '댓글님',
          at: '2026-12-31T08:00:00.000Z',
          text: '안녕'
        }
      ],
      [],
      'me',
      NOW,
      30,
      [{ logNo: '200', blogId: 'liker', nick: '하트님', at: '2026-12-31T11:00:00.000Z', postTitle: '새 글' }],
      []
    )
    const groups = groupReturnVisits(visits)
    expect(groups).toHaveLength(1)
    expect(groups[0]!.visits.map((v) => v.blogId)).toEqual(['commenter', 'liker'])
  })
})
