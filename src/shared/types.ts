/** main, preload, renderer가 함께 쓰는 데이터 타입 */

/**
 * 글 상태. (docs/DECISIONS.md "글 상태")
 * - old: 이웃을 처음 등록할 때 RSS에 이미 있던 글. 목록에 보이지 않는다.
 */
export type PostStatus = 'new' | 'read' | 'commented' | 'skipped' | 'old'

export type Speech = 'polite' | 'casual'
export type Closeness = 1 | 2 | 3

export interface Neighbor {
  id: number
  blogId: string
  /** 표시 이름. 기본값은 블로그 제목 */
  nickname: string
  blogTitle: string | null
  /** 네이버 닉네임. 그 이웃의 글을 웹뷰로 열 때 읽는다 */
  naverNick: string | null
  /** nickname을 사용자가 직접 고쳤는지 */
  nicknameCustom: boolean
  /** 보여 줄 이름 (호칭 제외): 고친 이름 → 네이버 닉네임 → 블로그 제목 */
  name: string
  /** 초안에서 부를 호칭 (예: "봄비님") */
  honorific: string
  speech: Speech
  closeness: Closeness
  memo: string
  createdAt: string
  lastCheckedAt: string | null
  failCount: number
  /** 이 이웃 블로그에 마지막으로 댓글을 남긴 시각 (등록이 확인된 것) */
  lastCommentAt: string | null
}

export type NeighborPatch = Partial<Pick<Neighbor, 'nickname' | 'honorific' | 'speech' | 'closeness' | 'memo'>>

export interface Post {
  id: number
  neighborId: number
  blogId: string
  neighborName: string
  logNo: string
  title: string
  url: string
  category: string | null
  tags: string[]
  excerpt: string
  publishedAt: string
  discoveredAt: string
  status: PostStatus
  liked: boolean
  openedAt: string | null
  actedAt: string | null
}

export interface QuietHours {
  enabled: boolean
  /** "HH:MM" */
  start: string
  end: string
}

export interface ToneSpec {
  name: string
  description: string
}

export interface AiSettings {
  /** OpenAI 호환 API 주소 (예: https://api.openai.com/v1) */
  baseUrl: string
  model: string
  /** 글이 열리면 초안 자동 생성 */
  autoGenerate: boolean
  /** 본문 이미지도 AI에 보내기 (비전 모델 전용, 최대 4장) */
  sendImages: boolean
  tones: ToneSpec[]
  /** 프롬프트에 넣는 예시 개수 */
  examples: { recent: number; neighbor: number; pairs: number }
}

/** 서로이웃 후보함 (docs/DECISIONS.md "서로이웃 후보함과 신청 도우미") */
export type BuddyCandidateStatus = 'pending' | 'requested' | 'unavailable' | 'dismissed'
export type BuddyCandidateSource = 'visitor' | 'post-comment' | 'browse' | 'manual'

export interface BuddyGroup {
  id: string
  name: string
}

export interface BuddyAddSettings {
  /** 신청 멘트 (최대 400자) */
  inviteMessage: string
  /** 신청 화면에서 고를 이웃 그룹 */
  groupId: string
  groupName: string
  /** 신청 화면을 열 때 읽어 둔 그룹 목록 */
  knownGroups: BuddyGroup[]
  /** 웹뷰에서 보고 있는 화면의 블로그 링크를 후보로 담기 */
  autoCollectBrowse: boolean
}

export interface BuddyCandidateEntry {
  blogId: string
  name: string
  source: BuddyCandidateSource
  status: BuddyCandidateStatus
  note: string
  /** 후보가 남긴 댓글 발췌 (AI·엉뚱한 댓글 거르기용, 로컬 전용) */
  sampleComment: string
  /** 그 댓글이 달렸던 글 제목 */
  samplePostTitle: string
  discoveredAt: string
  requestedAt: string | null
  updatedAt: string
}

export type WebviewMode = 'mobile' | 'pc'

