import type { VisitorComment, VisitorLike } from '@shared/visitors'
import type { RssItem } from '@shared/rss'
import type { StyleGuide } from '@shared/style'
import { NAME_SQL, baseName } from '@shared/neighbor-name'
import { nextStatus, type PostEvent } from '@shared/post-state'
import { ROLL_WINDOW_DAYS } from '@shared/roll'
import type {
  BuddyCandidateCounts,
  BuddyCandidateEntry,
  BuddyCandidatePage,
  BuddyCandidatePageQuery,
  BuddyCandidateSource,
  BuddyCandidateStatus,
  Closeness,
  CommentRecord,
  DraftItem,
  Neighbor,
  NeighborPatch,
  Post,
  PostStatus,
  Speech
} from '@shared/types'
import type { DB } from './db'

const now = (): string => new Date().toISOString()

// ───────── 이웃 ─────────

interface NeighborRow {
  id: number
  blog_id: string
  nickname: string
  blog_title: string | null
  naver_nick: string | null
  nickname_custom: number
  honorific: string
  speech: Speech
  closeness: Closeness
  memo: string
  created_at: string
  last_checked_at: string | null
  last_attempt_at: string | null
  fail_count: number
  etag: string | null
  last_modified: string | null
  last_comment_at: string | null
}

/** 내가 다른 블로그에 남긴 댓글: 앱에서 등록이 확인된 것 + 댓글 목록에서 알아본 것 */
const MY_COMMENTS = `(
    SELECT blog_id, clicked_at AS at FROM comments WHERE status = 'confirmed'
    UNION ALL SELECT blog_id, commented_at AS at FROM my_visits
  )`

const NEIGHBOR_SELECT = `
  SELECT n.*,
    (SELECT MAX(c.at) FROM ${MY_COMMENTS} c WHERE c.blog_id = n.blog_id) AS last_comment_at
  FROM neighbors n`

function toNeighbor(r: NeighborRow): Neighbor {
  return {
    id: r.id,
    blogId: r.blog_id,
    nickname: r.nickname,
    blogTitle: r.blog_title,
    naverNick: r.naver_nick,
    nicknameCustom: r.nickname_custom === 1,
    name: baseName({ nickname: r.nickname, nicknameCustom: r.nickname_custom === 1, naverNick: r.naver_nick }),
    honorific: r.honorific,
    speech: r.speech,
    closeness: r.closeness,
    memo: r.memo,
    createdAt: r.created_at,
    lastCheckedAt: r.last_checked_at,
    failCount: r.fail_count,
    lastCommentAt: r.last_comment_at
  }
}

export function listNeighbors(db: DB): Neighbor[] {
  return (db.prepare(`${NEIGHBOR_SELECT} ORDER BY ${NAME_SQL('n')} COLLATE NOCASE`).all() as NeighborRow[]).map(toNeighbor)
}

export function getNeighbor(db: DB, id: number): Neighbor | null {
  const row = db.prepare(`${NEIGHBOR_SELECT} WHERE n.id = ?`).get(id) as NeighborRow | undefined
  return row ? toNeighbor(row) : null
}

export function findNeighborByBlogId(db: DB, blogId: string): Neighbor | null {
  const row = db.prepare(`${NEIGHBOR_SELECT} WHERE n.blog_id = ?`).get(blogId) as NeighborRow | undefined
  return row ? toNeighbor(row) : null
}

/** RSS 확인에 필요한 내부 필드까지 */
export interface NeighborFetchInfo {
  id: number
  blogId: string
  name: string
  lastCheckedAt: string | null
  lastAttemptAt: string | null
  lastCommentAt: string | null
  failCount: number
  etag: string | null
  lastModified: string | null
}

export function listNeighborsForCheck(db: DB): NeighborFetchInfo[] {
  const rows = db
    .prepare(
      `SELECT n.id, n.blog_id, ${NAME_SQL('n')} AS nickname, n.honorific,
              n.last_checked_at, n.last_attempt_at, n.fail_count, n.etag, n.last_modified,
              (SELECT MAX(at) FROM ${MY_COMMENTS} WHERE blog_id = n.blog_id) AS last_comment_at
       FROM neighbors n ORDER BY COALESCE(n.last_checked_at, '') ASC`
    )
    .all() as (Pick<
      NeighborRow,
      'id' | 'blog_id' | 'nickname' | 'honorific' | 'last_checked_at' | 'last_attempt_at' | 'fail_count' | 'etag' | 'last_modified' | 'last_comment_at'
    >)[]
  return rows.map((r) => ({
    id: r.id,
    blogId: r.blog_id,
    name: r.honorific || r.nickname,
    lastCheckedAt: r.last_checked_at,
    lastAttemptAt: r.last_attempt_at,
    lastCommentAt: r.last_comment_at,
    failCount: r.fail_count,
    etag: r.etag,
    lastModified: r.last_modified
  }))
}

export function insertNeighbor(db: DB, blogId: string, blogTitle: string): number {
  const nickname = blogTitle.trim() || blogId
  const info = db
    .prepare(`INSERT INTO neighbors (blog_id, nickname, blog_title, created_at) VALUES (?, ?, ?, ?)`)
    .run(blogId, nickname, blogTitle || null, now())
  // 이웃이 된 사람은 후보함에서 뺀다
  pruneNeighborCandidates(db)
  return Number(info.lastInsertRowid)
}

