/**
 * 네이버 블로그 WebContentsView에 주입하는 preload.
 * nodeIntegrationInSubFrames로 모든 프레임에서 실행되고, PostView(mainFrame) 문서에서만 동작한다.
 *
 * 절대 원칙 (CLAUDE.md 원칙 1):
 *  - 공감/댓글 "등록"/서로이웃 "확인"(a.btn_ok) 버튼을 프로그램이 누르지 않는다. click(), submit(), 키 입력 흉내 금지.
 *  - 입력칸과 신청 항목 채우기까지만 한다.
 *  - 등록·공감·서로이웃 확인 클릭은 capture 리스너로 감지만 하고 기본 동작을 막지 않는다.
 *  - 예외로 허용된 조작은 셋뿐이고, 사용자가 앱의 버튼을 눌렀을 때만 동작한다.
 *    · 접힌 댓글 영역을 펼치는 토글(#Comi{logNo}): "채우기"를 눌렀을 때 (답방 확인은 모바일 댓글 화면을 읽어 아무것도 누르지 않는다)
 *    · 댓글의 "답글" 버튼(답글 입력칸 열기): 그 댓글의 답글 초안에서 "채우기"를 눌렀을 때
 *    · 서로이웃 신청서(BuddyAddForm.naver)의 서로이웃 라디오·그룹·멘트 미리 맞추기: 사용자가 "신청 열기"/"서이추 시작"으로 열었을 때 (확인 버튼은 누르지 않는다)
 */
import { ipcRenderer } from 'electron'
import {
  NAVER_FRAME,
  type BrowseLinksFound,
  type BuddyFormFillRequest,
  type BuddyFormFillResult,
  type BuddyFormState,
  type BuddyFormSubmitResult,
  type BuddyManageResult,
  type BuddyScanResult,
  type CommentersFound,
  type CommentsReport,
  type FillRequest,
  type FillResult,
  type LikesReport,
  type MyCommentsReport,
  type ReplyFillRequest,
  type ScanBuddyManageRequest,
  type ScanCommentsRequest,
  type ScanDiag,
  type ScanLikesRequest,
  type ScanPageLinksRequest
} from '@shared/naver-frame'
import { cboxLogNo, parseBlogId, parsePostRef } from '@shared/blog-id'
import { anyBlogIdFromUrl, blogHomeId, parseBuddyManageTotal } from '@shared/buddy'
import { parseCommentInfo, toIso, type VisitorComment } from '@shared/visitors'
import type { PostContent } from '@shared/prompt'
import { putText } from './fill-text'
import { SEL, first } from './naver-selectors'

const isPcPostView = /\/PostView\.naver$/i.test(location.pathname) && location.hostname === 'blog.naver.com'
/** 답방 확인이 여는 모바일 댓글 화면. 읽기만 한다 */
const isMobileComments =
  /\/PostView\.naver$/i.test(location.pathname) && location.hostname === 'm.blog.naver.com' && new URLSearchParams(location.search).get('modal') === 'comment'

const isBlogPage = location.hostname === 'blog.naver.com' || location.hostname === 'm.blog.naver.com'
/** 답방 확인이 여는 내 글의 공감한 블로거 목록 화면. 읽기만 한다 (2026-12-31) */
const isSympathyList =
  location.hostname === 'blog.naver.com' && /\/SympathyHistoryList\.naver$/i.test(location.pathname)
/** 서로이웃 신청서 (모바일 AngularJS). 최종 확인 버튼은 누르지 않는다 (CLAUDE.md 원칙 1) */
const isBuddyAddForm =
  location.hostname === 'm.blog.naver.com' && /\/BuddyAddForm\.naver\/?$/i.test(location.pathname)

// "PostView.naver?blogId=…&logNo=…"와 "m.blog.naver.com/{id}/{logNo}" 모두. 첫 화면에는 글 번호가 없다
const blogId = parseBlogId(location.href) ?? ''
const logNo = parsePostRef(location.href)?.logNo ?? ''
/** PC PostView와 모바일 글 화면(m.blog.naver.com/{id}/{logNo}) 모두 글 화면으로 다룬다 (2027-01-02) */
const isMobilePostView =
  location.hostname === 'm.blog.naver.com' && !isMobileComments && !isBuddyAddForm && Boolean(blogId && logNo)
const isPostView = isPcPostView || isMobilePostView

function isTopFrame(): boolean {
  try {
    return window.top === window
  } catch {
    return false
  }
}

/** 로그인으로 넘어간 신청서인지. 비밀번호 입력값은 읽지 않는다. */
function isBuddyLogin(): boolean {
  if (location.hostname !== 'nid.naver.com') return false
  try {
    return /BuddyAddForm/i.test(decodeURIComponent(location.search))
  } catch {
    return false
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const norm = (s: string): string => s.replace(/\s+/g, ' ').trim()

async function waitFor<T>(fn: () => T | null, timeoutMs: number, stepMs = 250): Promise<T | null> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const v = fn()
    if (v) return v
    await sleep(stepMs)
  }
  return fn()
}