export interface Settings {
  checkIntervalMinutes: number
  /** 오늘 이미 새 글을 확인한 이웃은 당일 자동 확인에서 건너뛴다 (기본: true) */
  checkOncePerDay: boolean
  quietHours: QuietHours
  launchAtLogin: boolean
  myBlogId: string | null
  paneWidths: { left: number; right: number }
  rightCollapsed: boolean
  /** 답방 확인에서 여는 내 최신 글 수 */
  replyCheckPosts: number
  /** 가운데 블로그 웹뷰 모드 (기본: mobile — 가볍고 가운데 패널 폭에 맞음) */
  webviewMode: WebviewMode
  ai: AiSettings
  /** 서로이웃 신청 도우미 */
  buddyAdd: BuddyAddSettings
  /** API 키 저장 여부 (키 자체는 renderer로 보내지 않는다) */
  hasApiKey: boolean
}

/** 지금 웹뷰에 열린 글 */
export interface CurrentPost {
  blogId: string
  logNo: string
  title: string
  url: string
  /** 출석부에 있는 글이면 그 id */
  postId: number | null
  neighborId: number | null
  liked: boolean
}

export interface DraftItem {
  id: number
  tone: string
  text: string
}

export interface DraftsState {
  blogId: string
  logNo: string
  status: 'idle' | 'loading' | 'ready' | 'error'
  drafts: DraftItem[]
  error: string | null
  /** 설정이 덜 되어 생성하지 못함 */
  needsSetup: boolean
  /** 쓰는 중일 때의 실제 단계 (status가 loading일 때만) */
  progress?: DraftProgress | null
  /** 방금 쓴 초안에 걸린 시간. 저장해 둔 초안을 다시 열면 없음 */
  elapsedMs?: number | null
}

/**
 * 초안을 쓰는 단계 (응답을 스트리밍으로 받아 실제 진행을 안다)
 * - reading: 요청을 보내고 첫 글자를 기다리는 중 (모델이 본문을 읽는 시간, 처음엔 모델 불러오기 포함)
 * - writing: 글자가 오는 중. current는 지금 쓰는 초안 번호(1부터)
 * - retrying: 상투적 표현이 걸려 다시 쓰는 중
 */
export interface DraftProgress {
  phase: 'reading' | 'writing' | 'retrying'
  /** 생성을 시작한 시각 (epoch ms) */
  startedAt: number
  current: number
  total: number
}

export interface CommentRecord {
  id: number
  blogId: string
  logNo: string
  postTitle: string
  text: string
  draftText: string | null
  draftTone: string | null
  isSecret: boolean
  status: 'pending' | 'confirmed' | 'failed'
  clickedAt: string
  confirmedAt: string | null
}

export interface CheckStatus {
  running: boolean
  lastCheckedAt: string | null
  nextCheckAt: string | null
  /** 진행 중일 때 "3/12" 같은 진행도 */
  progress: { done: number; total: number } | null
  lastError: string | null
}

export interface NaverViewState {
  visible: boolean
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  loggedIn: boolean
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export type AddNeighborResult =
  | { ok: true; neighbor: Neighbor }
  | { ok: false; reason: 'invalid' | 'duplicate' | 'not-found' | 'network' | 'self'; message: string }

/** 이웃 가져오기: 웹뷰 화면에서 읽은 이웃 후보 */
export interface BuddyScan {
  candidates: { blogId: string; name: string; registered: boolean }[]
  /** 이웃 목록 영역을 찾았는지 (못 찾으면 화면 전체의 블로그 링크) */
  inList: boolean
  url: string
}

export interface ImportProgress {
  running: boolean
  done: number
  total: number
  added: number
  /** 이미 등록된 이웃 */
  skipped: number
  /** 블로그를 찾지 못했거나 연결에 실패한 ID */
  failed: string[]
}

export type UpdateStatus =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'none' }
  | { kind: 'downloading'; version: string }
  | { kind: 'ready'; version: string }
  | { kind: 'error'; message: string }
  /** 개발 실행: 업데이트를 확인하지 않는다 */
  | { kind: 'dev' }

/** 설정 화면 "보내 보기" 결과 */
export interface AiTestResult {
  ok: boolean
  message: string
  /** 모델의 답 */
  reply: string
  ms: number
  /** 실패했을 때 서버가 보낸 오류 내용 */
  detail: string | null
}

