import { isSameDay } from './format'

/**
 * 답방 (docs/DECISIONS.md "답방").
 * 내 글에 댓글을 단 사람 중, 그 뒤로 내가 아직 그 사람 블로그에 댓글을 남기지 않은 사람을 "답방할 집"으로 본다.
 */

/** 답방 표시를 유지하는 기간(일) */
export const RETURN_VISIT_DAYS = 30
/** 답방 확인에서 여는 내 최신 글 수 (설정 기본값, 범위) */
export const REPLY_CHECK_POSTS = { min: 1, max: 10, default: 3 } as const

/** 내 글에 달린 댓글 하나 (웹뷰에서 읽음) */
export interface VisitorComment {
  commentNo: string
  logNo: string
  blogId: string
  nick: string
  /** ISO 시각 */
  at: string
  text: string
}

/** 내 글에 공감(하트)을 누른 기록 하나 (SympathyHistoryList.naver에서 읽음) */
export interface VisitorLike {
  logNo: string
  blogId: string
  nick: string
  /** 처음 발견한 시각 (ISO) */
  at: string
  postTitle: string
}

export type ReturnVisitKind = 'comment' | 'like' | 'both'

export interface CommentInfo {
  commentNo: string
  mine: boolean
  deleted: boolean
  secret: boolean
  /** 1이면 원댓글, 2 이상이면 답글 */
  replyLevel: number
  regTime: string
}

/**
 * 네이버 댓글 li의 data-info 속성을 읽는다 (확인: 2026-11-17).
 * 예: "commentNo:'9107…',deleted:false,…,mine:false,…,replyLevel:1,…,regTime:'2026-11-17T16:03:37+0900'"
 */
export function parseCommentInfo(raw: string | null | undefined): CommentInfo | null {
  if (!raw) return null
  const get = (key: string): string | null => {
    const m = raw.match(new RegExp(`(?:^|,)\\s*${key}\\s*:\\s*('([^']*)'|[^,]*)`))
    if (!m) return null
    return m[2] ?? m[1]?.trim() ?? null
  }
  const commentNo = get('commentNo')
  if (!commentNo || !/^\d+$/.test(commentNo)) return null
  return {
    commentNo,
    mine: get('mine') === 'true',
    deleted: get('deleted') === 'true',
    secret: get('secret') === 'true',
    replyLevel: Number(get('replyLevel') ?? '1') || 1,
    regTime: get('regTime') ?? ''
  }
}

