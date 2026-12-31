import type { BuddyGroup } from './types'
import type { VisitorComment } from './visitors'

/** 네이버 웹뷰 preload(PostView 프레임) ↔ main 사이 메시지 */
export const NAVER_FRAME = {
  /** frame → main: 글 내용 추출 완료 (PostContent) */
  post: 'naverframe:post',
  /** main → frame: 입력칸 채우기 (FillRequest) */
  fill: 'naverframe:fill',
  /** frame → main: 채우기 결과 (FillResult) */
  fillResult: 'naverframe:fill-result',
  /** frame → main: 사용자가 등록 버튼을 눌렀다 (SubmitClick) */
  submit: 'naverframe:submit',
  /** frame → main: 등록 후 댓글 목록에 나타났는지 (SubmitResult) */
  submitResult: 'naverframe:submit-result',
  /** frame → main: 펼쳐진 댓글 목록에 있는 내 댓글 (MyCommentsReport). 읽기만 하고 내용은 보내지 않는다 */
  myComments: 'naverframe:my-comments',
  /** frame → main: 사용자가 공감 버튼을 눌렀다 ({blogId, logNo, liked}) */
  like: 'naverframe:like',
  /** main → 모바일 댓글 화면: 댓글을 읽어 달라 (ScanCommentsRequest). 답방 확인(자동/수동)이 숨은 웹뷰로 연다. 아무것도 누르지 않는다 */
  scanComments: 'naverframe:scan-comments',
  /** frame → main: 읽은 댓글 (CommentsReport). 요청 응답이거나, 내 글을 지켜보다 댓글 목록이 바뀌었을 때 */
  comments: 'naverframe:comments',
  /** main → 공감 목록 화면(SympathyHistoryList.naver): 공감한 블로거를 읽어 달라 (ScanLikesRequest). 아무것도 누르지 않는다 */
  scanLikes: 'naverframe:scan-likes',
  /** frame → main: 읽은 공감 목록 (LikesReport) */
  likes: 'naverframe:likes',
  /** main → frame: 내 글이니 댓글 목록이 열리면 알려 달라 ({logNo}) */
  watchComments: 'naverframe:watch-comments',
  /** main → frame: 답글 입력칸 채우기 (ReplyFillRequest). 결과는 fillResult로 */
  fillReply: 'naverframe:fill-reply',
  /** main → 모든 프레임: 이웃 목록 화면의 블로그 링크를 읽어 달라 ({requestId}). 사용자가 "읽기"를 눌렀을 때만 */
  scanBuddies: 'naverframe:scan-buddies',
  /** frame → main: 읽은 링크 (BuddyScanResult) */
  buddies: 'naverframe:buddies',

  // ── 서로이웃 신청 도우미 (2026-12-28) ──
  /** frame → main: 서로이웃 신청서가 그려졌다 (BuddyFormState) */
  buddyFormState: 'naverframe:buddy-form-state',
  /** main → frame: 신청 항목을 미리 채워 달라 (BuddyFormFillRequest). 확인 버튼은 누르지 않는다 */
  buddyFormFill: 'naverframe:buddy-form-fill',
  /** frame → main: 미리 채우기 결과 (BuddyFormFillResult) */
  buddyFormFillResult: 'naverframe:buddy-form-fill-result',
  /** frame → main: 사용자가 확인을 누른 뒤 결과 (BuddyFormSubmitResult) */
  buddyFormSubmitResult: 'naverframe:buddy-form-submit-result',
  /** frame → main: 사용자가 펼쳐 둔 댓글 목록의 작성자와 댓글 발췌 (CommentersFound). 로컬 후보 판단 전용 */
  commentersFound: 'naverframe:commenters-found',
  /** main → frame: 지금 보이는 화면의 블로그 링크를 읽어 달라 (ScanPageLinksRequest) */
  scanPageLinks: 'naverframe:scan-page-links',
  /** frame → main: 읽은 링크 (BrowseLinksFound) */
  browseLinksFound: 'naverframe:browse-links-found',
  /** main → frame: 열린이웃관리(BuddyListManage.naver) 한 쪽의 이웃 목록을 읽어 달라 */
  scanBuddyManage: 'naverframe:scan-buddy-manage',
  /** frame → main: 읽은 내 네이버 이웃 한 쪽 (BuddyManageResult) */
  buddyManageResult: 'naverframe:buddy-manage-result'
} as const

export interface ScanCommentsRequest {
  requestId: string
  logNo: string
}

export interface ScanLikesRequest {
  requestId: string
  logNo: string
}

export interface LikesReport {
  requestId: string
  logNo: string
  state: 'likes' | 'none'
  likes: { blogId: string; nick: string }[]
}

