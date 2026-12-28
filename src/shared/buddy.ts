import type { BuddyAddSettings, BuddyGroup } from './types'
import { parseBlogId } from './blog-id'

/** 이웃 관리 화면에서 읽은 링크 하나 */
export interface BuddyLink {
  href: string
  text: string
}

export interface BuddyCandidate {
  blogId: string
  name: string
}

/** 서로이웃 신청 멘트 기본값과 길이 제한 (docs/DECISIONS.md "서로이웃 후보함과 신청 도우미") */
export const DEFAULT_BUDDY_INVITE = '안녕하세요! 글 잘 보고 서로이웃 신청드려요 :)'
export const BUDDY_INVITE_MAX = 400

export const DEFAULT_BUDDY_ADD: BuddyAddSettings = {
  inviteMessage: DEFAULT_BUDDY_INVITE,
  groupId: '',
  groupName: '',
  knownGroups: [],
  autoCollectBrowse: false
}

/** 블로그 ID처럼 보이지만 실제로는 블로그 홈이 아닌 네이버 경로 */
const RESERVED_BLOG_PATHS = new Set([
  'postview',
  'postlist',
  'prologue',
  'blogpeople_home',
  'main',
  'mylog',
  'myblog',
  'feedlist',
  'recommendation',
  'moment',
  'clip',
  'search',
  'topic',
  'theme',
  'hot',
  'buddy',
  'buddylist',
  'setting',
  'admin',
  'bloghome',
  'nblogtop'
])

/** 웹뷰에서 "자동 담기 / 지금 화면 담기"를 허용할 네이버 페이지 주소 */
export function isCollectableBrowseUrl(href: string): boolean {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false
  const host = url.hostname.toLowerCase()
  const okHost =
    host === 'blog.naver.com' ||
    host === 'm.blog.naver.com' ||
    host === 'section.blog.naver.com' ||
    host === 'search.naver.com'
  if (!okHost) return false
  if (/BuddyAddForm\.naver/i.test(url.pathname)) return false
  return true
}

export type BuddyAlertKind = 'already-buddy' | 'already-requested' | 'unavailable' | 'limit-or-other'

/** 네이버 서로이웃 신청 화면의 #_alertLayer 문구를 성격별로 분류한다 */
export function classifyBuddyAlert(alert: string): BuddyAlertKind {
  const text = alert.replace(/\s+/g, ' ').trim()
  if (!text) return 'limit-or-other'
  if (/하루|일일|초과|보안\s*문자|자동\s*입력|잠시\s*후|일시적/.test(text)) {
    return 'limit-or-other'
  }
  if (/이미\s*(서로)?이웃\s*신청|신청\s*중|수락\s*대기/.test(text)) {
    return 'already-requested'
  }
  if (/이미\s*(추가한|등록된)\s*(서로)?이웃|이미\s*(서로)?이웃/.test(text)) {
    return 'already-buddy'
  }
  if (/제한하여|받지\s*않|신청하실\s*수\s*없|신청할\s*수\s*없|탈퇴|존재하지\s*않|비공개/.test(text)) {
    return 'unavailable'
  }
  return 'limit-or-other'
}

/** 열린이웃관리 화면의 "정렬된 이웃 502명" 문구에서 총 이웃 수를 읽는다 */
export function parseBuddyManageTotal(text: string): number | null {
  const m = text.match(/정렬된\s*이웃\s*([\d,]+)\s*명/)
  if (!m) return null
  const n = Number(m[1].replace(/,/g, ''))
  return Number.isFinite(n) && n >= 0 ? n : null
}

/**
 * 저장된 buddyAdd 설정을 안전한 모양으로 맞춘다.
 * 신청 멘트는 400자를 넘기지 않고, 그룹 목록은 중복 없이 id/name만 남긴다.
 */
export function normalizeBuddyAdd(
  input: Partial<BuddyAddSettings> | null | undefined
): BuddyAddSettings {
  const raw = input ?? {}
  const message = typeof raw.inviteMessage === 'string' ? raw.inviteMessage : DEFAULT_BUDDY_INVITE
  const groups: BuddyGroup[] = []
  const seen = new Set<string>()
  if (Array.isArray(raw.knownGroups)) {
    for (const g of raw.knownGroups) {
      const id = String(g?.id ?? '').trim()
      if (!id || seen.has(id)) continue
      seen.add(id)
      groups.push({ id, name: String(g?.name ?? '').trim() || id })
      if (groups.length >= 100) break
    }
  }
  return {
    inviteMessage: message.slice(0, BUDDY_INVITE_MAX),
    groupId: String(raw.groupId ?? '').trim(),
    groupName: String(raw.groupName ?? '').trim(),
    knownGroups: groups,
    autoCollectBrowse: raw.autoCollectBrowse === true
  }
}

