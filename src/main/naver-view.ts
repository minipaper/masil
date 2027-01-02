import { join } from 'node:path'
import { app, BrowserWindow, WebContentsView, session, shell } from 'electron'
import { NAVER_PARTITION } from '@shared/policy'
import type { NaverNav } from '@shared/ipc'
import type { NaverViewState, Rect, WebviewMode } from '@shared/types'
import { toChromeUserAgent } from '@shared/user-agent'

const LOGIN_URL = 'https://nid.naver.com/nidlogin.login?mode=form&url=https%3A%2F%2Fm.blog.naver.com%2F'
const HOME_URL_MOBILE = 'https://m.blog.naver.com/'
const HOME_URL_PC = 'https://blog.naver.com/'

function isNaverHost(url: string): boolean {
  try {
    const h = new URL(url).hostname
    return h === 'naver.com' || h.endsWith('.naver.com')
  } catch {
    return false
  }
}

/** 보이는 블로그 창과 숨은 답방 확인 창이 함께 쓰는 웹뷰 설정 */
export function naverWebPreferences(): Electron.WebPreferences {
  return {
    partition: NAVER_PARTITION,
    preload: join(__dirname, '../preload/naver.js'),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    // 본문과 댓글이 mainFrame iframe 안에 있어서 하위 프레임에도 preload를 넣는다
    nodeIntegrationInSubFrames: true
  }
}

/** 로그인 여부는 세션 쿠키 존재로만 판단한다. 쿠키 값이나 비밀번호는 읽지 않는다. */
export async function hasNaverLogin(): Promise<boolean> {
  const cookies = await session.fromPartition(NAVER_PARTITION).cookies.get({ name: 'NID_AUT' })
  return cookies.length > 0
}

/**
 * 답방 확인이 쓰는 숨은 웹뷰. 보이는 NaverView와 같은 세션·preload·UA를 쓰고,
 * 화면에 보이지 않고 소리도 나지 않는다. 확인이 시작될 때 만들고 끝나면 없앤다.
 */
export class HiddenNaverView {
  readonly view: WebContentsView
  private closed = false

  constructor(private readonly win: BrowserWindow) {
    this.view = new WebContentsView({
      // 숨겨도 댓글 목록이 제때 그려지도록 타이머를 늦추지 않는다
      webPreferences: { ...naverWebPreferences(), backgroundThrottling: false }
    })
    this.view.setBackgroundColor('#ffffff')
    this.view.setVisible(false)
    const wc = this.view.webContents
    wc.setAudioMuted(true)
    const ses = session.fromPartition(NAVER_PARTITION)
    wc.setUserAgent(toChromeUserAgent(ses.getUserAgent(), app.getName()))
    // 숨은 창에서는 새 창을 열지 않는다
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.contentView.addChildView(this.view)
  }

  get webContents(): Electron.WebContents {
    return this.view.webContents
  }

  load(url: string): void {
    void this.view.webContents.loadURL(url).catch(() => undefined)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    try {
      if (!this.win.isDestroyed()) this.win.contentView.removeChildView(this.view)
    } catch {
      // 이미 창에서 떨어져 나감
    }
    try {
      this.view.webContents.close()
    } catch {
      // 이미 닫힘
    }
  }
}

/**
 * 가운데 블로그 패널. 앱 창 위에 WebContentsView로 붙이고,
 * 위치와 크기는 renderer가 가운데 영역의 좌표를 보내 맞춘다.
 * 로그인은 사용자가 이 화면에서 직접 하고, 세션은 persist:naver에 남는다.
 */
export class NaverView {
  readonly view: WebContentsView
  private hasContent = false
  private hiddenByApp = false
  private bounds: Rect | null = null
  private loggedIn = false

  constructor(
    private readonly win: BrowserWindow,
    private readonly emit: (s: NaverViewState) => void,
    private readonly onNavigate: (url: string) => void
  ) {
    this.view = new WebContentsView({ webPreferences: naverWebPreferences() })
    this.view.setBackgroundColor('#ffffff')
    this.view.setVisible(false)
    win.contentView.addChildView(this.view)

    const wc = this.view.webContents
    wc.setWindowOpenHandler(({ url }) => {
      if (isNaverHost(url)) void wc.loadURL(url)
      else if (/^https?:\/\//.test(url)) void shell.openExternal(url)
      return { action: 'deny' }
    })
    const push = (): void => this.pushState()
    wc.on('did-start-loading', push)
    wc.on('did-stop-loading', push)
    wc.on('page-title-updated', push)
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame) this.onNavigate(url)
      push()
    })
    wc.on('did-navigate', (_e, url) => {
      this.onNavigate(url)
      void this.refreshLogin().then(push)
    })

    void this.refreshLogin()
  }

  get webContents(): Electron.WebContents {
    return this.view.webContents
  }

  load(url: string): void {
    this.hasContent = true
    this.applyVisibility()
    void this.view.webContents.loadURL(url)
  }

  nav(action: NaverNav, mode: WebviewMode = 'mobile'): void {
    const wc = this.view.webContents
    switch (action) {
      case 'back':
        if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
        break
      case 'forward':
        if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
        break
      case 'reload':
        wc.reload()
        break
      case 'login':
        this.load(LOGIN_URL)
        break
      case 'home':
        this.load(mode === 'mobile' ? HOME_URL_MOBILE : HOME_URL_PC)
        break
    }
  }

  setBounds(rect: Rect): void {
    this.bounds = {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.max(0, Math.round(rect.width)),
      height: Math.max(0, Math.round(rect.height))
    }
    this.view.setBounds(this.bounds)
    this.applyVisibility()
  }

  /** 앱 화면의 모달(설정 등)이 열려 있으면 웹뷰를 잠시 숨긴다. WebContentsView는 항상 DOM 위에 그려지기 때문. */
  setHidden(hidden: boolean): void {
    this.hiddenByApp = hidden
    this.applyVisibility()
  }

  state(): NaverViewState {
    const wc = this.view.webContents
    return {
      visible: this.isVisible(),
      url: wc.getURL(),
      title: wc.getTitle(),
      loading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      loggedIn: this.loggedIn
    }
  }

  private async refreshLogin(): Promise<void> {
    this.loggedIn = await hasNaverLogin()
  }

  private isVisible(): boolean {
    return this.hasContent && !this.hiddenByApp && this.bounds !== null && this.bounds.width > 0
  }

  private applyVisibility(): void {
    this.view.setVisible(this.isVisible())
    this.pushState()
  }

  private pushState(): void {
    if (!this.win.isDestroyed()) this.emit(this.state())
  }
}
