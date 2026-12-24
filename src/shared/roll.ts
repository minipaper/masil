import { isSameDay } from './format'
import type { Neighbor, Post, ReturnVisitItem } from './types'
import { groupReturnVisits, sortReturnVisits, type ReturnVisitGroup } from './visitors'

/** 출석부("오늘 새 글") 목록 (docs/DECISIONS.md "출석부 정리") */
export type RollFilter = 'all' | 'pending' | 'visits' | 'done'
export type RollSort = 'newest' | 'oldest'

/** 출석부에 남기는 글의 기간(일). 남은 글과 다녀온 글이 함께 쓴다 */
export const ROLL_WINDOW_DAYS = 3

export const ROLL_FILTERS: { id: RollFilter; label: string }[] = [
  { id: 'all', label: '전체' },
  { id: 'pending', label: '남은 글' },
  { id: 'visits', label: '답방' },
  { id: 'done', label: '다녀옴' }
]

export const ROLL_SORTS: { id: RollSort; label: string }[] = [
  { id: 'newest', label: '최신순' },
  { id: 'oldest', label: '오래된순' }
]

/** 예전 정렬 값('visits-first')은 최신순으로 본다 */
export function normalizeRollSort(raw: string | null | undefined): RollSort {
  return raw === 'oldest' ? 'oldest' : 'newest'
}

export interface RollRow {
  post: Post
  /** 같은 이웃의 남은 글 중 가려 둔 글 수 */
  more: number
  /** 이 글을 들른 것으로 치게 한, 그 블로그에 마지막으로 남긴 내 댓글 시각. 남은 글이면 null */
  commentedAt: string | null
}

/** 블로그마다 내가 마지막으로 댓글을 남긴 시각 (어느 글이든, 어떤 길로 갔든) */
export type LastCommentMap = ReadonlyMap<string, string>

export function lastCommentMap(neighbors: readonly Pick<Neighbor, 'blogId' | 'lastCommentAt'>[]): LastCommentMap {
  const map = new Map<string, string>()
  for (const n of neighbors) if (n.lastCommentAt) map.set(n.blogId, n.lastCommentAt)
  return map
}

export const isPending = (p: Post): boolean => p.status === 'new' || p.status === 'read'
export const isDone = (p: Post): boolean => p.status === 'commented' || p.status === 'skipped'

const newestPost = (a: Post, b: Post): number =>
  b.publishedAt.localeCompare(a.publishedAt) || b.id - a.id

function sortRows(rows: RollRow[], sort: RollSort): RollRow[] {
  const newest = (a: RollRow, b: RollRow): number => newestPost(a.post, b.post)
  return [...rows].sort(sort === 'oldest' ? (a, b) => -newest(a, b) : newest)
}

const maxIso = (values: readonly (string | null | undefined)[]): string =>
  values.reduce<string>((max, v) => (v && v > max ? v : max), '')

export interface RollSections {
  /** "이웃 새 글": 이웃마다 가장 최근 글 하나 */
  newRows: RollRow[]
  /** "다녀옴"의 글 줄: 이웃마다 하나 */
  doneRows: RollRow[]
}

/**
 * 이웃마다 출석부 줄 하나 (2026-12-24). 글이 몇 편이든 이웃 하나는 한 번만 들른다.
 * - 오늘 그 블로그에 댓글을 남겼으면(어느 글이든) 남은 글이 있어도 "다녀옴"이다.
 * - 마지막으로 들른 때(댓글, 건너뜀)보다 먼저 올라온 글은 이미 들른 것으로 친다. 그 뒤에 올라온 글만 새 글이다.
 * - 새 글은 가장 최근 것 하나만 보이고, 가린 수를 more에 적는다. 'old'는 내지 않는다.
 */
export function buildRollSections(posts: readonly Post[], lastComments: LastCommentMap, sort: RollSort, now: Date): RollSections {
  const byBlog = new Map<string, Post[]>()
  for (const p of posts) {
    if (!isPending(p) && !isDone(p)) continue
    const list = byBlog.get(p.blogId)
    if (list) list.push(p)
    else byBlog.set(p.blogId, [p])
  }
  const newRows: RollRow[] = []
  const doneRows: RollRow[] = []
  for (const [blogId, list] of byBlog) {
    const commented = lastComments.get(blogId) ?? null
    const today = commented !== null && isSameDay(commented, now)
    const done = list.filter(isDone)
    const handledAt = maxIso([commented, ...done.map((p) => p.actedAt)])
    const open = today ? [] : list.filter((p) => isPending(p) && p.publishedAt > handledAt).sort(newestPost)
    if (open.length > 0) {
      newRows.push({ post: open[0]!, more: open.length - 1, commentedAt: null })
      continue
    }
    // 다녀온 글이 있으면 마지막에 다녀온 글을, 없으면(목록에 없는 글에 댓글을 남긴 경우) 가장 최근 글을 보인다
    const post = [...done].sort((a, b) => (b.actedAt ?? '').localeCompare(a.actedAt ?? '') || newestPost(a, b))[0] ?? [...list].sort(newestPost)[0]!
    doneRows.push({ post, more: 0, commentedAt: commented !== null && (today || commented >= post.publishedAt) ? commented : null })
  }
  return { newRows: sortRows(newRows, sort), doneRows: sortRows(doneRows, 'newest') }
}

/** 답방 줄을 눌렀을 때 열 곳 */
export type VisitTarget = { kind: 'post'; post: Post } | { kind: 'blog'; blogId: string }

