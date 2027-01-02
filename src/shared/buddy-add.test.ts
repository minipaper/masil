import { describe, expect, it } from 'vitest'
import { addressToUrl, blogHomeUrl, buddyListManageUrl, mobileBuddyAddUrl, postUrl, switchWebviewUrlMode } from './blog-id'
import { shouldSkipNeighborCheck } from './schedule'
import {
  BUDDY_INVITE_MAX,
  DEFAULT_BUDDY_ADD,
  DEFAULT_BUDDY_INVITE,
  anyBlogIdFromUrl,
  classifyBuddyAlert,
  extractBlogCandidatesFromLinks,
  isCollectableBrowseUrl,
  normalizeBuddyAdd,
  parseBuddyManageTotal
} from './buddy'

describe('mobileBuddyAddUrl', () => {
  it('모바일 서로이웃 신청서 주소를 만든다', () => {
    expect(mobileBuddyAddUrl('springrain')).toBe(
      'https://m.blog.naver.com/BuddyAddForm.naver?blogId=springrain'
    )
  })
  it('블로그 ID를 URL 인코딩한다', () => {
    expect(mobileBuddyAddUrl('a b')).toBe('https://m.blog.naver.com/BuddyAddForm.naver?blogId=a%20b')
  })
})

describe('anyBlogIdFromUrl', () => {
  it('블로그 홈 주소를 읽는다', () => {
    expect(anyBlogIdFromUrl('https://blog.naver.com/sunny')).toBe('sunny')
    expect(anyBlogIdFromUrl('https://m.blog.naver.com/sunny/')).toBe('sunny')
  })
  it('PostList.naver?blogId= 주소를 읽는다', () => {
    expect(anyBlogIdFromUrl('https://m.blog.naver.com/PostList.naver?blogId=sunny&trackingCode=blog_comment')).toBe(
      'sunny'
    )
  })
  it('글 주소에서 블로그 ID를 읽는다', () => {
    expect(anyBlogIdFromUrl('https://blog.naver.com/sunny/223123456789')).toBe('sunny')
    expect(anyBlogIdFromUrl('https://m.blog.naver.com/sunny/223123456789')).toBe('sunny')
  })
  it('PostView.naver?blogId= 주소를 읽는다', () => {
    expect(anyBlogIdFromUrl('https://blog.naver.com/PostView.naver?blogId=sunny&logNo=223123456789')).toBe(
      'sunny'
    )
  })
  it('신청서·관리·예약 경로·상대 경로는 후보가 아니다', () => {
    expect(anyBlogIdFromUrl('https://m.blog.naver.com/BuddyAddForm.naver?blogId=sunny')).toBeNull()
    expect(anyBlogIdFromUrl('https://blog.naver.com/MyBlog.naver')).toBeNull()
    expect(anyBlogIdFromUrl('https://blog.naver.com/prologue')).toBeNull()
    expect(anyBlogIdFromUrl('https://blog.naver.com/blogpeople_home')).toBeNull()
    expect(anyBlogIdFromUrl('https://blog.naver.com/recommendation')).toBeNull()
    expect(anyBlogIdFromUrl('https://blog.naver.com/moment')).toBeNull()
    expect(anyBlogIdFromUrl('https://blog.naver.com/PostList.naver')).toBeNull()
    expect(anyBlogIdFromUrl('/sunny')).toBeNull()
    expect(anyBlogIdFromUrl('javascript:void(0)')).toBeNull()
  })
  it('블로그가 아닌 주소와 글이 아닌 하위 경로는 뺀다', () => {
    expect(anyBlogIdFromUrl('https://example.com/sunny')).toBeNull()
    expect(anyBlogIdFromUrl('https://blog.naver.com/sunny/guestbook')).toBeNull()
  })
})

describe('extractBlogCandidatesFromLinks', () => {
  it('홈 링크와 글 링크에서 후보를 모으고 중복과 내 블로그를 뺀다', () => {
    const out = extractBlogCandidatesFromLinks(
      [
        { href: 'https://blog.naver.com/sunny', text: ' 햇살 ' },
        { href: 'https://m.blog.naver.com/sunny/223123456789', text: '햇살의 글' },
        { href: 'https://blog.naver.com/PostView.naver?blogId=moon&logNo=223000000001', text: '달님' },
        { href: 'https://blog.naver.com/me', text: '나' },
        { href: 'https://example.com/other', text: '바깥' },
        { href: 'https://m.blog.naver.com/BuddyAddForm.naver?blogId=sunny', text: '신청' }
      ],
      'me'
    )
    expect(out).toEqual([
      { blogId: 'sunny', name: '햇살' },
      { blogId: 'moon', name: '달님' }
    ])
  })
})

