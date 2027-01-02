import { VisitorScan } from './visitor-scan'
import { join } from 'node:path'
import { app, BrowserWindow, Notification, session, shell, type Tray } from 'electron'
import { parsePostRef, postUrl, switchWebviewUrlMode } from '@shared/blog-id'
import { blogHomeId } from '@shared/buddy'
import { IPC } from '@shared/ipc'
import { NAVER_PARTITION } from '@shared/policy'
import { buildRollView, lastCommentMap, roundOrder } from '@shared/roll'
import { isSameDay } from '@shared/format'
import { isQuietTime, summarizeNewPosts } from '@shared/schedule'
import type { Post, ReturnVisitItem, Settings } from '@shared/types'
import { toChromeUserAgent } from '@shared/user-agent'
import { BuddyAddController } from './buddy-add'
import { closeDb, getDb } from './db'
import { registerIpc } from './ipc'
import { NeighborImport } from './neighbor-import'
import { NaverView } from './naver-view'
import { PostSession } from './post-session'
import { resourcePath } from './paths'
import * as repo from './repo'
import { RssChecker } from './rss-checker'
import { getSettings, updateSettings } from './settings'
import { StyleService } from './style'
import { Updater } from './updater'
import { createTray, setTrayPending } from './tray'

const isMac = process.platform === 'darwin'
const COVER = '#2E5944' // 공책 표지 초록 (renderer tokens.css와 맞춘다)
const START_HIDDEN_FLAG = '--hidden'
/** 앱을 켠 뒤 첫 자동 답방 확인을 부르기까지 기다리는 시간 */
const STARTUP_VISIT_DELAY_MS = 30_000

let mainWindow: BrowserWindow | null = null
let naverView: NaverView | null = null
let postSession: PostSession | null = null
let tray: Tray | null = null
let checker: RssChecker | null = null
let visitorScan: VisitorScan | null = null
let buddyAdd: BuddyAddController | null = null
let updater: Updater | null = null
let quitting = false
/** 앱을 켠 뒤 한 번 자동 답방 확인을 부르는 타이머 */
let startupVisitTimer: NodeJS.Timeout | null = null
/** "내 블로그 찾기"를 누른 뒤 블로그 홈 주소에 도착하기를 기다리는 중 (기한) */
let findingMyBlogUntil = 0
const MY_BLOG_URL = 'https://blog.naver.com/MyBlog.naver'

function send(channel: string, ...args: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args)
}

function showWindow(): void {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  updater?.checkIfStale()
}

function createMainWindow(startHidden: boolean): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1200,
    minHeight: 760,
    show: false,
    title: '마실',
    icon: resourcePath('icon.png'),
    backgroundColor: COVER,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac ? {} : { titleBarOverlay: { color: COVER, symbolColor: '#E7EFE9', height: 52 } }),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  if (!startHidden) win.once('ready-to-show', () => win.show())

  // X 버튼은 트레이로 숨긴다. 완전 종료는 트레이 메뉴 "종료".
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    win.hide()
  })

  // 앱 화면에서 외부 링크는 기본 브라우저로. 앱 창 자체는 다른 곳으로 이동하지 않는다.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) {
    void win.loadURL(devUrl)
  } else {
    void win.loadFile(join(__dirname, '../renderer/index.html'))
  }
  return win
}

/** 네이버용 persist 세션: 일반 크롬 UA로 바꾼다(Electron 문자열 제거). */
function prepareNaverSession(): void {
  const naver = session.fromPartition(NAVER_PARTITION)
  naver.setUserAgent(toChromeUserAgent(naver.getUserAgent(), app.getName()))
}

function refreshPending(): void {
  if (!tray) return
  // 출석부, 마실 모드와 같은 규칙으로 센다
  const db = getDb()
  const view = buildRollView({
    posts: repo.listRollPosts(db),
    visits: visitorScan?.returnVisits() ?? [],
    newestPosts: repo.newestPostPerBlog(db),
    lastComments: lastCommentMap(repo.listNeighbors(db)),
    sort: 'newest'
  })
  setTrayPending(tray, roundOrder(view).length)
}

function dataChanged(): void {
  send(IPC.evDataChanged)
  refreshPending()
}

