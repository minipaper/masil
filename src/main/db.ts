import { join } from 'node:path'
import Database from 'better-sqlite3'
import { app } from 'electron'

export type DB = Database.Database

/**
 * 스키마 마이그레이션. 배열 순서 = PRAGMA user_version.
 * 이미 배포된 항목은 고치지 말고 뒤에 새 항목을 추가한다.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE neighbors (
    id              INTEGER PRIMARY KEY,
    blog_id         TEXT NOT NULL UNIQUE,
    nickname        TEXT NOT NULL,
    blog_title      TEXT,
    honorific       TEXT NOT NULL DEFAULT '',
    speech          TEXT NOT NULL DEFAULT 'polite' CHECK (speech IN ('polite','casual')),
    closeness       INTEGER NOT NULL DEFAULT 2 CHECK (closeness BETWEEN 1 AND 3),
    memo            TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL,
    last_checked_at TEXT,
    last_attempt_at TEXT,
    fail_count      INTEGER NOT NULL DEFAULT 0,
    etag            TEXT,
    last_modified   TEXT
  );

  CREATE TABLE posts (
    id            INTEGER PRIMARY KEY,
    neighbor_id   INTEGER NOT NULL REFERENCES neighbors(id) ON DELETE CASCADE,
    log_no        TEXT NOT NULL,
    title         TEXT NOT NULL,
    url           TEXT NOT NULL,
    category      TEXT,
    tags          TEXT NOT NULL DEFAULT '[]',
    excerpt       TEXT NOT NULL DEFAULT '',
    published_at  TEXT NOT NULL,
    discovered_at TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','read','commented','skipped','old')),
    liked         INTEGER NOT NULL DEFAULT 0,
    opened_at     TEXT,
    acted_at      TEXT,
    UNIQUE (neighbor_id, log_no)
  );
  CREATE INDEX posts_status ON posts(status, published_at);

  -- AI 초안. batch_id = 한 번 생성할 때 나온 초안 묶음.
  -- 이웃이 아닌 글에서도 쓸 수 있도록 posts 행이 아니라 blog_id/log_no로 묶는다.
  CREATE TABLE drafts (
    id         INTEGER PRIMARY KEY,
    blog_id    TEXT NOT NULL,
    log_no     TEXT NOT NULL,
    batch_id   TEXT NOT NULL,
    tone       TEXT NOT NULL,
    text       TEXT NOT NULL,
    model      TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX drafts_post ON drafts(blog_id, log_no, created_at);

  -- 내가 등록한 댓글 최종본 (M2). 이웃을 지웠다 다시 등록해도 기록이 이어지도록 blog_id로 묶는다.
  CREATE TABLE comments (
    id           INTEGER PRIMARY KEY,
    blog_id      TEXT NOT NULL,
    log_no       TEXT NOT NULL,
    post_title   TEXT NOT NULL DEFAULT '',
    text         TEXT NOT NULL,
    draft_text   TEXT,
    draft_tone   TEXT,
    is_secret    INTEGER NOT NULL DEFAULT 0,
    status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','failed')),
    clicked_at   TEXT NOT NULL,
    confirmed_at TEXT
  );
  CREATE INDEX comments_blog ON comments(blog_id, clicked_at);

  -- 내 댓글 스타일 가이드 (M3). 한 번에 active는 하나.
  CREATE TABLE style_guides (
    id             INTEGER PRIMARY KEY,
    content        TEXT NOT NULL,
    source         TEXT NOT NULL CHECK (source IN ('manual','ai')),
    status         TEXT NOT NULL CHECK (status IN ('active','proposed','rejected','archived')),
    based_on_count INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT NOT NULL
  );

  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 2: 네이버 닉네임(글을 열 때 읽음)과 "이름을 직접 고쳤는지" (2026-11-17)
  `
  ALTER TABLE neighbors ADD COLUMN naver_nick TEXT;
  ALTER TABLE neighbors ADD COLUMN nickname_custom INTEGER NOT NULL DEFAULT 0;
  -- 이미 블로그 제목과 다른 이름으로 바꿔 둔 이웃은 직접 고친 것으로 본다
  UPDATE neighbors SET nickname_custom = 1 WHERE nickname != COALESCE(blog_title, '') AND nickname != blog_id;
  `,
  // 3: 내 글에 달린 댓글 (답방). 답방 확인이나 내 글을 열었을 때 웹뷰에서 읽는다 (2026-11-17)
  `
  CREATE TABLE visitor_comments (
    comment_no   TEXT PRIMARY KEY,
    log_no       TEXT NOT NULL,
    post_title   TEXT NOT NULL DEFAULT '',
    blog_id      TEXT NOT NULL,
    nick         TEXT NOT NULL DEFAULT '',
    commented_at TEXT NOT NULL,
    text         TEXT NOT NULL DEFAULT '',
    found_at     TEXT NOT NULL
  );
  CREATE INDEX visitor_comments_blog ON visitor_comments(blog_id, commented_at);
  CREATE INDEX visitor_comments_post ON visitor_comments(log_no);
  `,
  // 4: 다른 블로그의 댓글 목록에서 알아본 내 댓글 (2026-12-24).
  // 앱의 등록 감지를 거치지 않은 댓글(휴대폰 등)도 "다녀옴"으로 치려고 시각만 적는다. 내용은 저장하지 않는다.
  `
  CREATE TABLE my_visits (
    comment_no   TEXT PRIMARY KEY,
    blog_id      TEXT NOT NULL,
    log_no       TEXT NOT NULL,
    commented_at TEXT NOT NULL
  );
  CREATE INDEX my_visits_blog ON my_visits(blog_id, commented_at);
  `,
  // 5: 서로이웃 후보함 (2026-12-28). 추가 네이버 요청 없이 이미 읽은 댓글·링크에서만 모은다.
  `
  CREATE TABLE buddy_candidates (
    blog_id           TEXT PRIMARY KEY,
    name              TEXT NOT NULL DEFAULT '',
    source            TEXT NOT NULL,
    status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','requested','unavailable','dismissed')),
    note              TEXT NOT NULL DEFAULT '',
    sample_comment    TEXT NOT NULL DEFAULT '',
    sample_post_title TEXT NOT NULL DEFAULT '',
    discovered_at     TEXT NOT NULL,
    requested_at      TEXT,
    updated_at        TEXT NOT NULL
  );
  CREATE INDEX buddy_candidates_status ON buddy_candidates(status, discovered_at);
  `,
  // 6: 내 네이버 이웃 제외 명단 (2026-12-28). 출석부(RSS)에 넣지 않고 서이추 후보에서만 빼기 위한 목록.
  `
  CREATE TABLE naver_buddies (
    blog_id   TEXT PRIMARY KEY,
    relation  TEXT NOT NULL DEFAULT '',
    synced_at TEXT NOT NULL
  );
  `,
  // 7: 내 글에 공감(하트)만 누른 분과 내가 다른 블로그에 누른 공감 기록 (2026-12-31)
  `
  CREATE TABLE visitor_likes (
    log_no     TEXT NOT NULL,
    blog_id    TEXT NOT NULL,
    post_title TEXT NOT NULL DEFAULT '',
    nick       TEXT NOT NULL DEFAULT '',
    found_at   TEXT NOT NULL,
    PRIMARY KEY (log_no, blog_id)
  );
  CREATE INDEX visitor_likes_blog ON visitor_likes(blog_id, found_at);
  CREATE INDEX visitor_likes_found ON visitor_likes(found_at);

  CREATE TABLE my_likes (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    blog_id  TEXT NOT NULL,
    log_no   TEXT NOT NULL DEFAULT '',
    liked_at TEXT NOT NULL
  );
  CREATE INDEX my_likes_blog ON my_likes(blog_id, liked_at);
  `
]

let db: DB | null = null

export function dbPath(): string {
  return join(app.getPath('userData'), 'masil.sqlite')
}

export function openDb(file = dbPath()): DB {
  const conn = new Database(file)
  conn.pragma('journal_mode = WAL')
  conn.pragma('foreign_keys = ON')
  migrate(conn)
  return conn
}

export function migrate(conn: DB): void {
  const current = conn.pragma('user_version', { simple: true }) as number
  for (let v = current; v < MIGRATIONS.length; v++) {
    conn.transaction(() => {
      conn.exec(MIGRATIONS[v]!)
      conn.pragma(`user_version = ${v + 1}`)
    })()
  }
}

export function getDb(): DB {
  if (!db) db = openDb()
  return db
}

export function closeDb(): void {
  db?.close()
  db = null
}
