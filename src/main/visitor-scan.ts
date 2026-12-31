import { app, ipcMain, type BrowserWindow, type WebContents, type WebFrameMain } from 'electron'
import { mobileCommentsUrl, sympathyListUrl } from '@shared/blog-id'
import {
  NAVER_FRAME,
  type CommentsReport,
  type LikesReport,
  type ScanCommentsRequest,
  type ScanLikesRequest
} from '@shared/naver-frame'
import { MIN_CHECK_INTERVAL_MINUTES } from '@shared/policy'
import type { RssItem } from '@shared/rss'
import { isQuietTime } from '@shared/schedule'
import type { ReturnVisitItem, VisitScanStatus } from '@shared/types'
import { pickNewPendingVisits, pickPostsToScan } from '@shared/visit-scan'
import { RETURN_VISIT_DAYS, pickReturnVisits } from '@shared/visitors'
import type { DB } from './db'
import { enqueueNaverRequest, fetchRss } from './naver-request'
import { HiddenNaverView, hasNaverLogin } from './naver-view'
import * as repo from './repo'
import { getSettings } from './settings'

const LAST_SCAN_KEY = 'visit.lastScanAt'
/** 글마다 마지막으로 연 시각. 자동 확인이 글 나이별로 다시 볼 때를 정한다 */
const LAST_SCANNED_POSTS_KEY = 'visit.lastScannedByLogNo'
/** 내 블로그 글 목록(RSS)을 다시 받지 않고 쓰는 시간. RSS 확인 주기 하한과 같게 둔다 (원칙 2) */
const RSS_REUSE_MS = MIN_CHECK_INTERVAL_MINUTES * 60_000
/** 글 하나를 열고 댓글을 받기까지 기다리는 시간 */
const POST_TIMEOUT_MS = 40_000

interface VisitorScanEvents {
  status: (s: VisitScanStatus) => void
  dataChanged: () => void
  /** 자동 확인으로 새로 답방할 집이 생겼다 (알림은 main에서 띄운다) */
  newPendingVisits: (items: ReturnVisitItem[]) => void
  /** 읽은 댓글 작성자 중 비이웃을 서로이웃 후보로 담는다 (추가 요청 없음) */
  visitorComments: (rows: { blogId: string; nick: string; text?: string; postTitle?: string }[]) => void
}

/**
 * 답방 확인 (docs/DECISIONS.md "답방").
 * - 수동: "지금 확인"을 누르면 내 최신 글 N편을 차례로 연다.
 * - 자동: RSS 확인이 끝난 뒤, 글 나이에 따라 다시 볼 글만 숨은 웹뷰로 연다.
 * 글 목록은 내 블로그 RSS 한 번으로 알아내고, 글을 여는 것도 네이버 요청 큐를 거쳐 하나씩,
 * 사이에 3~6초를 둔다 (원칙 2). 모바일 댓글 화면을 읽기만 하고 아무것도 누르지 않는다.
 */
export class VisitorScan {
  private status: VisitScanStatus
  private waiters = new Map<string, (r: CommentsReport) => void>()
  private likeWaiters = new Map<string, (r: LikesReport) => void>()
  private cancelled = false
  private starting = false
  private rss: { blogId: string; at: number; items: RssItem[] } | null = null
  /** 지금 숨은 웹뷰. 댓글 보고는 PostSession을 거치지 않고 여기로 바로 온다 */
  private hiddenWc: WebContents | null = null

  constructor(
    private readonly db: DB,
    private readonly window: () => BrowserWindow | null,
    private readonly events: VisitorScanEvents
  ) {
    this.status = {
      running: false,
      automatic: false,
      done: 0,
      total: 0,
      found: 0,
      failed: 0,
      lastAt: repo.readSetting<string>(db, LAST_SCAN_KEY) ?? null,
      message: null
    }
    // 숨은 웹뷰의 댓글 보고는 보이는 글의 PostSession으로 보내지 않고 여기서 받는다.
    // PostSession도 sender가 보이는 웹뷰인지 먼저 보므로 숨은 웹뷰의 다른 메시지는 건드리지 않는다.
    ipcMain.on(NAVER_FRAME.comments, (e, r: CommentsReport) => {
      try {
        if (!this.hiddenWc || e.sender !== this.hiddenWc) return
        this.handleReport(r)
      } catch (err) {
        console.error('[visitor-scan] 댓글 보고 처리 실패:', err instanceof Error ? err.message : err)
      }
    })
    ipcMain.on(NAVER_FRAME.likes, (e, r: LikesReport) => {
      try {
        if (!this.hiddenWc || e.sender !== this.hiddenWc) return
        this.likeWaiters.get(r.requestId)?.(r)
      } catch (err) {
        console.error('[visitor-scan] 공감 보고 처리 실패:', err instanceof Error ? err.message : err)
      }
    })
  }