export function updateNeighbor(db: DB, id: number, patch: NeighborPatch): void {
  const cols: string[] = []
  const vals: unknown[] = []
  if (patch.nickname !== undefined) {
    // 지금 보이는 이름과 같으면 고친 게 아니다. 비우면 자동(닉네임 → 블로그 제목)으로 돌아간다.
    const cur = getNeighbor(db, id)
    const next = patch.nickname.trim()
    if (!next) cols.push('nickname_custom = 0')
    else if (cur && next !== cur.name) (cols.push('nickname = ?', 'nickname_custom = 1'), vals.push(next))
  }
  if (patch.honorific !== undefined) (cols.push('honorific = ?'), vals.push(patch.honorific.trim()))
  if (patch.speech !== undefined) (cols.push('speech = ?'), vals.push(patch.speech === 'casual' ? 'casual' : 'polite'))
  if (patch.closeness !== undefined) (cols.push('closeness = ?'), vals.push(Math.min(3, Math.max(1, Math.round(patch.closeness)))))
  if (patch.memo !== undefined) (cols.push('memo = ?'), vals.push(patch.memo))
  if (cols.length === 0) return
  db.prepare(`UPDATE neighbors SET ${cols.join(', ')} WHERE id = ?`).run(...vals, id)
}

export function deleteNeighbor(db: DB, id: number): void {
  db.prepare(`DELETE FROM neighbors WHERE id = ?`).run(id)
}

export function recordFetchSuccess(
  db: DB,
  id: number,
  meta: { blogTitle?: string; etag: string | null; lastModified: string | null }
): void {
  const t = now()
  db.prepare(
    `UPDATE neighbors SET last_checked_at = ?, last_attempt_at = ?, fail_count = 0, etag = ?, last_modified = ?,
       blog_title = COALESCE(?, blog_title) WHERE id = ?`
  ).run(t, t, meta.etag, meta.lastModified, meta.blogTitle || null, id)
}

export function recordFetchFailure(db: DB, id: number): void {
  db.prepare(`UPDATE neighbors SET last_attempt_at = ?, fail_count = fail_count + 1 WHERE id = ?`).run(now(), id)
}

// ───────── 글 ─────────

interface PostRow {
  id: number
  neighbor_id: number
  blog_id: string
  neighbor_name: string
  log_no: string
  title: string
  url: string
  category: string | null
  tags: string
  excerpt: string
  published_at: string
  discovered_at: string
  status: PostStatus
  liked: number
  opened_at: string | null
  acted_at: string | null
}

const POST_SELECT = `
  SELECT p.*, n.blog_id AS blog_id,
    CASE WHEN n.honorific != '' THEN n.honorific ELSE ${NAME_SQL('n')} END AS neighbor_name
  FROM posts p JOIN neighbors n ON n.id = p.neighbor_id`

function toPost(r: PostRow): Post {
  let tags: string[] = []
  try {
    tags = JSON.parse(r.tags) as string[]
  } catch {
    tags = []
  }
  return {
    id: r.id,
    neighborId: r.neighbor_id,
    blogId: r.blog_id,
    neighborName: r.neighbor_name,
    logNo: r.log_no,
    title: r.title,
    url: r.url,
    category: r.category,
    tags,
    excerpt: r.excerpt,
    publishedAt: r.published_at,
    discoveredAt: r.discovered_at,
    status: r.status,
    liked: r.liked === 1,
    openedAt: r.opened_at,
    actedAt: r.acted_at
  }
}

/**
 * 출석부에 보여줄 글: 최근 ROLL_WINDOW_DAYS일 안에 올라온 남은 글 + 같은 기간에 처리한 글.
 * 남은 글도 기간을 둬서, 오래 방치한 글이 "다른 새 글"로 쌓이지 않게 한다.
 * 최신 글이 위로.
 */