function texts(selector: string, max: number): string[] {
  const out: string[] = []
  for (const el of document.querySelectorAll<HTMLElement>(selector)) {
    const t = norm(el.innerText || el.textContent || '')
    if (t && !out.includes(t)) out.push(t)
    if (out.length >= max) break
  }
  return out
}

function isLiked(): boolean {
  return document.querySelector(SEL.likeOn) !== null
}

function extractPost(): PostContent | null {
  const body = first(SEL.postBody)
  if (!body) return null
  const title = norm(first(SEL.postTitle)?.innerText ?? document.title.replace(/: 네이버 블로그$/, ''))
  const images: string[] = []
  for (const img of document.querySelectorAll<HTMLImageElement>(SEL.images)) {
    const src = img.getAttribute('data-lazy-src') || img.currentSrc || img.src
    if (src && /^https:\/\//.test(src) && !images.includes(src)) images.push(src)
    if (images.length >= 4) break
  }
  return {
    blogId,
    logNo,
    url: `https://blog.naver.com/${blogId}/${logNo}`,
    title,
    body: (body.innerText || '').replace(/​/g, '').replace(/\n{3,}/g, '\n\n').trim(),
    captions: texts(SEL.captions, 10),
    places: texts(SEL.places, 5),
    tags: texts(SEL.tags, 15)
      .map((t) => t.replace(/^#/, ''))
      .filter((t) => t && t !== '취소'),
    images,
    liked: isLiked(),
    authorNick: readAuthorNick()
  }
}

function readAuthorNick(): string {
  const meta = document.querySelector<HTMLMetaElement>(SEL.authorNickMeta)?.content ?? ''
  const fromPage = first(SEL.authorNick)?.innerText ?? ''
  const nick = norm(meta || fromPage)
  // 템플릿 자리표시({=nickname}) 같은 값은 버린다
  return /[{}]/.test(nick) ? '' : nick.slice(0, 40)
}

/** 지금 화면의 댓글 쓰기 입력칸: 답글 칸이 아니고, 쓰기 상자 안에 있는 것을 먼저 */
function findInput(): HTMLElement | null {
  const all = [...document.querySelectorAll<HTMLElement>(`${SEL.commentMainInput}, ${SEL.commentWrite} ${SEL.commentInput}`)].filter(
    (el) => !el.closest(SEL.replyArea)
  )
  return all.find((el) => el.closest(SEL.commentInbox)) ?? all[0] ?? null
}

const loggedOut = (el: HTMLElement): boolean => el.closest(SEL.commentLoggedOut) !== null

/** 댓글 입력칸에 글을 넣는다. 등록 버튼은 건드리지 않는다. */
async function fill(text: string): Promise<FillResult['outcome']> {
  let input = findInput()
  if (!input) {
    if (document.querySelector(SEL.cbox)) {
      // 댓글 영역은 열려 있는데 입력칸이 없다 → 로그인 필요 등
      return document.querySelector(SEL.commentLoginGuide) ? 'login' : 'no-input'
    }
    // 허용된 유일한 클릭: 접힌 댓글 영역 펼치기 토글
    const toggle = document.querySelector<HTMLElement>(SEL.commentToggle(logNo))
    if (!toggle) return 'no-toggle'
    toggle.click()
    input = await waitFor(findInput, 8000)
    if (!input) return document.querySelector(SEL.commentLoginGuide) ? 'login' : 'no-input'
  }
  if (loggedOut(input)) return 'login'
  return putText(findInput, text, { blocked: loggedOut })
}

/** 내 글의 댓글에 답글 초안을 넣는다. 답글 입력칸이 닫혀 있으면 그 댓글의 "답글" 버튼만 누른다 (허용 버튼). */
async function fillReply(commentNo: string, text: string): Promise<FillResult['outcome']> {
  const find = (): HTMLElement | null => document.querySelector<HTMLElement>(SEL.replyInput(commentNo))
  let input = find()
  if (!input) {
    const btn = document.querySelector<HTMLElement>(SEL.replyButton(commentNo))
    if (!btn) return 'no-reply'
    btn.click()
    input = await waitFor(find, 6000)
    if (!input) return 'no-reply'
  }
  if (loggedOut(input)) return 'login'
  return putText(find, text, { blocked: loggedOut })
}

/** 프로필 링크의 모양만 남긴다 (진단용, ID는 가린다) */
function hrefShape(href: string): string {
  try {
    const u = new URL(href, location.href)
    const path = u.pathname
      .split('/')
      .map((seg, i) => (i === 0 || /\.naver$|\.nhn$/i.test(seg) ? seg : '{id}'))
      .join('/')
    const keys = [...u.searchParams.keys()].join('&')
    return `${u.hostname}${path}${keys ? `?${keys}` : ''}`.slice(0, 80)
  } catch {
    return href ? 'bad-url' : 'none'
  }
}

/** 지금 화면에 보이는 원댓글을 읽는다 (내 댓글, 지운 댓글, 답글은 뺀다). diag가 있으면 뺀 이유를 센다 */
function readComments(diag?: ScanDiag): VisitorComment[] {
  const out: VisitorComment[] = []
  const skip = (why: string): void => {
    if (diag) diag.skipped[why] = (diag.skipped[why] ?? 0) + 1
  }
  for (const li of document.querySelectorAll<HTMLElement>(SEL.commentItem)) {
    const info = parseCommentInfo(li.getAttribute('data-info'))
    if (!info) {
      skip(li.hasAttribute('data-info') ? 'info-unreadable' : 'no-info')
      continue
    }
    if (info.mine) skip('mine')
    else if (info.deleted) skip('deleted')
    else if (info.replyLevel > 1) skip('reply')
    if (info.mine || info.deleted || info.replyLevel > 1) continue
    const href = li.querySelector<HTMLAnchorElement>(SEL.commentProfile)?.getAttribute('href') ?? ''
    const visitor = blogHomeId(href)
    const at = toIso(info.regTime)
    if (!visitor || !at) {
      skip(!visitor ? 'no-blog-link' : 'bad-time')
      if (diag && !visitor && diag.profileShapes.length < 3) diag.profileShapes.push(hrefShape(href))
      continue
    }
    out.push({
      commentNo: info.commentNo,
      logNo,
      blogId: visitor,
      nick: norm(li.querySelector<HTMLElement>(SEL.commentNick)?.innerText ?? '').slice(0, 40),
      at,
      text: norm(li.querySelector<HTMLElement>(SEL.commentText)?.innerText ?? '').slice(0, 500)
    })
  }
  return out
}

function postTitle(): string {
  return norm(first(SEL.postTitle)?.innerText ?? '').slice(0, 200)
}

function report(requestId: string | null, state: CommentsReport['state'], diag?: ScanDiag): void {
  const comments = state === 'comments' ? readComments(diag) : []
  if (diag) {
    diag.ready = document.readyState
    diag.list = document.querySelector(SEL.commentList) !== null
    diag.items = document.querySelectorAll(SEL.commentItem).length
    diag.read = comments.length
  }
  const msg: CommentsReport = { requestId, logNo, title: postTitle(), state, comments, total: commentCount(), diag }
  ipcRenderer.send(NAVER_FRAME.comments, msg)
}

/** 댓글 토글("댓글 14")에 적힌 댓글 수. 모르면 null */
function commentCount(): number | null {
  const m = (document.querySelector<HTMLElement>(SEL.commentToggle(logNo))?.innerText ?? '').match(/댓글\s*([\d,]+)/)
  return m ? Number(m[1].replace(/,/g, '')) : null
}

/**
 * 답방 확인: 모바일 댓글 화면(m.blog.naver.com/PostView.naver?…&modal=comment)에서 댓글을 읽어 보낸다.
 * 이 화면은 댓글 목록이 처음부터 펼쳐져 있어서 아무것도 누르지 않는다.
 * PC 글 화면의 "댓글 N" 토글은 펼치는 데 몇 초씩 걸리고, 다시 누르면 닫혀 버려 믿을 수 없었다 (2026-11-21).
 */
async function scanComments(req: ScanCommentsRequest): Promise<void> {
  const started = Date.now()
  const diag: ScanDiag = {
    stage: 'start',
    ready: document.readyState,
    loggedIn: false,
    list: false,
    items: 0,
    read: 0,
    skipped: {},
    profileShapes: [],
    ms: 0
  }
  const send = (state: CommentsReport['state'], stage: ScanDiag['stage']): void => {
    diag.stage = stage
    diag.ms = Date.now() - started
    diag.loggedIn = !document.querySelector(SEL.commentLoggedOut)
    report(req.requestId, state, diag)
  }
  // 목록 틀이 생기고, 댓글이 있으면 댓글이 채워질 때까지
  const list = await waitFor(() => document.querySelector(SEL.commentList), 20_000, 100)
  if (!list) return send(document.querySelector(SEL.cbox) ? 'comments' : 'none', 'no-list')
  diag.stage = 'list'
  await waitFor(() => document.querySelector(SEL.commentItem), 3000, 100)
  // 댓글이 한꺼번에 채워지지 않을 때를 대비해 개수가 잠깐 그대로인지 본다
  let last = -1
  await waitFor(() => {
    const n = document.querySelectorAll(SEL.commentItem).length
    if (n === last) return true
    last = n
    return null
  }, 3000, 300)
  send('comments', 'read')
}

/** 내 글: 사용자가 댓글 영역을 펼치거나 목록이 바뀌면 다시 읽어 보낸다 (누르는 것 없음) */
let watching = false
function watchComments(): void {
  if (watching) return
  watching = true
  let timer: ReturnType<typeof setTimeout> | null = null
  let last = ''
  const check = (): void => {
    if (!document.querySelector(SEL.commentList)) return
    const sig = [...document.querySelectorAll(SEL.commentItem)].map((li) => li.getAttribute('data-info') ?? '').join('|')
    if (sig === last) return
    last = sig
    report(null, 'comments')
  }
  new MutationObserver(() => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(check, 700)
  }).observe(document.body, { childList: true, subtree: true })
  check()
  if (!document.querySelector(SEL.commentList)) report(null, document.querySelector(SEL.commentToggle(logNo)) ? 'closed' : 'none')
}

/** 이 요소가 속한 댓글 상자의 글 번호. 첫 화면(PostList)처럼 글이 여러 편이면 주소로는 알 수 없다 */
function logNoOf(el: Element): string {
  return cboxLogNo(el.closest(SEL.cbox)?.id ?? '') ?? logNo
}

function countMatches(root: ParentNode, text: string): number {
  const target = norm(text)
  let n = 0
  for (const el of root.querySelectorAll<HTMLElement>(SEL.commentContents)) {
    if (norm(el.innerText) === target) n++
  }
  return n
}

/** 펼쳐진 댓글 목록에 있는 내 댓글(답글 포함) */
function readMine(root: ParentNode): MyCommentsReport['items'] {
  const out: MyCommentsReport['items'] = []
  for (const li of root.querySelectorAll<HTMLElement>(SEL.commentItem)) {
    const info = parseCommentInfo(li.getAttribute('data-info'))
    if (!info?.mine || info.deleted) continue
    const at = toIso(info.regTime)
    const post = logNoOf(li)
    if (at && post) out.push({ commentNo: info.commentNo, logNo: post, at })
  }
  return out
}

/** 등록을 누른 시각과 새 댓글의 시각이 이만큼 안이면 방금 단 댓글로 본다 (PC 시계 오차 감안) */
const JUST_NOW_MS = 10 * 60_000

/** 사용자가 누른 등록을 감지만 한다. 기본 동작은 막지 않는다. */
function onSubmitClick(button: Element): void {
  const post = logNoOf(button)
  if (!post) return
  const wrap = button.closest(SEL.commentWrite) ?? document
  const input = wrap.querySelector<HTMLElement>(SEL.commentInput) ?? findInput()
  const text = (input?.innerText ?? '').replace(/​/g, '').trim()
  if (!text) return
  const secretEl = wrap.querySelector<HTMLInputElement>(SEL.commentSecret)
  const secret = Boolean(secretEl?.checked)
  // 네이버가 등록 뒤 댓글 상자를 새로 그릴 수 있어서 매번 id로 다시 찾는다
  const boxId = button.closest(SEL.cbox)?.id
  const box = (): ParentNode => (boxId ? document.getElementById(boxId) : null) ?? document
  const before = countMatches(box(), text)
  const mineBefore = new Set(readMine(box()).map((c) => c.commentNo))
  const clickedAt = Date.now()
  ipcRenderer.send(NAVER_FRAME.submit, { blogId, logNo: post, text, secret })

  // 댓글 목록에 같은 내용이나 방금 단 내 댓글이 새로 나타나면 등록 확인.
  // 내용만 보면 스티커나 줄바꿈 때문에 글자가 달라졌을 때 놓친다.
  const appeared = (): boolean =>
    countMatches(box(), text) > before ||
    readMine(box()).some((c) => !mineBefore.has(c.commentNo) && Math.abs(new Date(c.at).getTime() - clickedAt) < JUST_NOW_MS)
  let sent = false
  const finish = (confirmed: boolean): void => {
    if (sent) return
    sent = true
    window.removeEventListener('pagehide', onLeave)
    ipcRenderer.send(NAVER_FRAME.submitResult, { blogId, logNo: post, text, confirmed })
  }
  // 등록하자마자 다른 글로 넘어가도 놓치지 않게 떠나기 직전에 한 번 더 본다
  const onLeave = (): void => {
    if (appeared()) finish(true)
  }
  window.addEventListener('pagehide', onLeave)
  void waitFor(() => (appeared() ? true : null), 15_000, 500).then((ok) => finish(Boolean(ok)))
}

/**
 * 사용자가 펼친 댓글 목록에서 내 댓글(다녀옴 기록)과 다른 작성자(후보 수집)를 한 옵저버로 함께 읽는다.
 * 댓글 영역(.u_cbox_list)이 없을 때는 즉시 빠져나와 스크롤 부담을 줄인다.
 */
let commentListWatcherStarted = false
function watchCommentListPassive(): void {
  if (commentListWatcherStarted || !document.body) return
  commentListWatcherStarted = true
  const knownMine = new Set<string>()
  const knownOthers = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | null = null
  const check = (): void => {
    timer = null
    if (!document.querySelector(SEL.commentList)) return
    const mine = readMine(document).filter((c) => !knownMine.has(c.commentNo))
    if (mine.length > 0) {
      for (const c of mine) knownMine.add(c.commentNo)
      ipcRenderer.send(NAVER_FRAME.myComments, { blogId, items: mine } satisfies MyCommentsReport)
    }
    const others = readCommenters().filter((c) => !knownOthers.has(c.blogId))
    if (others.length > 0) {
      for (const c of others) knownOthers.add(c.blogId)
      ipcRenderer.send(NAVER_FRAME.commentersFound, {
        pageBlogId: blogId,
        pageTitle: postTitle(),
        url: location.href,
        commenters: others
      } satisfies CommentersFound)
    }
  }
  new MutationObserver(() => {
    timer ??= setTimeout(check, 1200)
  }).observe(document.body, { childList: true, subtree: true })
  check()
}

function onLikeClick(btn: Element): void {
  const post = logNoOf(btn) || logNo
  // 공감 상태는 네이버가 바꾼 뒤에 읽는다
  setTimeout(() => {
    const face = btn.closest('.u_likeit_button, .u_likeit_list_btn') ?? btn
    const liked = face.classList.contains('on') || (isPostView && isLiked())
    ipcRenderer.send(NAVER_FRAME.like, { blogId, logNo: post, liked })
  }, 1500)
}

// 댓글·공감은 글 화면(PostView)뿐 아니라 블로그 첫 화면(PostList)과 모바일 화면에서도 남길 수 있다 (2026-12-24, 2026-12-31)
if (isBlogPage && blogId && !isMobileComments && !isSympathyList && !isBuddyAddForm) {
  document.addEventListener(
    'click',
    (e) => {
      if (!(e.target instanceof Element)) return
      const submit = e.target.closest(SEL.commentSubmit)
      if (submit) onSubmitClick(submit)
      const likeBtn = e.target.closest(SEL.likeButton)
      if (likeBtn) onLikeClick(likeBtn)
    },
    true
  )
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', watchCommentListPassive)
  else watchCommentListPassive()
}

if (isPostView && blogId && logNo) {
  ipcRenderer.on(NAVER_FRAME.fill, (_e, req: FillRequest) => {
    if (req.logNo !== logNo) return
    void fill(req.text)
      .catch(() => 'no-input' as const)
      .then((outcome) => ipcRenderer.send(NAVER_FRAME.fillResult, { requestId: req.requestId, outcome } satisfies FillResult))
  })

  ipcRenderer.on(NAVER_FRAME.fillReply, (_e, req: ReplyFillRequest) => {
    if (req.logNo !== logNo) return
    void fillReply(req.commentNo, req.text)
      .catch(() => 'no-reply' as const)
      .then((outcome) => ipcRenderer.send(NAVER_FRAME.fillResult, { requestId: req.requestId, outcome } satisfies FillResult))
  })

  ipcRenderer.on(NAVER_FRAME.watchComments, (_e, req: { logNo: string }) => {
    if (req.logNo === logNo) watchComments()
  })

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', () => {
      void waitFor(extractPost, 15_000, 300).then((post) => {
        if (post) ipcRenderer.send(NAVER_FRAME.post, post)
      })
    })
  } else {
    void waitFor(extractPost, 15_000, 300).then((post) => {
      if (post) ipcRenderer.send(NAVER_FRAME.post, post)
    })
  }
}