  getStatus(): VisitScanStatus {
    return this.status
  }

  private set(patch: Partial<VisitScanStatus>): void {
    this.status = { ...this.status, ...patch }
    this.events.status(this.status)
  }

  cancel(): void {
    this.cancelled = true
  }

  /** PostSession이 받은 댓글 보고 중 이 스캔이 기다리는 것이면 넘겨받는다 (보이는 웹뷰에서 온 것) */
  handleReport(r: CommentsReport): void {
    if (r.requestId) this.waiters.get(r.requestId)?.(r)
  }

  /** RSS 확인이 끝난 뒤 부르는 자동 확인. 조건이 아니면 조용히 넘어간다. */
  async runAutomatic(): Promise<void> {
    try {
      await this.run({ automatic: true })
    } catch (err) {
      console.error('[visitor-scan] 자동 확인 실패:', err instanceof Error ? err.message : err)
    }
  }

  async run(opts: { automatic?: boolean } = {}): Promise<void> {
    if (this.status.running || this.starting) return
    this.starting = true
    const automatic = opts.automatic === true
    let hidden: HiddenNaverView | null = null
    try {
      const settings = getSettings(this.db)
      const myBlogId = settings.myBlogId
      if (!myBlogId) {
        if (!automatic) {
          this.set({ automatic: false, failed: 0, message: '설정의 "내 블로그"에서 블로그 ID를 먼저 찾아 주세요.', diag: null })
        }
        return
      }
      if (automatic) {
        if (isQuietTime(new Date(), settings.quietHours)) return
        // 로그인하지 않았으면 댓글을 읽을 수 없다. 쿠키 값은 읽지 않는다.
        if (!(await hasNaverLogin())) return
      }
      const win = this.window()
      if (!win || win.isDestroyed()) {
        if (!automatic) this.set({ automatic: false, failed: 0, message: '웹뷰가 아직 준비되지 않았어요.', diag: null })
        return
      }

      this.cancelled = false
      this.set({
        running: true,
        automatic,
        done: 0,
        total: 0,
        found: 0,
        failed: 0,
        message: automatic ? null : '내 블로그 글 목록을 읽는 중',
        diag: null
      })

      let items: RssItem[]
      try {
        items = await this.loadMyPosts(myBlogId)
      } catch {
        this.set({
          running: false,
          message: automatic ? null : '내 블로그 글 목록을 가져오지 못했어요. 인터넷 연결을 확인해 주세요.'
        })
        return
      }

      const lastScanned = this.readLastScanned()
      const posts = pickPostsToScan(items, lastScanned, new Date(), {
        replyCheckPosts: settings.replyCheckPosts,
        checkIntervalMinutes: settings.checkIntervalMinutes,
        manual: !automatic
      })
      if (posts.length === 0) {
        this.set({
          running: false,
          message: automatic
            ? null
            : '내 블로그에 아직 글이 없어요. 글을 올리면 그 글에 댓글 단 분들을 찾을 수 있어요.'
        })
        return
      }

      // 자동 확인은 새로 생긴 답방할 집만 알린다. 확인 전 상태를 먼저 적어 둔다.
      const beforePending = automatic
        ? this.returnVisits()
            .filter((v) => v.visitedAt === null)
            .map((v) => v.blogId)
        : []

      this.set({ total: posts.length, message: null })
      let found = 0
      let foundLikes = 0
      let read = 0
      let failed = 0
      let suspicious = 0
      let scannedAny = false
      const diags: unknown[] = []
      const view = new HiddenNaverView(win)
      hidden = view
      this.hiddenWc = view.webContents
      for (const p of posts) {
        if (this.cancelled) break
        let report: CommentsReport | null = null
        try {
          report = await enqueueNaverRequest(() => this.scanOne(view, myBlogId, p.logNo))
        } catch {
          report = null
        }
        scannedAny = true
        // 실패한 글도 시각은 남긴다. 안 그러면 자동 확인이 같은 글을 매번 다시 연다.
        lastScanned[p.logNo] = new Date().toISOString()
        // 댓글 목록은 있는데 한 명도 알아보지 못했으면 (선택자나 링크 모양이 바뀐 경우) 진단에 남긴다
        const missed =
          report?.state === 'comments' &&
          report.comments.length === 0 &&
          (report.diag?.items ?? 0) > 0 &&
          Object.keys(report.diag?.skipped ?? {}).some((k) => k !== 'mine' && k !== 'reply' && k !== 'deleted')
        if (missed) suspicious++
        if (!report || report.state !== 'comments' || missed) {
          diags.push({ post: posts.indexOf(p) + 1, state: report?.state ?? 'timeout', ...(report?.diag ?? {}) })
        }
        const postTitle = report?.title || p.title
        if (report?.state === 'comments') {
          // 글을 여는 사이 PostSession도 같은 댓글을 저장할 수 있어서, 새로 저장한 수가 아니라 읽은 수를 센다
          repo.upsertVisitorComments(
            this.db,
            report.comments.map((c) => ({ ...c, postTitle }))
          )
          this.events.visitorComments(
            report.comments.map((c) => ({ blogId: c.blogId, nick: c.nick, text: c.text, postTitle }))
          )
          found += report.comments.length
          read++
          this.events.dataChanged()
        } else {
          failed++
        }

        // 같은 큐(3~6초 간격)로 이 글의 공감한 블로거 목록도 읽는다 (아무것도 누르지 않는다)
        if (!this.cancelled) {
          let likesReport: LikesReport | null = null
          try {
            likesReport = await enqueueNaverRequest(() => this.scanLikesOne(view, myBlogId, p.logNo))
          } catch {
            likesReport = null
          }
          if (likesReport?.state === 'likes' && likesReport.likes.length > 0) {
            repo.upsertVisitorLikes(this.db, p.logNo, postTitle, likesReport.likes)
            foundLikes += likesReport.likes.length
            this.events.dataChanged()
          }
        }
        this.set({ done: this.status.done + 1, found: found + foundLikes, failed })
      }

      if (scannedAny) repo.writeSetting(this.db, LAST_SCANNED_POSTS_KEY, lastScanned)
      const lastAt = new Date().toISOString()
      repo.writeSetting(this.db, LAST_SCAN_KEY, lastAt)
      const tail =
        (failed > 0 ? ` ${failed}편은 댓글을 읽지 못했어요.` : '') +
        (suspicious > 0 ? ` ${suspicious}편은 댓글이 있는데 댓글 단 분을 알아보지 못했어요.` : '')
      const summary =
        found > 0 && foundLikes > 0
          ? `글 ${read}편에서 댓글 ${found}개, 공감 ${foundLikes}개를 읽었어요.`
          : found > 0
            ? `글 ${read}편에서 다른 분이 단 댓글 ${found}개를 읽었어요.`
            : foundLikes > 0
              ? `글 ${read}편에서 공감 ${foundLikes}개를 읽었어요.`
              : read > 0
                ? `글 ${read}편을 확인했어요. 다른 분이 남긴 댓글이나 공감은 없어요.`
                : ''
      const head = automatic ? '' : this.cancelled ? '중간에 멈췄어요.' : summary
      const diag = diags.length > 0 ? JSON.stringify({ app: app.getVersion(), at: lastAt, posts: diags }) : null
      this.set({
        running: false,
        lastAt,
        failed,
        // 자동 확인은 성공 문구를 남기지 않는다. 실패했을 때만 알린다.
        message: automatic ? (failed > 0 || suspicious > 0 ? tail.trim() : null) : (head + tail).trim(),
        diag
      })

      if (automatic) {
        const fresh = pickNewPendingVisits(beforePending, this.returnVisits())
        if (fresh.length > 0) this.events.newPendingVisits(fresh)
      }
    } catch (err) {
      // 예상하지 못한 오류가 나도 진행 상태가 남지 않게 한다. 자동 확인은 조용히 넘긴다.
      this.set({
        running: false,
        automatic,
        message: automatic ? null : '답방 확인 중 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.'
      })
      console.error('[visitor-scan] 확인 실패:', err instanceof Error ? err.message : err)
    } finally {
      this.hiddenWc = null
      if (hidden) hidden.close()
      this.starting = false
    }
  }