/** 블로그 홈 주소(/{id} 또는 /PostList.naver?blogId={id})면 그 ID. 글 주소나 관리 메뉴는 null */
export function blogHomeId(href: string): string | null {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  if (url.hostname !== 'blog.naver.com' && url.hostname !== 'm.blog.naver.com') return null
  const segments = url.pathname.split('/').filter(Boolean)
  if (segments.length !== 1) return null
  const raw = /^PostList\.naver$/i.test(segments[0]) ? url.searchParams.get('blogId') : segments[0].includes('.') ? null : segments[0]
  return raw ? parseBlogId(raw) : null
}

/**
 * 보이는 링크에서 블로그 ID를 알아낸다. 후보 자동 담기용.
 * 지원: 블로그 홈(/{id}), PostList.naver?blogId=, 글(/{id}/{logNo}), PostView.naver?blogId=.
 * 서로이웃 신청서·관리 메뉴·예약된 네이버 경로는 뺀다.
 */
export function anyBlogIdFromUrl(href: string): string | null {
  let url: URL
  try {
    url = new URL(href)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.hostname.toLowerCase()
  if (host !== 'blog.naver.com' && host !== 'm.blog.naver.com') return null
  const segments = url.pathname.split('/').filter(Boolean)
  const first = segments[0] ?? ''
  if (!first) return null

  // 글/목록 화면은 주소 경로가 아니라 blogId 쿼리에 ID가 있다
  if (segments.length === 1 && /^Post(?:List|View)\.naver$/i.test(first)) {
    const fromQuery = url.searchParams.get('blogId')
    return fromQuery ? parseBlogId(fromQuery) : null
  }
  // BuddyAddForm.naver 같은 .naver 페이지와 네이버 예약 경로는 후보가 아니다
  if (first.includes('.')) return null
  if (RESERVED_BLOG_PATHS.has(first.toLowerCase())) return null

  const blogId = parseBlogId(first)
  if (!blogId) return null
  if (segments.length === 1) return blogId
  // 글 주소: /{id}/{logNo}
  if (segments.length === 2 && /^\d+$/.test(segments[1])) return blogId
  return null
}

/**
 * 링크들에서 서로이웃 후보를 만든다. 내 블로그와 중복은 뺀다.
 * 같은 ID가 여럿이면 글자가 있는 링크(닉네임/블로그 이름)를 남긴다.
 */
export function extractBlogCandidatesFromLinks(
  links: BuddyLink[],
  myBlogId: string | null
): BuddyCandidate[] {
  const seen = new Map<string, BuddyCandidate>()
  for (const link of links) {
    const blogId = anyBlogIdFromUrl(link.href)
    if (!blogId || blogId === myBlogId) continue
    const name = link.text.replace(/\s+/g, ' ').trim().slice(0, 60)
    const prev = seen.get(blogId)
    if (!prev || (!prev.name && name)) seen.set(blogId, { blogId, name })
  }
  return [...seen.values()]
}

/**
 * 이웃 관리 화면의 링크 중 블로그 주소만 골라 이웃 후보로 만든다.
 * 내 블로그, 같은 ID 중복, 블로그 홈이 아닌 링크(글, 관리 메뉴)는 뺀다.
 */
export function extractBuddies(links: BuddyLink[], myBlogId: string | null): BuddyCandidate[] {
  const seen = new Map<string, BuddyCandidate>()
  for (const link of links) {
    const blogId = blogHomeId(link.href)
    if (!blogId || blogId === myBlogId) continue
    const name = link.text.replace(/\s+/g, ' ').trim()
    const prev = seen.get(blogId)
    // 같은 ID의 링크가 여럿이면 글자가 있는 쪽(별명)을 쓴다
    if (!prev || (!prev.name && name)) seen.set(blogId, { blogId, name })
  }
  return [...seen.values()]
}