/**
 * 답방 대상 고르기.
 * 이웃이고 남은 글이 있으면 가장 최근 남은 글, 그다음 아무 글(old 포함)이라도 있으면 가장 최근 글.
 * 이웃이 아니거나 아는 글이 없으면 블로그 홈.
 */
export function pickVisitTarget(
  visit: { blogId: string; neighborId?: number | null },
  known: Post | readonly Post[] | null | undefined
): VisitTarget {
  if (visit.neighborId == null) return { kind: 'blog', blogId: visit.blogId }
  const posts = (Array.isArray(known) ? known : known ? [known] : []).filter((p) => p.blogId === visit.blogId)
  const pending = posts.filter(isPending).sort(newestPost)[0]
  if (pending) return { kind: 'post', post: pending }
  const any = [...posts].sort(newestPost)[0]
  if (any) return { kind: 'post', post: any }
  return { kind: 'blog', blogId: visit.blogId }
}

export function visitTargetTitle(target: VisitTarget): string {
  return target.kind === 'post' ? target.post.title || '(제목 없음)' : '블로그 홈'
}

export type DoneEntry =
  | { kind: 'post'; row: RollRow; visit: ReturnVisitItem | null }
  | { kind: 'visit'; visit: ReturnVisitItem; target: VisitTarget }

/**
 * 다녀옴: 처리한 글과 답방 완료한 사람을 함께 보여 준다.
 * 같은 사람이 양쪽에 있으면 글 줄 하나로 합치고 "답방 완료"만 붙인다.
 */
export function buildDoneEntries(
  doneRows: RollRow[],
  completedVisits: readonly ReturnVisitItem[],
  newestPosts: readonly Post[]
): DoneEntry[] {
  const byRecent = [...completedVisits].sort((a, b) => b.lastAt.localeCompare(a.lastAt))
  const remaining = new Map(byRecent.map((v) => [v.blogId, v]))
  const entries: DoneEntry[] = []
  for (const row of doneRows) {
    const visit = remaining.get(row.post.blogId) ?? null
    if (visit) remaining.delete(row.post.blogId)
    entries.push({ kind: 'post', row, visit })
  }
  for (const visit of remaining.values()) {
    entries.push({ kind: 'visit', visit, target: pickVisitTarget(visit, newestPosts) })
  }
  return entries
}

export interface RollView {
  /** 답방 섹션: 아직 답방하지 않은 사람 */
  pendingVisits: ReturnVisitItem[]
  /** 답방 섹션을 내 글별로 묶은 것 */
  visitGroups: ReturnVisitGroup<ReturnVisitItem>[]
  /** 답방 칩: 30일 안의 답방 전부 (아직인 사람 먼저) */
  visitList: ReturnVisitItem[]
  newRows: RollRow[]
  doneRows: RollRow[]
  /** 다녀옴 섹션 */
  doneEntries: DoneEntry[]
  /** 답방 줄을 눌렀을 때 열 곳 (blogId별) */
  targets: Map<string, VisitTarget>
  counts: Record<RollFilter, number>
}

export function buildRollView({
  posts,
  visits,
  newestPosts,
  lastComments,
  sort,
  now = new Date()
}: {
  posts: Post[]
  visits: ReturnVisitItem[]
  newestPosts: readonly Post[]
  lastComments: LastCommentMap
  sort: RollSort
  now?: Date
}): RollView {
  const pendingVisits = sortReturnVisits(visits.filter((v) => v.visitedAt === null))
  const pendingIds = new Set(pendingVisits.map((v) => v.blogId))
  // 답방할 사람은 답방 부분에만 보인다
  const rest = posts.filter((p) => !pendingIds.has(p.blogId))
  const { newRows, doneRows } = buildRollSections(rest, lastComments, normalizeRollSort(sort), now)
  // 답방한 뒤 새 글을 올린 사람은 "이웃 새 글"에만 보인다
  const newIds = new Set(newRows.map((r) => r.post.blogId))
  const completedVisits = visits.filter((v) => v.visitedAt !== null && !newIds.has(v.blogId))
  const doneEntries = buildDoneEntries(doneRows, completedVisits, newestPosts)
  const targets = new Map<string, VisitTarget>()
  for (const v of visits) targets.set(v.blogId, pickVisitTarget(v, newestPosts))
  return {
    pendingVisits,
    visitGroups: groupReturnVisits(pendingVisits),
    visitList: sortReturnVisits(visits),
    newRows,
    doneRows,
    doneEntries,
    targets,
    counts: {
      all: pendingVisits.length + newRows.length + doneEntries.length,
      pending: pendingVisits.length + newRows.length,
      visits: visits.length,
      done: doneEntries.length
    }
  }
}

/**
 * 마실 모드 순서: 답방 섹션에 보이는 순서대로 글 대상만, 그다음 새 글 섹션 순서.
 * 블로그 홈으로만 가는 답방 줄은 마실에서 열 글이 없으므로 뺀다.
 */
export function roundOrder(
  view: Pick<RollView, 'visitGroups' | 'targets' | 'newRows'>
): Post[] {
  const out: Post[] = []
  const seen = new Set<number>()
  for (const g of view.visitGroups) {
    for (const v of g.visits) {
      const target = view.targets.get(v.blogId)
      if (!target || target.kind !== 'post' || seen.has(target.post.id)) continue
      seen.add(target.post.id)
      out.push(target.post)
    }
  }
  for (const r of view.newRows) {
    if (seen.has(r.post.id)) continue
    seen.add(r.post.id)
    out.push(r.post)
  }
  return out
}