export function listRollPosts(db: DB): Post[] {
  const since = new Date(Date.now() - ROLL_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString()
  return (
    db
      .prepare(
        `${POST_SELECT}
         WHERE (p.status IN ('new','read') AND COALESCE(p.published_at, p.discovered_at) >= ?)
            OR (p.status IN ('commented','skipped') AND COALESCE(p.acted_at, p.discovered_at) >= ?)
         ORDER BY p.published_at DESC LIMIT 300`
      )
      .all(since, since) as PostRow[]
  ).map(toPost)
}

/**
 * 이웃(블로그)마다 답방 줄에서 열 글 하나.
 * 남은 글이 있으면 가장 최근 남은 글, 없으면 가장 최근 글(old 포함).
 */
export function newestPostPerBlog(db: DB): Post[] {
  return (
    db
      .prepare(
        `${POST_SELECT}
         WHERE p.id = (
           SELECT p2.id FROM posts p2
           WHERE p2.neighbor_id = p.neighbor_id
           ORDER BY (p2.status IN ('new','read')) DESC, p2.published_at DESC, p2.id DESC
           LIMIT 1
         )
         ORDER BY p.published_at DESC`
      )
      .all() as PostRow[]
  ).map(toPost)
}

/** 마실 모드 순서: 들러야 하는 글을 오래된 순으로 */
export function listPendingOldestFirst(db: DB): Post[] {
  return (db.prepare(`${POST_SELECT} WHERE p.status IN ('new','read') ORDER BY p.published_at ASC`).all() as PostRow[]).map(toPost)
}

export function getPost(db: DB, id: number): Post | null {
  const row = db.prepare(`${POST_SELECT} WHERE p.id = ?`).get(id) as PostRow | undefined
  return row ? toPost(row) : null
}

/**
 * RSS 항목을 저장한다. 이미 있는 글은 건드리지 않는다.
 * initial=true(이웃 처음 등록)면 모두 'old'로 넣는다.
 * 새로 들어간 글 수를 돌려준다.
 */
export function upsertRssItems(db: DB, neighborId: number, items: RssItem[], initial: boolean): Post[] {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO posts (neighbor_id, log_no, title, url, category, tags, excerpt, published_at, discovered_at, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  )
  const t = now()
  const inserted: number[] = []
  db.transaction(() => {
    for (const it of items) {
      const info = insert.run(
        neighborId,
        it.logNo,
        it.title,
        it.url,
        it.category,
        JSON.stringify(it.tags),
        it.excerpt,
        it.publishedAt,
        t,
        initial ? 'old' : 'new'
      )
      if (info.changes > 0) inserted.push(Number(info.lastInsertRowid))
    }
  })()
  if (initial || inserted.length === 0) return []
  return inserted.map((id) => getPost(db, id)).filter((p): p is Post => p !== null)
}

export function applyPostEvent(db: DB, id: number, event: PostEvent): Post | null {
  const post = getPost(db, id)
  if (!post) return null
  const status = nextStatus(post.status, event)
  const t = now()
  if (event === 'open') {
    db.prepare(`UPDATE posts SET status = ?, opened_at = COALESCE(opened_at, ?) WHERE id = ?`).run(status, t, id)
  } else {
    db.prepare(`UPDATE posts SET status = ?, acted_at = ? WHERE id = ?`).run(status, t, id)
  }
  return getPost(db, id)
}

export function findPostByLogNo(db: DB, blogId: string, logNo: string): Post | null {
  const row = db.prepare(`${POST_SELECT} WHERE n.blog_id = ? AND p.log_no = ?`).get(blogId, logNo) as PostRow | undefined
  return row ? toPost(row) : null
}

// ───────── 설정 (key-value JSON) ─────────

export function readSetting<T>(db: DB, key: string): T | undefined {
  const row = db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as { value: string } | undefined
  if (!row) return undefined
  try {
    return JSON.parse(row.value) as T
  } catch {
    return undefined
  }
}

export function writeSetting(db: DB, key: string, value: unknown): void {
  db.prepare(`INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(
    key,
    JSON.stringify(value)
  )
}

export function setPostLiked(db: DB, blogId: string, logNo: string, liked: boolean): boolean {
  const info = db
    .prepare(`UPDATE posts SET liked = ? WHERE log_no = ? AND neighbor_id = (SELECT id FROM neighbors WHERE blog_id = ?)`)
    .run(liked ? 1 : 0, logNo, blogId)
  return info.changes > 0
}

// ───────── 초안 ─────────

export function saveDraftBatch(
  db: DB,
  blogId: string,
  logNo: string,
  model: string,
  drafts: { tone: string; text: string }[]
): DraftItem[] {
  const batchId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  const t = now()
  const insert = db.prepare(
    `INSERT INTO drafts (blog_id, log_no, batch_id, tone, text, model, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
  )
  const items: DraftItem[] = []
  db.transaction(() => {
    for (const d of drafts) {
      const info = insert.run(blogId, logNo, batchId, d.tone, d.text, model, t)
      items.push({ id: Number(info.lastInsertRowid), tone: d.tone, text: d.text })
    }
  })()
  return items
}

/** 그 글의 가장 최근 초안 묶음 */
export function latestDrafts(db: DB, blogId: string, logNo: string): DraftItem[] {
  const last = db
    .prepare(`SELECT batch_id FROM drafts WHERE blog_id = ? AND log_no = ? ORDER BY id DESC LIMIT 1`)
    .get(blogId, logNo) as { batch_id: string } | undefined
  if (!last) return []
  return db
    .prepare(`SELECT id, tone, text FROM drafts WHERE batch_id = ? ORDER BY id ASC`)
    .all(last.batch_id) as DraftItem[]
}

// ───────── 내가 등록한 댓글 ─────────

interface CommentRow {
  id: number
  blog_id: string
  log_no: string
  post_title: string
  text: string
  draft_text: string | null
  draft_tone: string | null
  is_secret: number
  status: CommentRecord['status']
  clicked_at: string
  confirmed_at: string | null
}

function toComment(r: CommentRow): CommentRecord {
  return {
    id: r.id,
    blogId: r.blog_id,
    logNo: r.log_no,
    postTitle: r.post_title,
    text: r.text,
    draftText: r.draft_text,
    draftTone: r.draft_tone,
    isSecret: r.is_secret === 1,
    status: r.status,
    clickedAt: r.clicked_at,
    confirmedAt: r.confirmed_at
  }
}

/** 등록 클릭 순간의 입력칸 내용을 "최종본 후보"로 저장 */
export function insertPendingComment(
  db: DB,
  c: { blogId: string; logNo: string; postTitle: string; text: string; secret: boolean; draft: { text: string; tone: string } | null }
): number {
  const info = db
    .prepare(
      `INSERT INTO comments (blog_id, log_no, post_title, text, draft_text, draft_tone, is_secret, status, clicked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
    )
    .run(c.blogId, c.logNo, c.postTitle, c.text, c.draft?.text ?? null, c.draft?.tone ?? null, c.secret ? 1 : 0, now())
  return Number(info.lastInsertRowid)
}

/** 댓글 목록에 나타났는지에 따라 확정. 같은 글의 같은 내용 중 가장 최근 pending 하나를 고친다. */
export function resolvePendingComment(db: DB, blogId: string, logNo: string, text: string, confirmed: boolean): CommentRecord | null {
  const row = db
    .prepare(
      `SELECT * FROM comments WHERE blog_id = ? AND log_no = ? AND text = ? AND status = 'pending' ORDER BY id DESC LIMIT 1`
    )
    .get(blogId, logNo, text) as CommentRow | undefined
  if (!row) return null
  db.prepare(`UPDATE comments SET status = ?, confirmed_at = ? WHERE id = ?`).run(
    confirmed ? 'confirmed' : 'failed',
    confirmed ? now() : null,
    row.id
  )
  return toComment({ ...row, status: confirmed ? 'confirmed' : 'failed' })
}

/** 등록을 누른 뒤 이만큼 지나도 확인되지 않은 기록만 댓글 목록으로 확정한다 (그 전에는 등록 확인이 스스로 끝낸다) */
const RESOLVE_AFTER_MS = 20_000
/** 등록을 누른 시각과 네이버가 적은 댓글 시각이 이만큼 안이면 같은 댓글로 본다 */
const SAME_COMMENT_MS = 5 * 60_000

/**
 * 댓글 목록에서 알아본 내 댓글을 적는다. 그 글은 "댓글 남김"이 되고, 확인되지 않고 남은 등록 기록도 확정한다.
 * 바뀐 것이 있으면 true.
 */
export function recordMyComments(db: DB, blogId: string, items: { commentNo: string; logNo: string; at: string }[]): boolean {
  let changed = false
  const insert = db.prepare(`INSERT OR IGNORE INTO my_visits (comment_no, blog_id, log_no, commented_at) VALUES (?, ?, ?, ?)`)
  const markPost = db.prepare(
    `UPDATE posts SET status = 'commented', acted_at = ?
     WHERE log_no = ? AND status != 'commented' AND neighbor_id = (SELECT id FROM neighbors WHERE blog_id = ?)`
  )
  const resolve = db.prepare(
    `UPDATE comments SET status = 'confirmed', confirmed_at = ?
     WHERE blog_id = ? AND log_no = ? AND status != 'confirmed' AND clicked_at BETWEEN ? AND ? AND clicked_at < ?`
  )
  const shift = (iso: string, ms: number): string => new Date(new Date(iso).getTime() + ms).toISOString()
  db.transaction(() => {
    for (const c of items) {
      const settled = resolve.run(
        now(),
        blogId,
        c.logNo,
        shift(c.at, -SAME_COMMENT_MS),
        shift(c.at, SAME_COMMENT_MS),
        shift(now(), -RESOLVE_AFTER_MS)
      ).changes
      const added = insert.run(c.commentNo, blogId, c.logNo, c.at).changes
      if (added > 0) markPost.run(c.at, c.logNo, blogId)
      if (added > 0 || settled > 0) changed = true
    }
  })()
  return changed
}

export function listCommentsForBlog(db: DB, blogId: string, limit = 30): CommentRecord[] {
  return (
    db
      .prepare(`SELECT * FROM comments WHERE blog_id = ? AND status != 'failed' ORDER BY clicked_at DESC LIMIT ?`)
      .all(blogId, limit) as CommentRow[]
  ).map(toComment)
}

/** 프롬프트 예시: 최근 확정된 최종본 (다른 이웃 포함) */
export function recentFinals(db: DB, limit: number, excludeBlogId?: string): string[] {
  if (limit <= 0) return []
  return (
    db
      .prepare(
        `SELECT text FROM comments WHERE status = 'confirmed' AND blog_id != ? ORDER BY clicked_at DESC LIMIT ?`
      )
      .all(excludeBlogId ?? '', limit) as { text: string }[]
  ).map((r) => r.text)
}

/** 프롬프트 예시: 이 이웃에게 쓴 확정 댓글 */
export function neighborFinals(db: DB, blogId: string, limit: number): { postTitle: string; text: string }[] {
  if (limit <= 0) return []
  return db
    .prepare(
      `SELECT post_title AS postTitle, text FROM comments WHERE status = 'confirmed' AND blog_id = ? ORDER BY clicked_at DESC LIMIT ?`
    )
    .all(blogId, limit) as { postTitle: string; text: string }[]
}

/** 프롬프트 예시: AI 초안 → 내가 고친 최종본 (실제로 고친 것만) */
export function draftFinalPairs(db: DB, limit: number): { draft: string; final: string }[] {
  if (limit <= 0) return []
  return db
    .prepare(
      `SELECT draft_text AS draft, text AS final FROM comments
       WHERE status = 'confirmed' AND draft_text IS NOT NULL AND draft_text != text
       ORDER BY clicked_at DESC LIMIT ?`
    )
    .all(limit) as { draft: string; final: string }[]
}

export function activeStyleGuide(db: DB): string | null {
  const row = db.prepare(`SELECT content FROM style_guides WHERE status = 'active' ORDER BY id DESC LIMIT 1`).get() as
    | { content: string }
    | undefined
  return row?.content ?? null
}

// ───────── 문체 가이드 ─────────

interface StyleRow {
  id: number
  content: string
  source: StyleGuide['source']
  status: StyleGuide['status']
  based_on_count: number
  created_at: string
}

const toGuide = (r: StyleRow): StyleGuide => ({
  id: r.id,
  content: r.content,
  source: r.source,
  status: r.status,
  basedOnCount: r.based_on_count,
  createdAt: r.created_at
})

export function countConfirmedComments(db: DB): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM comments WHERE status = 'confirmed'`).get() as { n: number }).n
}

function guideWithStatus(db: DB, status: StyleGuide['status']): StyleGuide | null {
  const row = db.prepare(`SELECT * FROM style_guides WHERE status = ? ORDER BY id DESC LIMIT 1`).get(status) as
    | StyleRow
    | undefined
  return row ? toGuide(row) : null
}

export const activeGuide = (db: DB): StyleGuide | null => guideWithStatus(db, 'active')
export const proposedGuide = (db: DB): StyleGuide | null => guideWithStatus(db, 'proposed')

/** 마지막 AI 개정안이 몇 개의 최종본을 보고 만들어졌는지 (승인·거절 무관) */
export function lastAiBasedOn(db: DB): number {
  const row = db.prepare(`SELECT MAX(based_on_count) AS n FROM style_guides WHERE source = 'ai'`).get() as {
    n: number | null
  }
  return row.n ?? 0
}

/** 새 개정안. 이전에 보류 중이던 개정안은 거절로 돌린다. */
export function insertProposal(db: DB, content: string, basedOn: number): StyleGuide {
  return db.transaction(() => {
    db.prepare(`UPDATE style_guides SET status = 'rejected' WHERE status = 'proposed'`).run()
    const info = db
      .prepare(
        `INSERT INTO style_guides (content, source, status, based_on_count, created_at) VALUES (?, 'ai', 'proposed', ?, ?)`
      )
      .run(content, basedOn, now())
    return guideWithStatus(db, 'proposed') ?? toGuide({
      id: Number(info.lastInsertRowid),
      content,
      source: 'ai',
      status: 'proposed',
      based_on_count: basedOn,
      created_at: now()
    })
  })()
}

export function approveProposal(db: DB, id: number): boolean {
  return db.transaction(() => {
    const row = db.prepare(`SELECT id FROM style_guides WHERE id = ? AND status = 'proposed'`).get(id)
    if (!row) return false
    db.prepare(`UPDATE style_guides SET status = 'archived' WHERE status = 'active'`).run()
    db.prepare(`UPDATE style_guides SET status = 'active' WHERE id = ?`).run(id)
    return true
  })()
}

export function rejectProposal(db: DB, id: number): void {
  db.prepare(`UPDATE style_guides SET status = 'rejected' WHERE id = ? AND status = 'proposed'`).run(id)
}

/** 직접 고친 가이드를 바로 적용한다. 빈 글이면 가이드를 끈다. */
export function saveManualGuide(db: DB, content: string): void {
  db.transaction(() => {
    db.prepare(`UPDATE style_guides SET status = 'archived' WHERE status = 'active'`).run()
    const text = content.trim()
    if (text) {
      db.prepare(
        `INSERT INTO style_guides (content, source, status, based_on_count, created_at) VALUES (?, 'manual', 'active', ?, ?)`
      ).run(text, countConfirmedComments(db), now())
    }
  })()
}

/** 글을 열 때 읽은 네이버 닉네임을 저장한다. 바뀌었으면 true */
export function setNaverNick(db: DB, blogId: string, nick: string): boolean {
  const clean = nick.replace(/\s+/g, ' ').trim().slice(0, 40)
  if (!clean) return false
  const info = db
    .prepare(`UPDATE neighbors SET naver_nick = ? WHERE blog_id = ? AND COALESCE(naver_nick, '') != ?`)
    .run(clean, blogId, clean)
  return info.changes > 0
}

// ───────── 서로이웃 후보함 (docs/DECISIONS.md "서로이웃 후보함과 신청 도우미") ─────────

export interface BuddyCandidateInput {
  blogId: string
  name?: string
  source?: BuddyCandidateSource
  sampleComment?: string
  samplePostTitle?: string
}

interface BuddyCandidateRow {
  blog_id: string
  name: string
  source: BuddyCandidateSource
  status: BuddyCandidateStatus
  note: string
  sample_comment: string
  sample_post_title: string
  discovered_at: string
  requested_at: string | null
  updated_at: string
}

function toBuddyCandidate(r: BuddyCandidateRow): BuddyCandidateEntry {
  return {
    blogId: r.blog_id,
    name: r.name,
    source: r.source,
    status: r.status,
    note: r.note,
    sampleComment: r.sample_comment,
    samplePostTitle: r.sample_post_title,
    discoveredAt: r.discovered_at,
    requestedAt: r.requested_at,
    updatedAt: r.updated_at
  }
}

/**
 * 후보를 넣는다. 내 블로그와 이미 이웃인 블로그는 건너뛴다.
 * 이미 있는 후보는 상태와 출처를 건드리지 않고, 이름이 비어 있을 때만 채운다.
 * 댓글 발췌가 새로 들어오면 최신 댓글로 갱신해 AI·엉뚱한 댓글을 걸러 볼 수 있게 한다.
 * 새로 들어간 수를 돌려준다.
 */
export function upsertBuddyCandidates(db: DB, items: BuddyCandidateInput[], myBlogId: string | null): number {
  const mine = myBlogId ?? ''
  const isNeighbor = db.prepare(`SELECT 1 FROM neighbors WHERE blog_id = ?`)
  const isNaver = db.prepare(`SELECT 1 FROM naver_buddies WHERE blog_id = ?`)
  const exists = db.prepare(`SELECT 1 FROM buddy_candidates WHERE blog_id = ?`)
  const insert = db.prepare(
    `INSERT INTO buddy_candidates (blog_id, name, source, status, sample_comment, sample_post_title, discovered_at, updated_at)
     VALUES (?, ?, ?, 'pending', ?, ?, ?, ?)
     ON CONFLICT(blog_id) DO UPDATE SET
       name = CASE WHEN buddy_candidates.name = '' AND excluded.name != '' THEN excluded.name ELSE buddy_candidates.name END,
       sample_comment = CASE WHEN excluded.sample_comment != '' THEN excluded.sample_comment ELSE buddy_candidates.sample_comment END,
       sample_post_title = CASE
         WHEN excluded.sample_comment != '' AND excluded.sample_post_title != '' THEN excluded.sample_post_title
         WHEN buddy_candidates.sample_post_title = '' AND excluded.sample_post_title != '' THEN excluded.sample_post_title
         ELSE buddy_candidates.sample_post_title END,
       updated_at = excluded.updated_at`
  )
  const t = now()
  let added = 0
  db.transaction(() => {
    for (const item of items) {
      const blogId = item.blogId.trim().toLowerCase()
      if (!blogId || blogId === mine || isNeighbor.get(blogId) || isNaver.get(blogId)) continue
      if (!exists.get(blogId)) added++
      insert.run(
        blogId,
        (item.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
        item.source ?? 'manual',
        (item.sampleComment ?? '').replace(/\s+/g, ' ').trim().slice(0, 300),
        (item.samplePostTitle ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
        t,
        t
      )
    }
  })()
  return added
}

/** 이웃이 된 후보는 목록에서 뺀다. 정렬: 대기 → 신청함 → 불가·제외 */
export function listBuddyCandidates(db: DB): BuddyCandidateEntry[] {
  const rows = db
    .prepare(
      `SELECT blog_id, name, source, status, note, sample_comment, sample_post_title, discovered_at, requested_at, updated_at
       FROM buddy_candidates
       WHERE blog_id NOT IN (SELECT blog_id FROM neighbors)
         AND blog_id NOT IN (SELECT blog_id FROM naver_buddies)
       ORDER BY CASE status
         WHEN 'pending' THEN 0
         WHEN 'requested' THEN 1
         WHEN 'unavailable' THEN 2
         WHEN 'dismissed' THEN 3
         ELSE 4 END,
         discovered_at DESC, blog_id ASC`
    )
    .all() as BuddyCandidateRow[]
  return rows.map(toBuddyCandidate)
}

/** 상태별 후보 수만 빠르게 센다 (수천 명이어도 전체 행을 읽지 않는다) */
export function buddyCandidateCounts(db: DB): BuddyCandidateCounts {
  const rows = db
    .prepare(
      `SELECT status, COUNT(*) AS cnt
       FROM buddy_candidates
       WHERE blog_id NOT IN (SELECT blog_id FROM neighbors)
         AND blog_id NOT IN (SELECT blog_id FROM naver_buddies)
       GROUP BY status`
    )
    .all() as { status: BuddyCandidateStatus; cnt: number }[]
  const counts: BuddyCandidateCounts = { pending: 0, requested: 0, excluded: 0 }
  for (const r of rows) {
    if (r.status === 'pending') counts.pending += r.cnt
    else if (r.status === 'requested') counts.requested += r.cnt
    else counts.excluded += r.cnt
  }
  return counts
}

/** 연속 서이추 시작용: 대기 후보의 blog_id만 가볍게 뽑는다 */
export function listPendingBuddyIds(db: DB): string[] {
  const rows = db
    .prepare(
      `SELECT blog_id
       FROM buddy_candidates
       WHERE status = 'pending'
         AND blog_id NOT IN (SELECT blog_id FROM neighbors)
         AND blog_id NOT IN (SELECT blog_id FROM naver_buddies)
       ORDER BY discovered_at DESC, blog_id ASC`
    )
    .all() as { blog_id: string }[]
  return rows.map((r) => r.blog_id)
}

/**
 * 서이추 후보함 페이징 조회 (2027-01-02).
 * 후보가 수천 명 쌓여도 한 번에 pageSize(기본 50)명만 읽어 렌더링 버벅임을 막는다.
 */
export function listBuddyCandidatesPage(db: DB, q: BuddyCandidatePageQuery): BuddyCandidatePage {
  const pageSize = Math.min(200, Math.max(10, Math.floor(q.pageSize ?? 50)))
  const counts = buddyCandidateCounts(db)

  const where: string[] = [
    `blog_id NOT IN (SELECT blog_id FROM neighbors)`,
    `blog_id NOT IN (SELECT blog_id FROM naver_buddies)`
  ]
  const params: unknown[] = []

  if (q.filter === 'pending') where.push(`status = 'pending'`)
  else if (q.filter === 'requested') where.push(`status = 'requested'`)
  else where.push(`status IN ('unavailable', 'dismissed')`)

  if (q.onlyWithComment) where.push(`sample_comment != ''`)

  const keyword = (q.query ?? '').trim().toLowerCase()
  if (keyword) {
    const like = `%${keyword}%`
    where.push(`(LOWER(blog_id) LIKE ? OR LOWER(name) LIKE ? OR LOWER(sample_comment) LIKE ? OR LOWER(sample_post_title) LIKE ?)`)
    params.push(like, like, like, like)
  }

  const whereSql = where.join(' AND ')
  const total = (db.prepare(`SELECT COUNT(*) AS cnt FROM buddy_candidates WHERE ${whereSql}`).get(...params) as { cnt: number }).cnt
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const page = Math.min(totalPages, Math.max(1, Math.floor(q.page || 1)))
  const offset = (page - 1) * pageSize
  const orderSql =
    q.filter === 'requested'
      ? `COALESCE(requested_at, updated_at) DESC, blog_id ASC`
      : q.filter === 'excluded'
        ? `updated_at DESC, blog_id ASC`
        : `discovered_at DESC, blog_id ASC`

  const rows = db
    .prepare(
      `SELECT blog_id, name, source, status, note, sample_comment, sample_post_title, discovered_at, requested_at, updated_at
       FROM buddy_candidates
       WHERE ${whereSql}
       ORDER BY ${orderSql}
       LIMIT ? OFFSET ?`
    )
    .all(...params, pageSize, offset) as BuddyCandidateRow[]

  return {
    items: rows.map(toBuddyCandidate),
    total,
    page,
    pageSize,
    counts
  }
}

export function getBuddyCandidate(db: DB, blogId: string): BuddyCandidateEntry | null {
  const row = db.prepare(`SELECT * FROM buddy_candidates WHERE blog_id = ?`).get(blogId) as
    | BuddyCandidateRow
    | undefined
  return row ? toBuddyCandidate(row) : null
}

export function updateBuddyCandidateStatus(
  db: DB,
  blogId: string,
  status: BuddyCandidateStatus,
  note?: string
): void {
  const t = now()
  db.prepare(
    `UPDATE buddy_candidates
     SET status = ?,
         note = COALESCE(?, note),
         requested_at = CASE WHEN ? = 'requested' THEN COALESCE(requested_at, ?) ELSE requested_at END,
         updated_at = ?
     WHERE blog_id = ?`
  ).run(status, note ?? null, status, t, t, blogId)
}

export function deleteBuddyCandidate(db: DB, blogId: string): void {
  db.prepare(`DELETE FROM buddy_candidates WHERE blog_id = ?`).run(blogId)
}

/** 이웃 명단·내 네이버 이웃 제외 명단에 들어간 블로그는 후보에서 지운다 */
export function pruneNeighborCandidates(db: DB): number {
  return db
    .prepare(
      `DELETE FROM buddy_candidates
       WHERE blog_id IN (SELECT blog_id FROM neighbors)
          OR blog_id IN (SELECT blog_id FROM naver_buddies)`
    )
    .run().changes
}

// ───────── 내 네이버 이웃 제외 명단 (naver_buddies) ─────────

export function isNaverBuddy(db: DB, blogId: string): boolean {
  const id = blogId.trim().toLowerCase()
  if (!id) return false
  return db.prepare(`SELECT 1 FROM naver_buddies WHERE blog_id = ?`).get(id) !== undefined
}

export function naverBuddySyncStats(db: DB): { count: number; syncedAt: string | null } {
  const row = db
    .prepare(`SELECT COUNT(*) AS count, MAX(synced_at) AS syncedAt FROM naver_buddies`)
    .get() as { count: number; syncedAt: string | null }
  return { count: row.count, syncedAt: row.syncedAt ?? null }
}

/** 동기화 도중 읽은 쪽이나 "이미 추가한 이웃"을 저장하고 후보함에서 바로 뺀다 */
export function upsertNaverBuddies(
  db: DB,
  items: { blogId: string; relation?: string }[]
): { saved: number; pruned: number } {
  const t = now()
  const stmt = db.prepare(
    `INSERT INTO naver_buddies (blog_id, relation, synced_at)
     VALUES (?, ?, ?)
     ON CONFLICT(blog_id) DO UPDATE SET
       relation = CASE WHEN excluded.relation != '' THEN excluded.relation ELSE naver_buddies.relation END,
       synced_at = excluded.synced_at`
  )
  let saved = 0
  let pruned = 0
  db.transaction(() => {
    for (const item of items) {
      const id = item.blogId.trim().toLowerCase()
      if (!id) continue
      stmt.run(id, (item.relation ?? '').trim().slice(0, 20), t)
      saved++
    }
    pruned = pruneNeighborCandidates(db)
  })()
  return { saved, pruned }
}

/** 전체 동기화가 끝까지 완료됐을 때 목록을 최신 상태로 갈아 끼우고 후보함에서 뺀다 */
export function replaceNaverBuddies(
  db: DB,
  items: { blogId: string; relation?: string }[]
): { saved: number; pruned: number } {
  const t = now()
  const stmt = db.prepare(`INSERT OR REPLACE INTO naver_buddies (blog_id, relation, synced_at) VALUES (?, ?, ?)`)
  let saved = 0
  let pruned = 0
  db.transaction(() => {
    db.prepare(`DELETE FROM naver_buddies`).run()
    for (const item of items) {
      const id = item.blogId.trim().toLowerCase()
      if (!id) continue
      stmt.run(id, (item.relation ?? '').trim().slice(0, 20), t)
      saved++
    }
    pruned = pruneNeighborCandidates(db)
  })()
  return { saved, pruned }
}

/**
 * 예전에 답방 확인으로 읽어 둔 visitor_comments 중 비이웃을 후보로 채운다.
 * 추가 네이버 요청은 없다 (로컬 DB만 읽는다).
 */
export function backfillBuddyCandidatesFromVisitors(db: DB, myBlogId: string | null): number {
  const mine = myBlogId ?? ''
  const rows = db
    .prepare(
      `SELECT v.blog_id AS blogId, v.nick AS name, v.text AS sampleComment, v.post_title AS samplePostTitle
       FROM visitor_comments v
       JOIN (
         SELECT blog_id, MAX(commented_at) AS last_at FROM visitor_comments GROUP BY blog_id
       ) latest ON latest.blog_id = v.blog_id AND latest.last_at = v.commented_at
       WHERE v.blog_id != ?
       GROUP BY v.blog_id`
    )
    .all(mine) as { blogId: string; name: string; sampleComment: string; samplePostTitle: string }[]
  return upsertBuddyCandidates(
    db,
    rows.map((r) => ({
      blogId: r.blogId,
      name: r.name,
      source: 'visitor' as const,
      sampleComment: r.sampleComment,
      samplePostTitle: r.samplePostTitle
    })),
    myBlogId
  )
}

/** 짧은 이름으로도 부를 수 있게 둔 별칭 (시작 시 채우기) */
export const backfillBuddyCandidates = backfillBuddyCandidatesFromVisitors

// ───────── 답방: 내 글에 달린 댓글 ─────────

export function upsertVisitorComments(db: DB, rows: (VisitorComment & { postTitle: string })[]): number {
  const ins = db.prepare(
    `INSERT INTO visitor_comments (comment_no, log_no, post_title, blog_id, nick, commented_at, text, found_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(comment_no) DO UPDATE SET nick = excluded.nick, text = excluded.text,
       post_title = CASE WHEN excluded.post_title != '' THEN excluded.post_title ELSE visitor_comments.post_title END`
  )
  const exists = db.prepare(`SELECT 1 FROM visitor_comments WHERE comment_no = ?`)
  let added = 0
  db.transaction(() => {
    for (const r of rows) {
      if (!exists.get(r.commentNo)) added++
      ins.run(r.commentNo, r.logNo, r.postTitle, r.blogId, r.nick, r.at, r.text, now())
    }
  })()
  return added
}

export function visitorCommentsForPost(db: DB, logNo: string): VisitorComment[] {
  return db
    .prepare(
      `SELECT comment_no AS commentNo, log_no AS logNo, blog_id AS blogId, nick, commented_at AS at, text
       FROM visitor_comments WHERE log_no = ? ORDER BY commented_at ASC`
    )
    .all(logNo) as VisitorComment[]
}

/** 내 글에 공감(하트)을 누른 블로거를 저장한다. 이미 알고 있던 공감의 found_at은 유지한다 */
export function upsertVisitorLikes(
  db: DB,
  logNo: string,
  postTitle: string,
  likes: { blogId: string; nick: string }[]
): number {
  const ins = db.prepare(
    `INSERT INTO visitor_likes (log_no, blog_id, post_title, nick, found_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(log_no, blog_id) DO UPDATE SET
       nick = CASE WHEN excluded.nick != '' THEN excluded.nick ELSE visitor_likes.nick END,
       post_title = CASE WHEN excluded.post_title != '' THEN excluded.post_title ELSE visitor_likes.post_title END`
  )
  const exists = db.prepare(`SELECT 1 FROM visitor_likes WHERE log_no = ? AND blog_id = ?`)
  const baseMs = Date.now()
  let added = 0
  db.transaction(() => {
    likes.forEach((l, i) => {
      const id = l.blogId.trim().toLowerCase()
      if (!id) return
      if (!exists.get(logNo, id)) added++
      // 네이버 목록은 최근 공감한 사람이 위쪽이므로 순서를 미세하게 보존한다
      const foundAt = new Date(baseMs - i * 1000).toISOString()
      ins.run(logNo, id, postTitle, l.nick.trim().slice(0, 40), foundAt)
    })
  })()
  return added
}

/** 내가 다른 블로그 글에 직접 공감 버튼을 눌렀을 때 기록한다 (공감 답방 완료 판단용) */
export function recordMyLike(db: DB, blogId: string, logNo: string, liked: boolean): void {
  const id = blogId.trim().toLowerCase()
  if (!id) return
  if (liked) {
    db.prepare(`INSERT INTO my_likes (blog_id, log_no, liked_at) VALUES (?, ?, ?)`).run(id, logNo, now())
    return
  }
  // 공감을 바로 취소한 경우 오늘 같은 글에 남긴 기록만 지운다
  const todayStart = new Date()
  todayStart.setHours(0, 0, 0, 0)
  db.prepare(`DELETE FROM my_likes WHERE blog_id = ? AND log_no = ? AND liked_at >= ?`).run(
    id,
    logNo,
    todayStart.toISOString()
  )
}

/** 답방 판단에 쓰는 재료: 최근 댓글·공감을 남긴 사람들과, 내가 남긴 댓글·공감 시각 */
export function returnVisitInputs(db: DB, sinceIso: string): {
  visitors: (VisitorComment & { postTitle: string })[]
  myComments: { blogId: string; at: string }[]
  visitorLikes: VisitorLike[]
  myLikes: { blogId: string; at: string }[]
} {
  const visitors = db
    .prepare(
      `SELECT comment_no AS commentNo, log_no AS logNo, post_title AS postTitle, blog_id AS blogId, nick, commented_at AS at, '' AS text
       FROM visitor_comments WHERE commented_at >= ?`
    )
    .all(sinceIso) as (VisitorComment & { postTitle: string })[]
  // 등록 버튼을 누른 것만으로는 답방 완료가 아니다. 댓글 목록에서 확인된 것만 센다.
  const myComments = db
    .prepare(`SELECT blog_id AS blogId, at FROM ${MY_COMMENTS} WHERE at >= ?`)
    .all(sinceIso) as { blogId: string; at: string }[]
  const visitorLikes = db
    .prepare(
      `SELECT log_no AS logNo, blog_id AS blogId, post_title AS postTitle, nick, found_at AS at
       FROM visitor_likes WHERE found_at >= ?`
    )
    .all(sinceIso) as VisitorLike[]
  const myLikes = db
    .prepare(`SELECT blog_id AS blogId, liked_at AS at FROM my_likes WHERE liked_at >= ?`)
    .all(sinceIso) as { blogId: string; at: string }[]
  return { visitors, myComments, visitorLikes, myLikes }
}