export interface CommentsReport {
  /** 요청에 대한 응답이면 그 id, 지켜보다 보낸 것이면 null */
  requestId: string | null
  logNo: string
  title: string
  /** comments: 읽음, closed: 댓글 영역이 접혀 있음, none: 댓글 목록을 찾지 못함 (막아 둔 글 등) */
  state: 'comments' | 'closed' | 'none'
  comments: VisitorComment[]
  /** 토글에 적힌 댓글 수 (답글 포함). 모르면 null */
  total?: number | null
  /** 답방 확인이 어디서 막혔는지 (이름, ID, 글 내용은 넣지 않는다) */
  diag?: ScanDiag
}

/** 댓글 읽기 진단. 사용자가 "진단 정보 복사"로 보내 줄 수 있게 개수와 모양만 담는다 */
export interface ScanDiag {
  /** 마지막으로 지난 단계 */
  stage: 'start' | 'no-list' | 'list' | 'read'
  ready: string
  loggedIn: boolean
  list: boolean
  items: number
  read: number
  /** 읽지 않고 뺀 댓글의 이유별 수 */
  skipped: Record<string, number>
  /** 프로필 링크 모양 (ID는 {id}로 가림) */
  profileShapes: string[]
  ms: number
}

export interface ReplyFillRequest {
  requestId: string
  logNo: string
  commentNo: string
  text: string
}

export interface BuddyScanResult {
  requestId: string
  url: string
  /** 이웃 목록 영역을 찾았는지 (못 찾으면 문서 전체에서 읽은 것) */
  inList: boolean
  links: { href: string; text: string }[]
}

// ── 서로이웃 신청 도우미 ──

export interface BuddyFormState {
  blogId: string
  targetName: string
  groups: BuddyGroup[]
  /** 서로이웃 라디오가 disabled면 이 블로그는 서로이웃 신청을 받지 않는다 */
  bothDisabled: boolean
  state: 'form' | 'alert' | 'login' | 'unknown'
  /** 오류·제한 안내 (#_alertLayer) */
  alert: string
}

export interface BuddyFormFillRequest {
  requestId: string
  blogId: string
  groupId: string
  groupName: string
  inviteMessage: string
}

export type BuddyFormFillOutcome =
  | 'filled'
  | 'no-form'
  | 'both-disabled'
  | 'no-group'
  | 'login'
  | 'unknown'

export interface BuddyFormFillResult {
  requestId: string
  outcome: BuddyFormFillOutcome
}

export interface BuddyFormSubmitResult {
  blogId: string
  outcome: 'alert' | 'completed'
  alert: string
}

export interface CommentersFound {
  /** 지금 열린 글의 블로그 ID (내 글이면 후보로 담지 않는다) */
  pageBlogId: string
  /** 지금 열린 글의 제목 (문맥 확인용) */
  pageTitle: string
  url: string
  commenters: { blogId: string; name: string; comment: string }[]
}

export interface ScanPageLinksRequest {
  requestId: string
}

export interface BrowseLinksFound {
  requestId: string
  url: string
  links: { href: string; text: string }[]
}

export interface ScanBuddyManageRequest {
  requestId: string
  page: number
}

export interface BuddyManageResult {
  requestId: string
  page: number
  total: number | null
  login: boolean
  items: { blogId: string; relation: string }[]
}

export interface FillRequest {
  requestId: string
  logNo: string
  text: string
}

export type FillOutcome = 'filled' | 'login' | 'no-input' | 'no-toggle' | 'no-reply'

export interface FillResult {
  requestId: string
  outcome: FillOutcome
}

export interface SubmitClick {
  blogId: string
  logNo: string
  text: string
  secret: boolean
}

export interface SubmitResult {
  blogId: string
  logNo: string
  text: string
  confirmed: boolean
}

export interface MyCommentsReport {
  blogId: string
  items: { commentNo: string; logNo: string; at: string }[]
}

export const FILL_MESSAGE: Record<FillOutcome | 'no-post' | 'timeout', string> = {
  filled: '댓글창에 채웠어요. 다듬은 뒤 등록은 직접 눌러 주세요.',
  login: '댓글을 쓰려면 네이버 로그인이 필요해요.',
  'no-input': '댓글 입력칸을 찾지 못했어요. 댓글을 막아 둔 글일 수 있어요.',
  'no-toggle': '댓글 영역을 찾지 못했어요. 댓글을 막아 둔 글일 수 있어요.',
  'no-reply': '답글 입력칸을 찾지 못했어요. 댓글 영역이 펼쳐져 있는지 확인해 주세요.',
  'no-post': '열린 글이 없어요. 먼저 글을 열어 주세요.',
  timeout: '댓글창이 응답하지 않아요. 글을 새로고침한 뒤 다시 시도해 주세요.'
}