  private async loadMyPosts(myBlogId: string): Promise<RssItem[]> {
    const cached = this.rss
    if (cached && cached.blogId === myBlogId && Date.now() - cached.at < RSS_REUSE_MS) return cached.items
    const res = await fetchRss(myBlogId, { etag: null, lastModified: null })
    const items = res.kind === 'ok' ? res.feed.items : []
    this.rss = { blogId: myBlogId, at: Date.now(), items }
    return items
  }

  private readLastScanned(): Record<string, string> {
    const saved = repo.readSetting<Record<string, string>>(this.db, LAST_SCANNED_POSTS_KEY)
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? { ...saved } : {}
  }

  /** 내 글 하나의 모바일 댓글 화면을 숨은 웹뷰로 열고, 댓글을 읽어 달라고 한다 (누르는 것 없음) */
  private scanOne(view: HiddenNaverView, myBlogId: string, logNo: string): Promise<CommentsReport | null> {
    view.load(mobileCommentsUrl(myBlogId, logNo))
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const req: ScanCommentsRequest = { requestId, logNo }
    return new Promise((resolve) => {
      const done = (r: CommentsReport | null): void => {
        clearTimeout(timer)
        clearInterval(tick)
        this.waiters.delete(requestId)
        resolve(r)
      }
      const timer = setTimeout(() => done(null), POST_TIMEOUT_MS)
      // 글 프레임이 언제 뜰지 몰라 자주 보낸다. 같은 프레임 안의 메시지라 네이버로 가는 요청은 아니다. preload는 한 번만 답한다.
      const tick = setInterval(() => {
        for (const f of view.webContents.mainFrame.framesInSubtree as WebFrameMain[]) {
          try {
            f.send(NAVER_FRAME.scanComments, req)
          } catch {
            // 사라진 프레임
          }
        }
      }, 400)
      this.waiters.set(requestId, done)
    })
  }