// 이웃 가져오기: 사용자가 "이 화면에서 읽기"를 눌렀을 때만 링크를 읽는다 (클릭이나 이동은 하지 않는다)
if (/(^|\.)blog\.naver\.com$/i.test(location.hostname)) {
  ipcRenderer.on(NAVER_FRAME.scanBuddies, (_e, req: { requestId: string }) => {
    const area = first(SEL.buddyList)
    const root: ParentNode = area ?? document
    const links: BuddyScanResult['links'] = []
    for (const a of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (!/blog\.naver\.com/i.test(a.href)) continue
      links.push({ href: a.href, text: (a.innerText || a.title || '').slice(0, 60) })
      if (links.length >= 2000) break
    }
    ipcRenderer.send(NAVER_FRAME.buddies, { requestId: req.requestId, url: location.href, inList: area !== null, links } satisfies BuddyScanResult)
  })
}

if (isMobileComments && blogId && logNo) {
  // main은 화면이 뜰 때까지 같은 요청을 몇 번 보낸다. 한 번만 답한다.
  const answered = new Set<string>()
  ipcRenderer.on(NAVER_FRAME.scanComments, (_e, req: ScanCommentsRequest) => {
    if (req.logNo !== logNo || answered.has(req.requestId)) return
    answered.add(req.requestId)
    void scanComments(req).catch(() => report(req.requestId, 'none'))
  })
}

