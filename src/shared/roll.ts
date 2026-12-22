import type { Post, ReturnVisitItem } from './types'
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
}

export const isPending = (p: Post): boolean => p.status === 'new' || p.status === 'read'
export const isDone = (p: Post): boolean => p.status === 'commented' || p.status === 'skipped'

const newestPost = (a: Post, b: Post): number =>
  b.publishedAt.localeCompare(a.publishedAt) || b.id - a.id

function sortRows(rows: RollRow[], sort: RollSort): RollRow[] {
  const newest = (a: RollRow, b: RollRow): number => newestPost(a.post, b.post)
  return [...rows].sort(sort === 'oldest' ? (a, b) => -newest(a, b) : newest)
}

/**
 * 이웃마다 출석부 줄 하나.
 * - 남은 글이 있으면 가장 최근 남은 글. 가린 수는 나머지 남은 글 수.
 * - 없으면 가장 최근에 처리한 글(댓글·건너뜀). 'old'는 출석부에 내지 않는다.
 */
export function latestPerNeighbor(posts: Post[]): RollRow[] {
  const byBlog = new Map<string, { pending: Post[]; done: Post[] }>()
  for (const p of posts) {
    let entry = byBlog.get(p.blogId)
    if (!entry) {
      entry = { pending: [], done: [] }
      byBlog.set(p.blogId, entry)
    }
    if (isPending(p)) entry.pending.push(p)
    else if (isDone(p)) entry.done.push(p)
  }
  const rows: RollRow[] = []
  for (const { pending, done } of byBlog.values()) {
    if (pending.length > 0) {
      const sorted = [...pending].sort(newestPost)
      rows.push({ post: sorted[0]!, more: sorted.length - 1 })
    } else if (done.length > 0) {
      const sorted = [...done].sort(newestPost)
      rows.push({ post: sorted[0]!, more: 0 })
    }
  }
  return rows
}

function matches(p: Post, filter: RollFilter, visits: ReadonlySet<string>): boolean {
  switch (filter) {
    case 'pending':
      return isPending(p)
    case 'visits':
      return visits.has(p.blogId)
    case 'done':
      return isDone(p)
    default:
      return true
  }
}

/** 출석부에 보여 줄 줄: 이웃마다 하나, 거른 뒤 정렬 (답방 줄은 따로 만든다) */
export function rollRows(
  posts: Post[],
  filter: RollFilter,
  sort: RollSort,
  visits: ReadonlySet<string> = new Set()
): RollRow[] {
  const rows = latestPerNeighbor(posts).filter((r) => matches(r.post, filter, visits))
  return sortRows(rows, normalizeRollSort(sort))
}

/** 필터마다 줄 수 (글 줄만 세는 예전 방식. 합친 출석부 숫자는 buildRollView가 센다) */
export function rollCounts(
  posts: Post[],
  visits: ReadonlySet<string> = new Set()
): Record<RollFilter, number> {
  const rows = latestPerNeighbor(posts)
  const count = (f: RollFilter): number => rows.filter((r) => matches(r.post, f, visits)).length
  return { all: rows.length, pending: count('pending'), visits: count('visits'), done: count('done') }
}

export interface RollSections {
  /** "이웃 새 글": 남은 글. 답방할 사람은 빼고 정렬을 적용한다 */
  newRows: RollRow[]
  /** "다녀옴"의 글 줄. 답방할 사람은 뺀다 */
  doneRows: RollRow[]
}

export function buildRollSections(
  posts: Post[],
  pendingVisitIds: ReadonlySet<string>,
  sort: RollSort
): RollSections {
  const rows = latestPerNeighbor(posts).filter((r) => !pendingVisitIds.has(r.post.blogId))
  return {
    newRows: sortRows(rows.filter((r) => isPending(r.post)), sort),
    doneRows: sortRows(rows.filter((r) => isDone(r.post)), 'newest')
  }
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
  sort
}: {
  posts: Post[]
  visits: ReturnVisitItem[]
  newestPosts: readonly Post[]
  sort: RollSort
}): RollView {
  const pendingVisits = sortReturnVisits(visits.filter((v) => v.visitedAt === null))
  const completedVisits = visits.filter((v) => v.visitedAt !== null)
  const pendingIds = new Set(pendingVisits.map((v) => v.blogId))
  const { newRows, doneRows } = buildRollSections(posts, pendingIds, normalizeRollSort(sort))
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