/** "2026-11-17T16:03:37+0900" 같은 시각을 표준 ISO(UTC)로. 못 읽으면 null */
export function toIso(t: string): string | null {
  const fixed = t.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
  const d = new Date(fixed)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

export interface ReturnVisit {
  blogId: string
  nick: string
  /** 가장 최근에 내 글에 반응(댓글 또는 공감)한 시각 */
  lastAt: string
  /** 그 반응이 달린 내 글 */
  logNo: string
  postTitle: string
  /** 묶음의 기준이 된 내 글: 이 사람이 반응한 내 글 중 가장 최근 글 */
  groupLogNo: string
  groupTitle: string
  /** 최근 RETURN_VISIT_DAYS일 안에 내 글에 단 댓글 수 (공감만 누른 경우 0) */
  count: number
  /** 최근 RETURN_VISIT_DAYS일 안에 내 글에 공감한 글 수 */
  likeCount: number
  /** comment: 댓글, like: 공감만, both: 댓글+공감 */
  kind: ReturnVisitKind
  /** 답방 완료한 시각 (댓글은 댓글로, 공감만은 공감 또는 댓글로 완료). 아직이면 null */
  visitedAt: string | null
}

/** 네이버 logNo는 숫자로 늘어난다. 숫자로 읽히면 BigInt로, 아니면 문자열로 비교한다 */
export function compareLogNo(a: string, b: string): number {
  const numeric = (s: string): bigint | null => {
    if (!/^\d+$/.test(s)) return null
    try {
      return BigInt(s)
    } catch {
      return null
    }
  }
  const na = numeric(a)
  const nb = numeric(b)
  if (na !== null && nb !== null) return na === nb ? 0 : na > nb ? 1 : -1
  if (na !== null) return 1
  if (nb !== null) return -1
  return a.localeCompare(b)
}

export interface ReturnVisitGroup<T extends ReturnVisit = ReturnVisit> {
  /** 묶음의 기준이 된 내 글 logNo */
  logNo: string
  postTitle: string
  visits: T[]
}

/** 같은 묶음/상태 안에서 댓글 단 분을 먼저, 공감만 누른 분을 그 아래에 두고 각각 최근순 */
const visitOrder = (a: ReturnVisit, b: ReturnVisit): number =>
  Number(a.visitedAt !== null) - Number(b.visitedAt !== null) ||
  Number(a.kind === 'like') - Number(b.kind === 'like') ||
  b.lastAt.localeCompare(a.lastAt)

/**
 * 답방할 사람을 내 글별로 묶는다.
 * 묶음은 내 글의 logNo가 큰(최근) 것부터, 묶음 안에서는 댓글 단 분 먼저 → 공감만 누른 분 순.
 */
export function groupReturnVisits<T extends ReturnVisit>(visits: readonly T[]): ReturnVisitGroup<T>[] {
  const byPost = new Map<string, ReturnVisitGroup<T>>()
  for (const v of visits) {
    const logNo = v.groupLogNo || v.logNo
    let g = byPost.get(logNo)
    if (!g) {
      g = { logNo, postTitle: v.groupTitle || v.postTitle, visits: [] }
      byPost.set(logNo, g)
    }
    g.visits.push(v)
  }
  const groups = [...byPost.values()]
  for (const g of groups) g.visits.sort(visitOrder)
  return groups.sort((a, b) => compareLogNo(b.logNo, a.logNo))
}

/** 답방 탭에 보이던 순서: 아직인 사람 먼저 (댓글 → 공감만), 각각 최근순 */
export function sortReturnVisits<T extends ReturnVisit>(visits: readonly T[]): T[] {
  return [...visits].sort(visitOrder)
}

interface Agg {
  blogId: string
  nick: string
  commentCount: number
  likeCount: number
  lastCommentAt: string | null
  lastCommentLogNo: string
  lastCommentTitle: string
  lastLikeAt: string | null
  lastLikeLogNo: string
  lastLikeTitle: string
  groupLogNo: string
  groupTitle: string
}

/**
 * 답방 목록을 만든다.
 * - 최근 RETURN_VISIT_DAYS일 안에 내 글에 댓글을 달거나 공감(하트)을 누른 사람을 모두 넣는다.
 * - 댓글을 단 분은 내가 그 블로그에 댓글을 남겨야 답방 완료다.
 * - 공감만 누른 분은 내가 그 블로그에 공감(하트)을 누르거나 댓글을 남기면 답방 완료다.
 * - 오늘 이미 답방했으면(댓글, 공감만인 경우 공감 포함) 같은 날 다시 반응해도 오늘은 답방 완료다.
 */
export function pickReturnVisits(
  visitors: (VisitorComment & { postTitle: string })[],
  myComments: { blogId: string; at: string }[],
  myBlogId: string | null,
  now: Date = new Date(),
  days: number = RETURN_VISIT_DAYS,
  visitorLikes: VisitorLike[] = [],
  myLikes: { blogId: string; at: string }[] = []
): ReturnVisit[] {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString()
  const lastMyComment = new Map<string, string>()
  for (const c of myComments) {
    const prev = lastMyComment.get(c.blogId)
    if (!prev || c.at > prev) lastMyComment.set(c.blogId, c.at)
  }
  const lastMyLike = new Map<string, string>()
  for (const l of myLikes) {
    const prev = lastMyLike.get(l.blogId)
    if (!prev || l.at > prev) lastMyLike.set(l.blogId, l.at)
  }

  const byBlog = new Map<string, Agg>()
  const bumpGroup = (agg: Agg, logNo: string, postTitle: string): void => {
    const cmp = compareLogNo(logNo, agg.groupLogNo)
    if (!agg.groupLogNo || cmp > 0 || (cmp === 0 && !agg.groupTitle && postTitle)) {
      agg.groupLogNo = logNo
      agg.groupTitle = postTitle
    }
  }
  const ensure = (blogId: string, nick: string, logNo: string, postTitle: string): Agg => {
    let agg = byBlog.get(blogId)
    if (!agg) {
      agg = {
        blogId,
        nick,
        commentCount: 0,
        likeCount: 0,
        lastCommentAt: null,
        lastCommentLogNo: '',
        lastCommentTitle: '',
        lastLikeAt: null,
        lastLikeLogNo: '',
        lastLikeTitle: '',
        groupLogNo: logNo,
        groupTitle: postTitle
      }
      byBlog.set(blogId, agg)
    } else if (!agg.nick && nick) {
      agg.nick = nick
    }
    return agg
  }

  for (const v of visitors) {
    if (!v.blogId || v.blogId === myBlogId || v.at < since) continue
    const agg = ensure(v.blogId, v.nick, v.logNo, v.postTitle)
    agg.commentCount++
    if (!agg.lastCommentAt || v.at > agg.lastCommentAt) {
      agg.lastCommentAt = v.at
      agg.lastCommentLogNo = v.logNo
      agg.lastCommentTitle = v.postTitle
      if (v.nick) agg.nick = v.nick
    }
    bumpGroup(agg, v.logNo, v.postTitle)
  }

  for (const l of visitorLikes) {
    if (!l.blogId || l.blogId === myBlogId || l.at < since) continue
    const agg = ensure(l.blogId, l.nick, l.logNo, l.postTitle)
    agg.likeCount++
    if (!agg.lastLikeAt || l.at > agg.lastLikeAt) {
      agg.lastLikeAt = l.at
      agg.lastLikeLogNo = l.logNo
      agg.lastLikeTitle = l.postTitle
      if (!agg.nick && l.nick) agg.nick = l.nick
    }
    bumpGroup(agg, l.logNo, l.postTitle)
  }

  const out: ReturnVisit[] = []
  for (const agg of byBlog.values()) {
    const myC = lastMyComment.get(agg.blogId) ?? null
    const myL = lastMyLike.get(agg.blogId) ?? null
    const myAny = myC && myL ? (myC >= myL ? myC : myL) : (myC ?? myL)

    const commentDone = !agg.lastCommentAt || (myC !== null && (myC >= agg.lastCommentAt || isSameDay(myC, now)))
    const likeDone = !agg.lastLikeAt || (myAny !== null && (myAny >= agg.lastLikeAt || isSameDay(myAny, now)))

    let kind: ReturnVisitKind
    let visitedAt: string | null
    let lastAt: string
    let logNo: string
    let postTitle: string

    if (!commentDone && agg.lastCommentAt) {
      kind = agg.likeCount > 0 ? 'both' : 'comment'
      visitedAt = null
      lastAt = agg.lastCommentAt
      logNo = agg.lastCommentLogNo
      postTitle = agg.lastCommentTitle
    } else if (!likeDone && agg.lastLikeAt) {
      // 이전 댓글은 이미 답방했고, 새 글에 공감만 누른 경우도 공감 답방으로 보여 준다
      kind = 'like'
      visitedAt = null
      lastAt = agg.lastLikeAt
      logNo = agg.lastLikeLogNo
      postTitle = agg.lastLikeTitle
    } else {
      kind = agg.commentCount > 0 && agg.likeCount > 0 ? 'both' : agg.commentCount > 0 ? 'comment' : 'like'
      visitedAt = agg.commentCount > 0 ? (myC ?? myAny) : myAny
      const pickComment = agg.lastCommentAt && (!agg.lastLikeAt || agg.lastCommentAt >= agg.lastLikeAt)
      lastAt = pickComment ? agg.lastCommentAt! : (agg.lastLikeAt ?? agg.lastCommentAt!)
      logNo = pickComment ? agg.lastCommentLogNo : agg.lastLikeLogNo
      postTitle = pickComment ? agg.lastCommentTitle : agg.lastLikeTitle
    }

    out.push({
      blogId: agg.blogId,
      nick: agg.nick,
      lastAt,
      logNo,
      postTitle,
      groupLogNo: agg.groupLogNo,
      groupTitle: agg.groupTitle,
      count: agg.commentCount,
      likeCount: agg.likeCount,
      kind,
      visitedAt
    })
  }
  return out.sort(visitOrder)
}