function openPost(postId: number): void {
  const db = getDb()
  const post = repo.getPost(db, postId)
  if (!post || !naverView) return
  const mode = getSettings(db).webviewMode
  naverView.load(postUrl(post.blogId, post.logNo, mode))
  repo.applyPostEvent(db, postId, 'open')
  send(IPC.evSelectPost, postId)
  dataChanged()
}

/** 웹뷰에서 사용자가 직접 이웃 글로 이동해도 읽음으로 처리한다 */
function findMyBlog(): void {
  findingMyBlogUntil = Date.now() + 5 * 60_000 // 로그인을 거치는 시간까지
  naverView?.load(MY_BLOG_URL)
}

function onNaverNavigate(url: string): void {
  if (findingMyBlogUntil > Date.now()) {
    const id = blogHomeId(url)
    if (id) {
      findingMyBlogUntil = 0
      const db = getDb()
      const next = updateSettings(db, { myBlogId: id })
      // 내 블로그를 찾았으면 예전에 후보로 들어갔던 내 블로그를 빼고, 비이웃 댓글을 채운다
      repo.deleteBuddyCandidate(db, id)
      repo.backfillBuddyCandidatesFromVisitors(db, id)
      buddyAdd?.onSettingsChanged(next)
      if (buddyAdd) send(IPC.evBuddy, buddyAdd.getState())
      send(IPC.evSettings, next)
    }
  }
  buddyAdd?.onNavigate(url)
  const ref = parsePostRef(url)
  postSession?.onNavigate(ref)
  if (!ref) return
  const db = getDb()
  const post = repo.findPostByLogNo(db, ref.blogId, ref.logNo)
  if (!post || post.status !== 'new') return
  repo.applyPostEvent(db, post.id, 'open')
  send(IPC.evSelectPost, post.id)
  dataChanged()
}

function notifyNewPosts(posts: Post[]): void {
  dataChanged()
  const settings = getSettings(getDb())
  if (isQuietTime(new Date(), settings.quietHours) || !Notification.isSupported()) return
  // 오늘 이미 댓글을 남긴 이웃의 글은 출석부에 나오지 않으므로 알리지도 않는다
  const last = lastCommentMap(repo.listNeighbors(getDb()))
  const fresh = posts.filter((p) => !isSameDay(last.get(p.blogId) ?? ''))
  const summary = summarizeNewPosts(fresh.map((p) => p.neighborName))
  if (!summary) return
  const first = [...fresh].sort((a, b) => a.publishedAt.localeCompare(b.publishedAt))[0]
  const n = new Notification({ title: summary.title, body: summary.body, icon: resourcePath('icon-256.png'), silent: false })
  n.on('click', () => {
    showWindow()
    if (first) openPost(first.id)
  })
  n.show()
}

/** 자동 답방 확인으로 새로 생긴 답방할 집 알림. 새 글 알림과 같은 방식으로 하나만 띄운다. */
function notifyNewVisits(items: ReturnVisitItem[]): void {
  dataChanged()
  const settings = getSettings(getDb())
  if (items.length === 0 || isQuietTime(new Date(), settings.quietHours) || !Notification.isSupported()) return
  const call = (name: string): string => (name.endsWith('님') ? name : `${name} 님`)
  const subject = (name: string): string => (name.endsWith('님') ? `${name}이` : `${name} 님이`)
  const body =
    items.length === 1
      ? `${subject(items[0].name)} 내 글에 댓글을 남겼어요`
      : `${call(items[0].name)} 외 ${items.length - 1}곳이 내 글에 댓글을 남겼어요`
  const n = new Notification({
    title: '답방할 집이 생겼어요',
    body,
    icon: resourcePath('icon-256.png'),
    silent: false
  })
  n.on('click', () => showWindow())
  n.show()
}

function applyLoginItem(s: Settings): void {
  if (!app.isPackaged) return // 개발 중에는 시작 프로그램에 등록하지 않는다
  app.setLoginItemSettings({ openAtLogin: s.launchAtLogin, args: [START_HIDDEN_FLAG] })
}