/** 설정 화면 모델 목록 (서버의 GET /models) */
export interface AiModelsResult {
  ok: boolean
  /** 모델 이름 (이름순) */
  models: string[]
  /** 실패했을 때 알릴 문장 */
  message: string | null
}

// ───────── 답방 (docs/DECISIONS.md "답방") ─────────

export interface VisitScanStatus {
  running: boolean
  /** "지금 확인"이 아니라 RSS 확인 뒤에 저절로 도는 중 */
  automatic: boolean
  /** 연 글 수 / 열 글 수 */
  done: number
  total: number
  /** 이번에 새로 찾은 댓글 수 */
  found: number
  /** 이번에 읽지 못한 글 수 (자동 확인의 실패 안내에 쓴다) */
  failed: number
  lastAt: string | null
  /** 안내나 오류 (예: 내 블로그에 글이 없어요) */
  message: string | null
  /** 글을 읽지 못했거나 댓글을 하나도 못 알아봤을 때의 진단 (JSON). "진단 정보 복사"로 보낸다 */
  diag?: string | null
}

export interface ReturnVisitItem {
  blogId: string
  nick: string
  lastAt: string
  logNo: string
  postTitle: string
  /** 묶음의 기준이 된 내 글 (이 사람이 반응한 내 글 중 가장 최근 글) */
  groupLogNo: string
  groupTitle: string
  /** 댓글 수 (공감만 누른 경우 0) */
  count: number
  /** 공감한 내 글 수 */
  likeCount: number
  /** 댓글 / 공감만 / 둘 다 */
  kind: 'comment' | 'like' | 'both'
  /** 답방 완료한 시각 (댓글은 댓글로, 공감만은 공감 또는 댓글로 완료). 아직이면 null */
  visitedAt: string | null
  /** 이웃 명단에 있으면 그 이웃 */
  neighborId: number | null
  name: string
}

/** 내 글에 달린 댓글과 그 답글 초안 */
export interface ReplyItem {
  commentNo: string
  blogId: string
  nick: string
  text: string
  at: string
  status: 'idle' | 'loading' | 'ready' | 'error'
  drafts: { tone: string; text: string }[]
  error: string | null
}

export interface RepliesState {
  logNo: string
  title: string
  items: ReplyItem[]
  /** 댓글 영역이 아직 펼쳐지지 않아 읽지 못했다 */
  needsOpen: boolean
}

// ───────── 서로이웃 신청 도우미 ─────────

export type BuddyRunMode = 'idle' | 'single' | 'continuous'
export type BuddyFillStatus =
  | 'idle'
  | 'opening'
  | 'filling'
  | 'filled'
  | 'alert'
  | 'completed'
  | 'unavailable'
  | 'error'

export type BuddyCandidateFilter = 'pending' | 'requested' | 'excluded'

export interface BuddyCandidateCounts {
  pending: number
  requested: number
  excluded: number
}

export interface BuddyCandidatePageQuery {
  filter: BuddyCandidateFilter
  query?: string
  onlyWithComment?: boolean
  page: number
  pageSize?: number
}

export interface BuddyCandidatePage {
  items: BuddyCandidateEntry[]
  total: number
  page: number
  pageSize: number
  counts: BuddyCandidateCounts
}

/** 내 네이버 이웃 제외 명단 동기화 상태 */
export interface BuddySyncState {
  running: boolean
  page: number
  totalPages: number | null
  collected: number
  /** DB에 저장된 내 네이버 이웃 수 (후보 제외용) */
  savedCount: number
  syncedAt: string | null
  message: string | null
}

/** 신청 도우미의 지금 상태 (renderer 안내 배너) */
export interface BuddyAddState {
  running: boolean
  mode: BuddyRunMode
  currentBlogId: string | null
  targetName: string
  /** 현재 후보가 남겼던 댓글 발췌 (없으면 빈 문자열) */
  sampleComment: string
  samplePostTitle: string
  status: BuddyFillStatus
  message: string | null
  /** 네이버가 띄운 오류·제한 안내 (#_alertLayer) */
  alert: string | null
  pendingCount: number
  /** 연속 모드에서 지금 위치 (1부터) */
  position: { index: number; total: number } | null
  groups: BuddyGroup[]
  sync: BuddySyncState
}