// ───────── 답방 확인: 내 글에 공감한 블로거 목록 (SympathyHistoryList.naver) ─────────
async function scanSympathyList(req: ScanLikesRequest): Promise<void> {
  await waitFor(
    () => (document.querySelector(SEL.sympathyList) || document.readyState === 'complete' ? true : null),
    10_000,
    150
  )
  if (document.querySelector(SEL.sympathyList)) {
    await waitFor(() => document.querySelector(SEL.sympathyItem), 2000, 100)
  }
  const likes: LikesReport['likes'] = []
  const seen = new Set<string>()
  for (const li of document.querySelectorAll<HTMLElement>(SEL.sympathyItem)) {
    const nickLink = li.querySelector<HTMLAnchorElement>(SEL.sympathyNickLink)
    const profLink = li.querySelector<HTMLAnchorElement>(SEL.sympathyProfileLink)
    const href = nickLink?.href || profLink?.href || ''
    const id = blogHomeId(href)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const nick = norm(nickLink?.innerText ?? nickLink?.textContent ?? '').slice(0, 40)
    likes.push({ blogId: id, nick })
  }
  const hasPage = document.querySelector(SEL.sympathyList) !== null || /공감/.test(document.title)
  ipcRenderer.send(NAVER_FRAME.likes, {
    requestId: req.requestId,
    logNo: req.logNo,
    state: hasPage ? 'likes' : 'none',
    likes
  } satisfies LikesReport)
}