describe('normalizeBuddyAdd', () => {
  it('기본값을 채운다', () => {
    expect(normalizeBuddyAdd(undefined)).toEqual(DEFAULT_BUDDY_ADD)
    expect(DEFAULT_BUDDY_ADD.inviteMessage).toBe(DEFAULT_BUDDY_INVITE)
  })
  it('신청 멘트를 400자로 자른다', () => {
    const long = '가'.repeat(500)
    const out = normalizeBuddyAdd({ inviteMessage: long })
    expect(out.inviteMessage).toHaveLength(BUDDY_INVITE_MAX)
  })
  it('그룹 목록은 중복과 빈 id를 빼고 저장한다', () => {
    const out = normalizeBuddyAdd({
      groupId: ' 10 ',
      groupName: ' 서로이웃 ',
      knownGroups: [
        { id: '10', name: '서로이웃' },
        { id: '10', name: '중복' },
        { id: '', name: '빈 ID' },
        { id: '20', name: '' }
      ],
      autoCollectBrowse: true
    })
    expect(out.groupId).toBe('10')
    expect(out.groupName).toBe('서로이웃')
    expect(out.knownGroups).toEqual([
      { id: '10', name: '서로이웃' },
      { id: '20', name: '20' }
    ])
    expect(out.autoCollectBrowse).toBe(true)
  })
})

describe('isCollectableBrowseUrl', () => {
  it('블로그 홈·모바일·섹션·네이버 검색 화면만 허용한다', () => {
    expect(isCollectableBrowseUrl('https://blog.naver.com/sunny')).toBe(true)
    expect(isCollectableBrowseUrl('https://m.blog.naver.com/Recommendation.naver')).toBe(true)
    expect(isCollectableBrowseUrl('https://section.blog.naver.com/Search/Post.naver?keyword=캠핑')).toBe(true)
    expect(isCollectableBrowseUrl('https://search.naver.com/search.naver?query=캠핑')).toBe(true)
  })
  it('신청서·로그인·관리·외부 주소는 거부한다', () => {
    expect(isCollectableBrowseUrl('https://m.blog.naver.com/BuddyAddForm.naver?blogId=sunny')).toBe(false)
    expect(isCollectableBrowseUrl('https://nid.naver.com/nidlogin.login')).toBe(false)
    expect(isCollectableBrowseUrl('https://admin.blog.naver.com/BuddyListManage.naver')).toBe(false)
    expect(isCollectableBrowseUrl('https://example.com')).toBe(false)
  })
})

describe('classifyBuddyAlert', () => {
  it('이미 추가한 이웃을 구분한다', () => {
    expect(classifyBuddyAlert('이미 추가한 이웃입니다. 확인')).toBe('already-buddy')
    expect(classifyBuddyAlert('이미 이웃으로 추가되어 있습니다.')).toBe('already-buddy')
    expect(classifyBuddyAlert('이미 등록된 이웃입니다.')).toBe('already-buddy')
  })
  it('이미 신청한 경우를 구분한다', () => {
    expect(classifyBuddyAlert('이미 서로이웃 신청을 하셨습니다.')).toBe('already-requested')
    expect(classifyBuddyAlert('서로이웃 수락 대기 중입니다.')).toBe('already-requested')
  })
  it('상대방이 서이추를 제한한 경우를 구분한다', () => {
    expect(classifyBuddyAlert('상대방이 이웃 관계를 제한하여, 이웃/서로이웃을 신청하실 수 없습니다.')).toBe(
      'unavailable'
    )
    expect(classifyBuddyAlert('서로이웃을 받지 않는 블로그입니다.')).toBe('unavailable')
  })
  it('하루 한도 초과나 보안문자 등은 멈춰야 하는 안내로 구분한다', () => {
    expect(classifyBuddyAlert('하루에 신청 가능한 이웃수가 초과되었습니다.')).toBe('limit-or-other')
    expect(classifyBuddyAlert('자동 입력 방지 문자를 입력해 주세요.')).toBe('limit-or-other')
    expect(classifyBuddyAlert('')).toBe('limit-or-other')
  })
})

