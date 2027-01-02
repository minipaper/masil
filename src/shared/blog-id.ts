import type { WebviewMode } from './types'

/** 네이버 블로그 ID 규칙: 영문 소문자, 숫자, -, _ */
const BLOG_ID = /^[a-z0-9_-]{2,32}$/

const RESERVED = new Set(['postview', 'postlist', 'prologue', 'blogpeople_home', 'main', 'mylog', 'feedlist'])

/**
 * 사용자가 붙여 넣은 값에서 블로그 ID를 뽑는다.
 * 지원: "springrain", "blog.naver.com/springrain", "https://m.blog.naver.com/springrain/2236...",
 *       "https://blog.naver.com/PostView.naver?blogId=springrain&logNo=..."
 * 못 알아보면 null.
 */
export function parseBlogId(input: string): string | null {
  const raw = input.trim()
  if (!raw) return null

  if (!raw.includes('/') && !raw.includes('.')) {
    const id = raw.replace(/^@/, '').toLowerCase()
    return BLOG_ID.test(id) ? id : null
  }

  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
  } catch {
    return null
  }

  const host = url.hostname.toLowerCase()
  if (host !== 'blog.naver.com' && host !== 'm.blog.naver.com' && host !== 'rss.blog.naver.com') return null

  const fromQuery = url.searchParams.get('blogId')
  if (fromQuery) {
    const id = fromQuery.toLowerCase()
    return BLOG_ID.test(id) ? id : null
  }

  const first = url.pathname.split('/').filter(Boolean)[0]?.replace(/\.xml$/i, '').toLowerCase()
  if (!first || first.includes('.') || RESERVED.has(first)) return null
  return BLOG_ID.test(first) ? first : null
}

/**
 * 웹뷰 주소에서 글을 알아본다.
 * "blog.naver.com/{id}/{logNo}", "PostView.naver?blogId=..&logNo=..", 모바일 주소 모두.
 */
export function parsePostRef(input: string): { blogId: string; logNo: string } | null {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase()
  if (host !== 'blog.naver.com' && host !== 'm.blog.naver.com') return null

  const qBlog = url.searchParams.get('blogId')
  const qLog = url.searchParams.get('logNo')
  if (qBlog && qLog && /^\d+$/.test(qLog)) {
    const blogId = parseBlogId(qBlog)
    return blogId ? { blogId, logNo: qLog } : null
  }

  const [first, second] = url.pathname.split('/').filter(Boolean)
  if (!first || !second || !/^\d{6,}$/.test(second)) return null
  const blogId = parseBlogId(first)
  return blogId ? { blogId, logNo: second } : null
}

/**
 * 댓글 상자(cbox)의 요소 id에서 글 번호를 읽는다. 예: "naverComment_201_224000000001_ct" (확인: 2026-12-24)
 * 블로그 첫 화면(PostList)에는 글이 여러 편이라, 주소가 아니라 이 id로 어느 글의 댓글인지 안다.
 */
export function cboxLogNo(id: string): string | null {
  return id.match(/^naverComment_\d+_(\d{6,})(?:_|$)/)?.[1] ?? null
}

export function postUrl(blogId: string, logNo: string, mode: WebviewMode = 'pc'): string {
  const host = mode === 'mobile' ? 'm.blog.naver.com' : 'blog.naver.com'
  return `https://${host}/${blogId}/${logNo}`
}

export function blogHomeUrl(blogId: string, mode: WebviewMode = 'pc'): string {
  const host = mode === 'mobile' ? 'm.blog.naver.com' : 'blog.naver.com'
  return `https://${host}/${blogId}`
}

/** 현재 열린 블로그 주소를 모바일 ↔ PC 모드로 바꾼다. 신청서·관리 화면 등은 바꾸지 않고 null */
export function switchWebviewUrlMode(href: string, mode: WebviewMode): string | null {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  const host = url.hostname.toLowerCase()
  if (host !== 'blog.naver.com' && host !== 'm.blog.naver.com') return null
  if (/BuddyAddForm\.naver|SympathyHistoryList\.naver|MyBlog\.naver/i.test(url.pathname)) return null
  const ref = parsePostRef(href)
  if (ref) return postUrl(ref.blogId, ref.logNo, mode)
  const targetHost = mode === 'mobile' ? 'm.blog.naver.com' : 'blog.naver.com'
  if (host === targetHost) return null
  url.hostname = targetHost
  return url.href
}

/** 모바일 댓글 화면. 댓글 목록이 펼쳐진 채로 뜬다 (답방 확인이 읽는다) */
export function mobileCommentsUrl(blogId: string, logNo: string): string {
  return `https://m.blog.naver.com/PostView.naver?blogId=${encodeURIComponent(blogId)}&logNo=${logNo}&modal=comment`
}

/** 내 글에 공감한 블로거 목록 화면. 목록이 펼쳐진 채로 뜬다 (답방 확인이 읽는다) */
export function sympathyListUrl(blogId: string, logNo: string): string {
  return `https://blog.naver.com/SympathyHistoryList.naver?blogId=${encodeURIComponent(blogId)}&logNo=${encodeURIComponent(logNo)}&categoryId=POST`
}

/**
 * 서로이웃 신청서 (모바일 AngularJS 화면). 사용자가 "신청 열기"/"서이추 시작"을 눌렀을 때만 연다.
 * 최종 확인 버튼(a.btn_ok)은 앱이 누르지 않는다 (CLAUDE.md 원칙 1).
 */
export function mobileBuddyAddUrl(blogId: string): string {
  return `https://m.blog.naver.com/BuddyAddForm.naver?blogId=${encodeURIComponent(blogId)}`
}

/**
 * 내 네이버 이웃 관리 화면 주소 (50명씩 페이지별 조회).
 * 사용자가 "내 이웃 동기화"를 눌렀을 때만 보이는 웹뷰로 순차로 연다 (쪽 사이 3~6초 지연).
 */
export function buddyListManageUrl(myBlogId: string, page = 1): string {
  const p = Math.max(1, Math.floor(page))
  return `https://admin.blog.naver.com/BuddyListManage.naver?blogId=${encodeURIComponent(myBlogId)}&currentPage=${p}`
}

export function rssUrl(blogId: string): string {
  return `https://rss.blog.naver.com/${blogId}.xml`
}

/**
 * 웹뷰 주소창에 입력한 값을 열 주소로 바꾼다. 네이버 주소만 연다.
 * "springrain" → 블로그 홈, 글 주소 → 그 글, 그 밖의 네이버 주소(블로그 홈 등) → 그대로. 못 알아보면 null.
 */
export function addressToUrl(input: string, mode: WebviewMode = 'pc'): string | null {
  const raw = input.trim()
  if (!raw) return null
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
  const post = parsePostRef(withScheme)
  if (post) return postUrl(post.blogId, post.logNo, mode)
  const blogId = parseBlogId(raw)
  if (blogId) return blogHomeUrl(blogId, mode)
  try {
    const url = new URL(withScheme)
    const host = url.hostname.toLowerCase()
    if (host === 'naver.com' || host.endsWith('.naver.com')) return url.href.replace(/^http:/i, 'https:')
  } catch {
    // 주소가 아니다
  }
  return null
}