if (isSympathyList) {
  const pageLogNo = new URLSearchParams(location.search).get('logNo') ?? ''
  const answered = new Set<string>()
  ipcRenderer.on(NAVER_FRAME.scanLikes, (_e, req: ScanLikesRequest) => {
    if ((pageLogNo && req.logNo !== pageLogNo) || answered.has(req.requestId)) return
    answered.add(req.requestId)
    void scanSympathyList(req).catch(() =>
      ipcRenderer.send(NAVER_FRAME.likes, {
        requestId: req.requestId,
        logNo: req.logNo,
        state: 'none',
        likes: []
      } satisfies LikesReport)
    )
  })
}

// ───────── 서로이웃 신청서 (BuddyAddForm) ─────────

function buddyBlogId(): string {
  return parseBlogId(new URLSearchParams(location.search).get('blogId') ?? '') ?? ''
}

/** 로그인 화면으로 넘어간 경우, 원래 신청서의 blogId를 주소에서만 찾는다 (비밀번호는 읽지 않는다) */
function loginBuddyBlogId(): string {
  try {
    const decoded = decodeURIComponent(location.search)
    const m = decoded.match(/blogId=([a-z0-9_-]+)/i)
    return m ? (parseBlogId(m[1]) ?? '') : ''
  } catch {
    return ''
  }
}