  /** 내 글 하나의 공감한 블로거 목록 화면을 숨은 웹뷰로 열고 읽어 달라고 한다 (누르는 것 없음) */
  private scanLikesOne(view: HiddenNaverView, myBlogId: string, logNo: string): Promise<LikesReport | null> {
    view.load(sympathyListUrl(myBlogId, logNo))
    const requestId = `like-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const req: ScanLikesRequest = { requestId, logNo }
    return new Promise((resolve) => {
      const done = (r: LikesReport | null): void => {
        clearTimeout(timer)
        clearInterval(tick)
        this.likeWaiters.delete(requestId)
        resolve(r)
      }
      const timer = setTimeout(() => done(null), 20_000)
      const tick = setInterval(() => {
        for (const f of view.webContents.mainFrame.framesInSubtree as WebFrameMain[]) {
          try {
            f.send(NAVER_FRAME.scanLikes, req)
          } catch {
            // 사라진 프레임
          }
        }
      }, 400)
      this.likeWaiters.set(requestId, done)
    })
  }

  /** 답방할 집: 최근 내 글에 댓글을 달거나 공감한 사람 (답방 완료 포함) */
  returnVisits(): ReturnVisitItem[] {
    const since = new Date(Date.now() - RETURN_VISIT_DAYS * 86_400_000).toISOString()
    const { visitors, myComments, visitorLikes, myLikes } = repo.returnVisitInputs(this.db, since)
    const myBlogId = getSettings(this.db).myBlogId
    return pickReturnVisits(visitors, myComments, myBlogId, new Date(), RETURN_VISIT_DAYS, visitorLikes, myLikes).map(
      (r) => {
        const n = repo.findNeighborByBlogId(this.db, r.blogId)
        return { ...r, neighborId: n?.id ?? null, name: n ? n.honorific || n.name : r.nick || r.blogId }
      }
    )
  }
}