describe('buddyListManageUrl & parseBuddyManageTotal', () => {
  it('열린이웃관리 페이지 주소를 만든다', () => {
    expect(buddyListManageUrl('myblog', 1)).toBe(
      'https://admin.blog.naver.com/BuddyListManage.naver?blogId=myblog&currentPage=1'
    )
    expect(buddyListManageUrl('myblog', 11)).toBe(
      'https://admin.blog.naver.com/BuddyListManage.naver?blogId=myblog&currentPage=11'
    )
  })
  it('총 이웃 수를 읽는다', () => {
    expect(parseBuddyManageTotal('정렬된 이웃 502명')).toBe(502)
    expect(parseBuddyManageTotal('정렬된 이웃 1,234명')).toBe(1234)
    expect(parseBuddyManageTotal('이웃 없음')).toBeNull()
  })
})

describe('모바일/PC 웹뷰 주소 변환', () => {
  it('모바일 모드로 글·블로그 홈·입력 주소를 만든다', () => {
    expect(postUrl('sunny', '224000000001', 'mobile')).toBe('https://m.blog.naver.com/sunny/224000000001')
    expect(blogHomeUrl('sunny', 'mobile')).toBe('https://m.blog.naver.com/sunny')
    expect(addressToUrl('sunny', 'mobile')).toBe('https://m.blog.naver.com/sunny')
    expect(addressToUrl('https://blog.naver.com/sunny/224000000001', 'mobile')).toBe(
      'https://m.blog.naver.com/sunny/224000000001'
    )
  })
  it('열린 블로그 주소를 모바일↔PC로 전환하고 신청서 등은 그대로 둔다', () => {
    expect(switchWebviewUrlMode('https://blog.naver.com/sunny/224000000001', 'mobile')).toBe(
      'https://m.blog.naver.com/sunny/224000000001'
    )
    expect(switchWebviewUrlMode('https://m.blog.naver.com/sunny/224000000001', 'pc')).toBe(
      'https://blog.naver.com/sunny/224000000001'
    )
    expect(switchWebviewUrlMode('https://m.blog.naver.com/BuddyAddForm.naver?blogId=sunny', 'pc')).toBeNull()
  })
})

describe('shouldSkipNeighborCheck (하루 한 번 확인)', () => {
  const now = new Date('2027-01-02T15:00:00+09:00')
  const base = { failCount: 0, lastAttemptAt: null, lastCheckedAt: null, lastCommentAt: null }

  it('checkOncePerDay가 켜져 있고 오늘 이미 확인한 이웃은 건너뛴다', () => {
    expect(
      shouldSkipNeighborCheck(
        { ...base, lastCheckedAt: '2027-01-02T09:00:00+09:00' },
        now,
        { intervalMinutes: 30, checkOncePerDay: true }
      )
    ).toBe(true)
    // 어제 확인한 이웃은 오늘 다시 확인한다
    expect(
      shouldSkipNeighborCheck(
        { ...base, lastCheckedAt: '2027-01-01T23:00:00+09:00' },
        now,
        { intervalMinutes: 30, checkOncePerDay: true }
      )
    ).toBe(false)
  })

  it('오늘 이미 댓글을 남긴 이웃은 옵션과 관계없이 건너뛴다', () => {
    expect(
      shouldSkipNeighborCheck(
        { ...base, lastCommentAt: '2027-01-02T10:00:00+09:00' },
        now,
        { intervalMinutes: 30, checkOncePerDay: false }
      )
    ).toBe(true)
  })

  it('수동 지금 확인(force=true)이면 오늘 확인한 이웃도 다시 확인한다', () => {
    expect(
      shouldSkipNeighborCheck(
        { ...base, lastCheckedAt: '2027-01-02T09:00:00+09:00', lastCommentAt: '2027-01-02T10:00:00+09:00' },
        now,
        { intervalMinutes: 30, checkOncePerDay: true, force: true }
      )
    ).toBe(false)
  })
})