/** #_alertLayer는 숨겨 둔 채 남는 경우가 있어 보이는 글자만 읽는다 */
function readAlertText(): string {
  const layer = document.querySelector<HTMLElement>(SEL.alertLayer)
  if (!layer) return ''
  const style = window.getComputedStyle(layer)
  if (style.display === 'none' || style.visibility === 'hidden') return ''
  return norm(layer.querySelector(SEL.alertText)?.textContent ?? layer.textContent ?? '').slice(0, 300)
}

function readBuddyGroups(): BuddyFormState['groups'] {
  const out: BuddyFormState['groups'] = []
  for (const o of document.querySelectorAll<HTMLOptionElement>(`${SEL.buddyGroupSelect} option`)) {
    const id = o.value.trim()
    if (!id) continue
    out.push({ id, name: norm(o.textContent ?? '') || id })
  }
  return out
}

function readBuddyState(): BuddyFormState {
  const form = document.querySelector(SEL.buddyAddForm)
  const alert = readAlertText()
  const login = isBuddyLogin() || document.querySelector('input[type="password"]') !== null
  return {
    blogId: isBuddyAddForm ? buddyBlogId() : loginBuddyBlogId(),
    targetName: norm(document.querySelector<HTMLElement>(SEL.buddyTargetName)?.textContent ?? '').slice(0, 40),
    groups: readBuddyGroups(),
    bothDisabled: document.querySelector<HTMLInputElement>(SEL.bothBuddyRadio)?.disabled === true,
    state: alert ? 'alert' : form ? 'form' : login ? 'login' : 'unknown',
    alert
  }
}