// 개발·테스트용: 실제 데이터와 분리된 폴더로 실행 (배포본에서는 무시)
if (!app.isPackaged && process.env['MASIL_USER_DATA']) app.setPath('userData', process.env['MASIL_USER_DATA'])

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', showWindow)

  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('com.minipaper.masil')
    const db = getDb()
    prepareNaverSession()
    // 예전에 답방 확인으로 읽어 둔 비이웃 댓글을 후보함에 채운다 (추가 요청 없음)
    repo.backfillBuddyCandidatesFromVisitors(db, getSettings(db).myBlogId)

    const startHidden = process.argv.includes(START_HIDDEN_FLAG)
    mainWindow = createMainWindow(startHidden)
    naverView = new NaverView(mainWindow, (s) => send(IPC.evNaverState, s), onNaverNavigate)
    postSession = new PostSession(db, () => naverView?.webContents ?? null, {
      currentPost: (p) => send(IPC.evCurrentPost, p),
      drafts: (s) => send(IPC.evDrafts, s),
      commentsChanged: (blogId) => send(IPC.evCommentsChanged, blogId),
      commentConfirmed: (blogId, logNo) => {
        send(IPC.evCommentConfirmed, { blogId, logNo })
        style.maybePropose()
      },
      dataChanged,
      replies: (s) => send(IPC.evReplies, s),
      commentsReport: (r) => visits.handleReport(r),
      visitorComments: (rows) => buddy.onVisitorComments(rows),
      commentersFound: (r) => buddy.onCommentersFound(r)
    })
    const buddy = (buddyAdd = new BuddyAddController({
      db,
      naver: () => naverView,
      emit: (s) => send(IPC.evBuddy, s),
      settingsChanged: (s) => send(IPC.evSettings, s)
    }))
    const visits = (visitorScan = new VisitorScan(db, () => mainWindow, {
      status: (s) => send(IPC.evVisitStatus, s),
      dataChanged,
      newPendingVisits: notifyNewVisits,
      visitorComments: (rows) => buddy.onVisitorComments(rows)
    }))
    const style = new StyleService(db, (s) => send(IPC.evStyle, s))
    const importer = new NeighborImport(
      db,
      () => naverView?.webContents ?? null,
      (p) => send(IPC.evImportProgress, p),
      dataChanged
    )

    checker = new RssChecker(db, {
      onStatus: (s) => send(IPC.evCheckStatus, s),
      onNewPosts: notifyNewPosts,
      onCycleFinished: () => void visits.runAutomatic()
    })

    updater = new Updater(
      () => mainWindow,
      () => {
        quitting = true // 트레이로 숨기지 않고 실제로 종료되게
      },
      (s) => send(IPC.evUpdate, s)
    )

    registerIpc({
      db,
      checker,
      naver: () => naverView,
      postSession: () => postSession,
      dataChanged,
      openPost,
      onSettingsChanged: (s) => {
        checker?.reschedule()
        postSession?.onSettingsChanged()
        buddy.onSettingsChanged(s)
        if (s.myBlogId) repo.deleteBuddyCandidate(db, s.myBlogId)
        repo.backfillBuddyCandidatesFromVisitors(db, s.myBlogId)
        send(IPC.evBuddy, buddy.getState())
        // 웹뷰 모드(모바일↔PC)가 바뀌었으면 현재 열린 블로그 화면도 즉시 전환한다
        const curUrl = naverView?.state().visible ? naverView.state().url : ''
        const switched = curUrl ? switchWebviewUrlMode(curUrl, s.webviewMode) : null
        if (switched) naverView?.load(switched)
        applyLoginItem(s)
      },
      style,
      importer,
      visits,
      window: () => mainWindow,
      findMyBlog,
      updater,
      buddy
    })

    tray = createTray({
      show: showWindow,
      checkNow: () => void checker?.checkAll({ force: true }),
      quit: () => {
        quitting = true
        app.quit()
      }
    })
    refreshPending()
    applyLoginItem(getSettings(db))

    checker.start()
    updater.start()

    // 앱을 켠 뒤 한 번: 첫 RSS 확인이 오래 걸려도稍后 자동으로 답방을 확인한다.
    startupVisitTimer = setTimeout(() => void visits.runAutomatic(), STARTUP_VISIT_DELAY_MS)

    app.on('activate', showWindow)
  })

  app.on('before-quit', () => {
    quitting = true
    checker?.stop()
    updater?.stop()
    if (startupVisitTimer) clearTimeout(startupVisitTimer)
  })

  app.on('will-quit', () => closeDb())

  // 창을 닫아도 트레이에 남는다. 종료는 트레이 메뉴로만.
  app.on('window-all-closed', () => undefined)
}