function sendBuddyState(): void {
  ipcRenderer.send(NAVER_FRAME.buddyFormState, readBuddyState() satisfies BuddyFormState)
}

async function watchBuddyForm(): Promise<void> {
  // AngularJS가 폼이나 안내 레이어를 그릴 때까지 기다린다
  await waitFor(
    () =>
      document.querySelector(SEL.buddyAddForm) ||
      readAlertText() ||
      isBuddyLogin() ||
      document.querySelector('input[type="password"]')
        ? true
        : null,
    15_000,
    200
  )
  // 폼이 보이면 그룹 옵션이 채워질 시간도 잠깐 기다린다
  if (document.querySelector(SEL.buddyAddForm)) {
    await waitFor(() => (readBuddyGroups().length > 0 ? true : null), 1500, 150)
  }
  const initialGroups = readBuddyGroups().length
  sendBuddyState()
  // 그룹 목록이 뒤늦게 채워진 경우에만 한 번 더 보낸다 (불필요한 중복 채우기 방지)
  setTimeout(() => {
    if (document.querySelector(SEL.buddyAddForm) && readBuddyGroups().length !== initialGroups) {
      sendBuddyState()
    }
  }, 800)
}

async function fillBuddyForm(req: BuddyFormFillRequest): Promise<void> {
  const send = (outcome: BuddyFormFillResult['outcome']): void => {
    ipcRenderer.send(NAVER_FRAME.buddyFormFillResult, { requestId: req.requestId, outcome } satisfies BuddyFormFillResult)
  }
  const form = await waitFor(() => document.querySelector(SEL.buddyAddForm), 15_000, 200)
  if (!form) {
    send(isBuddyLogin() || document.querySelector('input[type="password"]') ? 'login' : 'no-form')
    return
  }
  const radio = document.querySelector<HTMLInputElement>(SEL.bothBuddyRadio)
  if (!radio) {
    send('no-form')
    return
  }
  if (radio.disabled) {
    send('both-disabled')
    return
  }
  // AngularJS가 .add_msg를 펼치도록 click과 change를 모두 보낸다 (원칙 1이 허용한 조작)
  radio.checked = true
  radio.dispatchEvent(new Event('click', { bubbles: true }))
  radio.dispatchEvent(new Event('change', { bubbles: true }))
  await sleep(150)

  let outcome: BuddyFormFillResult['outcome'] = 'filled'
  const wantId = req.groupId.trim()
  const wantName = norm(req.groupName ?? '')
  if (wantId || wantName) {
    const select = document.querySelector<HTMLSelectElement>(SEL.buddyGroupSelect)
    const options = select ? [...select.options] : []
    const option =
      (wantId ? options.find((o) => o.value === wantId) : undefined) ??
      (wantName ? options.find((o) => norm(o.textContent ?? '') === wantName) : undefined)
    if (select && option) {
      select.value = option.value
      select.dispatchEvent(new Event('change', { bubbles: true }))
    } else {
      outcome = 'no-group'
    }
  }

  const textarea = await waitFor(() => document.querySelector<HTMLTextAreaElement>(SEL.buddyInvite), 4000, 100)
  if (textarea) {
    textarea.value = req.inviteMessage.slice(0, 400)
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    textarea.dispatchEvent(new Event('change', { bubbles: true }))
  } else if (outcome === 'filled') {
    outcome = 'unknown'
  }
  send(outcome)
}

/**
 * 사용자가 최종 확인(a.btn_ok)을 직접 누른 뒤의 결과를 지켜본다.
 * 클릭은 capture 단계에서 감지만 하고 기본 동작은 막지 않는다. 절대 대신 누르지 않는다.
 */
let buddySubmitWatching = false
function onBuddyConfirmClick(): void {
  if (buddySubmitWatching) return
  const blogId = buddyBlogId()
  if (!blogId) return
  buddySubmitWatching = true
  const started = Date.now()
  let finished = false
  const finish = (outcome: BuddyFormSubmitResult['outcome'], alert: string): void => {
    if (finished) return
    finished = true
    clearInterval(timer)
    buddySubmitWatching = false
    ipcRenderer.send(NAVER_FRAME.buddyFormSubmitResult, { blogId, outcome, alert } satisfies BuddyFormSubmitResult)
  }
  const timer = setInterval(() => {
    const alert = readAlertText()
    if (alert) {
      finish('alert', alert)
      return
    }
    const elapsed = Date.now() - started
    if (elapsed > 400 && !document.querySelector(SEL.buddyAddForm)) {
      // 완료는 ui-view 안에 완료 화면이 그려지고 안내 레이어가 없을 때만 인정한다
      const view = document.querySelector(SEL.buddyUiView)
      if (view && view.children.length > 0 && !readAlertText()) {
        finish('completed', '')
        return
      }
    }
    if (elapsed > 10_000) {
      clearInterval(timer)
      buddySubmitWatching = false
    }
  }, 200)
}

if (isBuddyAddForm && isTopFrame()) {
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', () => void watchBuddyForm())
  else void watchBuddyForm()
  ipcRenderer.on(NAVER_FRAME.buddyFormFill, (_e, req: BuddyFormFillRequest) => {
    const current = buddyBlogId()
    if (req.blogId && current && req.blogId !== current) return
    void fillBuddyForm(req)
  })
  // 최종 확인 버튼은 사용자가 누른다. 우리는 누른 사실만 감지한다.
  document.addEventListener(
    'click',
    (e) => {
      if (e.target instanceof Element && e.target.closest(SEL.buddyConfirm)) onBuddyConfirmClick()
    },
    true
  )
} else if (isBuddyLogin() && isTopFrame()) {
  if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', () => void watchBuddyForm())
  else void watchBuddyForm()
}

// ───────── 열린 글의 펼쳐진 댓글 작성자와 댓글 발췌 (후보 판단용) ─────────
// 사용자가 이미 펼쳐 둔 목록에서만 읽는다. 아무 버튼도 누르지 않는다.
function readCommenters(): { blogId: string; name: string; comment: string }[] {
  const out: { blogId: string; name: string; comment: string }[] = []
  const seen = new Set<string>()
  for (const li of document.querySelectorAll<HTMLElement>(SEL.commentItem)) {
    const info = parseCommentInfo(li.getAttribute('data-info'))
    if (!info || info.mine || info.deleted) continue
    const href = li.querySelector<HTMLAnchorElement>(SEL.commentProfile)?.getAttribute('href') ?? ''
    const id = anyBlogIdFromUrl(href)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push({
      blogId: id,
      name: norm(li.querySelector<HTMLElement>(SEL.commentNick)?.innerText ?? '').slice(0, 40),
      comment: norm(li.querySelector<HTMLElement>(SEL.commentText)?.innerText ?? '').slice(0, 300)
    })
  }
  return out
}

// ───────── 웹뷰에서 자동 담기: 지금 보이는 화면의 블로그 링크 (PC mainFrame iframe 포함) ─────────
if (/(^|\.)blog\.naver\.com$/i.test(location.hostname) || /^search\.naver\.com$/i.test(location.hostname)) {
  ipcRenderer.on(NAVER_FRAME.scanPageLinks, (_e, req: ScanPageLinksRequest) => {
    if (isBuddyAddForm) return
    const links: BrowseLinksFound['links'] = []
    for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (!a.getClientRects().length) continue
      if (!/^https?:\/\/(m\.)?blog\.naver\.com\//i.test(a.href)) continue
      if (/BuddyAddForm\.naver/i.test(a.href)) continue
      links.push({ href: a.href, text: norm(a.innerText || a.title || '').slice(0, 80) })
      if (links.length >= 2000) break
    }
    ipcRenderer.send(NAVER_FRAME.browseLinksFound, {
      requestId: req.requestId,
      url: location.href,
      links
    } satisfies BrowseLinksFound)
  })
}

// ───────── 내 네이버 이웃 동기화 (admin.blog.naver.com/BuddyListManage.naver) ─────────
// 사용자가 "내 이웃 동기화"를 눌렀을 때만 열린 페이지의 이웃 표를 읽는다. 버튼 클릭은 하지 않는다.
if ((location.hostname === 'admin.blog.naver.com' || location.hostname === 'nid.naver.com') && isTopFrame()) {
  ipcRenderer.on(NAVER_FRAME.scanBuddyManage, (_e, req: ScanBuddyManageRequest) => {
    const login = location.hostname === 'nid.naver.com' || document.querySelector('input[type="password"]') !== null
    if (login) {
      ipcRenderer.send(NAVER_FRAME.buddyManageResult, {
        requestId: req.requestId,
        page: req.page,
        total: null,
        login: true,
        items: []
      } satisfies BuddyManageResult)
      return
    }
    const items: BuddyManageResult['items'] = []
    const seen = new Set<string>()
    for (const a of document.querySelectorAll<HTMLAnchorElement>(SEL.buddyManageLink)) {
      const id = blogHomeId(a.href)
      if (!id || seen.has(id)) continue
      seen.add(id)
      const rel = norm(a.closest('tr')?.querySelector<HTMLElement>(SEL.buddyManageType)?.textContent ?? '').slice(0, 20)
      items.push({ blogId: id, relation: rel })
    }
    const total = parseBuddyManageTotal(document.body?.innerText ?? '')
    ipcRenderer.send(NAVER_FRAME.buddyManageResult, {
      requestId: req.requestId,
      page: req.page,
      total,
      login: false,
      items
    } satisfies BuddyManageResult)
  })
}
