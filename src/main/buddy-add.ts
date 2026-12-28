import { ipcMain, type IpcMainEvent, type WebFrameMain } from 'electron'
import { mobileBuddyAddUrl, parseBlogId } from '@shared/blog-id'
import { classifyBuddyAlert, extractBlogCandidatesFromLinks, isCollectableBrowseUrl } from '@shared/buddy'
import {
  NAVER_FRAME,
  type BrowseLinksFound,
  type BuddyFormFillResult,
  type BuddyFormState,
  type BuddyFormSubmitResult,
  type CommentersFound
} from '@shared/naver-frame'
import { pickRequestDelay } from '@shared/policy'
import type {
  BuddyAddState,
  BuddyCandidateEntry,
  BuddyCandidateStatus,
  BuddyGroup,
  Settings
} from '@shared/types'
import type { DB } from './db'
import type { NaverView } from './naver-view'
import * as repo from './repo'
import { getSettings, updateSettings } from './settings'

const STATUSES: BuddyCandidateStatus[] = ['pending', 'requested', 'unavailable', 'dismissed']

export function isBuddyCandidateStatus(value: string): value is BuddyCandidateStatus {
  return (STATUSES as string[]).includes(value)
}

export interface BuddyAddDeps {
  db: DB
  naver: () => NaverView | null
  /** renderer에 ev:buddy로 보낼 상태 */
  emit: (s: BuddyAddState) => void
  /** 그룹 목록을 배워 설정이 바뀌었을 때 (renderer의 설정도 갱신) */
  settingsChanged: (s: Settings) => void
}

/**
 * 서로이웃 후보함과 신청 도우미 (docs/DECISIONS.md "서로이웃 후보함과 신청 도우미").
 *
 * 절대 원칙:
 * - 신청서는 사용자가 "신청 열기"/"서이추 시작"을 눌렀을 때만 연다.
 * - 미리 채우기는 라디오·그룹·신청 멘트까지다. 최종 확인(a.btn_ok)은 사용자가 누른다.
 * - 후보 수집은 추가 네이버 요청 없이 이미 읽은 댓글·보이는 링크에서만 한다.
 */
export class BuddyAddController {
  private state: BuddyAddState = {
    running: false,
    mode: 'idle',
    currentBlogId: null,
    targetName: '',
    sampleComment: '',
    samplePostTitle: '',
    status: 'idle',
    message: null,
    alert: null,
    pendingCount: 0,
    position: null,
    groups: []
  }
  /** 연속 모드의 후보 순서 (시작할 때의 대기 후보) */
  private queue: string[] = []
  private index = -1
  private timer: NodeJS.Timeout | null = null
  private scanTimer: NodeJS.Timeout | null = null
  private frame: WebFrameMain | null = null
  private fillRequestId: string | null = null
  /** 현재 열린 후보에 대해 이미 폼을 채웠는지 (뒤늦은 state 재전송으로 중복 채우기 방지) */
  private filledCurrent = false
  private lastFillMissingGroup = false
  private lastScanRequestId: string | null = null
  private manualScan: { requestId: string; added: number; resolve: (r: { ok: boolean; added: number; message: string }) => void; timer: NodeJS.Timeout } | null = null
  private autoCollect: boolean

  constructor(private readonly deps: BuddyAddDeps) {
    this.autoCollect = getSettings(deps.db).buddyAdd.autoCollectBrowse
    // 보이는 웹뷰가 새 문서를 다 읽었을 때도 한 번 담는다 (검색 결과처럼 늦게 그려지는 링크 대비)
    deps.naver()?.webContents.on('did-stop-loading', () => {
      if (this.autoCollect) this.scheduleScan(500)
    })
    const listen = <T>(channel: string, fn: (e: IpcMainEvent, payload: T) => void): void => {
      ipcMain.on(channel, (e, payload: T) => {
        try {
          fn(e, payload)
        } catch (err) {
          // 로그에 이름·멘트·댓글 내용은 남기지 않는다
          console.error(`[buddy-add] ${channel} 처리 실패:`, err instanceof Error ? err.message : err)
        }
      })
    }
    listen<BuddyFormState>(NAVER_FRAME.buddyFormState, (e, s) => {
      if (this.fromVisible(e)) this.onFormState(e, s)
    })
    listen<BuddyFormFillResult>(NAVER_FRAME.buddyFormFillResult, (e, r) => {
      if (this.fromVisible(e)) this.onFillResult(r)
    })
    listen<BuddyFormSubmitResult>(NAVER_FRAME.buddyFormSubmitResult, (e, r) => {
      if (this.fromVisible(e)) this.onSubmitResult(r)
    })
    listen<BrowseLinksFound>(NAVER_FRAME.browseLinksFound, (e, r) => {
      if (this.fromVisible(e)) this.onBrowseLinks(r)
    })
  }

  private get db(): DB {
    return this.deps.db
  }

  private fromVisible(e: IpcMainEvent): boolean {
    return e.sender === this.deps.naver()?.webContents
  }

  getState(): BuddyAddState {
    return { ...this.state, pendingCount: this.pendingCount() }
  }

  private pendingCount(): number {
    return repo.listBuddyCandidates(this.db).filter((c) => c.status === 'pending').length
  }

  private emit(): void {
    this.deps.emit(this.getState())
  }

  private setState(patch: Partial<BuddyAddState>): void {
    this.state = { ...this.state, ...patch }
    this.emit()
  }

  list(): BuddyCandidateEntry[] {
    return repo.listBuddyCandidates(this.db)
  }

  addManual(input: string): { ok: boolean; message: string } {
    const blogId = parseBlogId(String(input ?? ''))
    if (!blogId) return { ok: false, message: '블로그 ID나 주소를 알아보지 못했어요.' }
    const settings = getSettings(this.db)
    if (settings.myBlogId === blogId) return { ok: false, message: '내 블로그는 후보에 넣지 않아요.' }
    if (repo.findNeighborByBlogId(this.db, blogId)) {
      return { ok: false, message: '이미 이웃 명단에 있는 블로그예요.' }
    }
    const existed = repo.getBuddyCandidate(this.db, blogId) !== null
    repo.upsertBuddyCandidates(this.db, [{ blogId, source: 'manual' }], settings.myBlogId)
    this.emit()
    return { ok: true, message: existed ? '이미 후보함에 있던 블로그예요.' : '후보함에 담았어요.' }
  }

  /** 사용자가 후보의 "신청 열기"를 눌렀을 때 (단건) */
  open(blogIdInput: string): { ok: boolean; message: string } {
    const blogId = parseBlogId(String(blogIdInput ?? ''))
    if (!blogId) return { ok: false, message: '블로그 ID를 알아보지 못했어요.' }
    const settings = getSettings(this.db)
    if (settings.myBlogId === blogId) return { ok: false, message: '내 블로그는 신청할 수 없어요.' }
    if (repo.findNeighborByBlogId(this.db, blogId)) {
      return { ok: false, message: '이미 이웃 명단에 있는 블로그예요.' }
    }
    const naver = this.deps.naver()
    if (!naver) return { ok: false, message: '웹뷰가 아직 준비되지 않았어요.' }
    this.clearTimer()
    this.queue = []
    this.index = -1
    // 후보가 아니면 수동 추가와 같은 출처로 남겨 상태(신청함 등)를 기록할 수 있게 한다
    repo.upsertBuddyCandidates(this.db, [{ blogId, source: 'manual' }], settings.myBlogId)
    this.frame = null
    this.fillRequestId = null
    this.filledCurrent = false
    this.lastFillMissingGroup = false
    const candidate = repo.getBuddyCandidate(this.db, blogId)
    this.setState({
      running: true,
      mode: 'single',
      currentBlogId: blogId,
      targetName: candidate?.name ?? '',
      sampleComment: candidate?.sampleComment ?? '',
      samplePostTitle: candidate?.samplePostTitle ?? '',
      status: 'opening',
      message: '신청 화면을 여는 중…',
      alert: null,
      position: null,
      groups: []
    })
    naver.load(mobileBuddyAddUrl(blogId))
    return { ok: true, message: '' }
  }

  /** "서이추 시작": 대기 후보를 하나씩 연다 */
  start(): void {
    const pending = repo.listBuddyCandidates(this.db).filter((c) => c.status === 'pending')
    this.clearTimer()
    if (pending.length === 0) {
      this.setState({
        running: false,
        mode: 'idle',
        currentBlogId: null,
        targetName: '',
        sampleComment: '',
        samplePostTitle: '',
        status: 'idle',
        message: '대기 중인 후보가 없어요.',
        alert: null,
        position: null
      })
      return
    }
    this.queue = pending.map((c) => c.blogId)
    this.index = 0
    this.frame = null
    this.fillRequestId = null
    this.filledCurrent = false
    this.lastFillMissingGroup = false
    this.setState({ running: true, mode: 'continuous', alert: null })
    this.openCurrent()
  }

  stop(): void {
    this.clearTimer()
    this.frame = null
    this.fillRequestId = null
    this.filledCurrent = false
    this.lastFillMissingGroup = false
    this.setState({
      running: false,
      mode: 'idle',
      currentBlogId: null,
      targetName: '',
      sampleComment: '',
      samplePostTitle: '',
      status: 'idle',
      message: '서이추를 멈췄어요.',
      alert: null,
      position: null,
      groups: []
    })
  }

  /** → 다음: 지금 후보의 상태는 그대로 두고 다음으로 */
  next(): void {
    if (!this.state.running) return
    if (this.state.mode !== 'continuous') {
      this.stop()
      return
    }
    this.advance(0)
  }

  /** S 제외하고 다음: 지금 후보를 제외(dismissed)로 표시하고 다음으로 넘긴다 */
  skip(): void {
    if (!this.state.running) return
    const cur = this.state.currentBlogId
    if (cur && repo.getBuddyCandidate(this.db, cur)?.status === 'pending') {
      repo.updateBuddyCandidateStatus(this.db, cur, 'dismissed')
      this.emit()
    }
    this.next()
  }

  setStatus(blogId: string, status: BuddyCandidateStatus, note?: string): void {
    if (!isBuddyCandidateStatus(status)) return
    if (!repo.getBuddyCandidate(this.db, blogId)) return
    repo.updateBuddyCandidateStatus(this.db, blogId, status, note)
    this.emit()
  }

  remove(blogId: string): void {
    repo.deleteBuddyCandidate(this.db, blogId)
    this.emit()
  }

  // ── 자동 수집 hooks ──

  /** 답방 확인이 읽은 내 글 댓글 (로컬에 저장된 것) */
  onVisitorComments(rows: { blogId: string; nick: string; text?: string; postTitle?: string }[]): void {
    const myBlogId = getSettings(this.db).myBlogId
    const items = rows
      .filter((r) => r.blogId && r.blogId !== myBlogId)
      .map((r) => ({
        blogId: r.blogId,
        name: r.nick,
        source: 'visitor' as const,
        sampleComment: r.text ?? '',
        samplePostTitle: r.postTitle ?? ''
      }))
    if (repo.upsertBuddyCandidates(this.db, items, myBlogId) > 0) this.emit()
  }

  /** 사용자가 연 글의 이미 펼쳐진 댓글 작성자 (PostSession이 보이는 웹뷰에서 받은 것) */
  onCommentersFound(r: CommentersFound): void {
    const myBlogId = getSettings(this.db).myBlogId
    // 내 글의 댓글은 답방(visitor) 쪽에서 이미 후보로 담는다
    if (myBlogId && r.pageBlogId === myBlogId) return
    const items = r.commenters
      .filter((c) => c.blogId && c.blogId !== myBlogId)
      .map((c) => ({
        blogId: c.blogId,
        name: c.name,
        source: 'post-comment' as const,
        sampleComment: c.comment,
        samplePostTitle: r.pageTitle
      }))
    if (repo.upsertBuddyCandidates(this.db, items, myBlogId) > 0) this.emit()
  }

  /** 보이는 웹뷰의 이동. autoCollectBrowse가 켜져 있을 때만 링크를 읽는다 */
  onNavigate(url: string): void {
    if (!this.autoCollect) return
    if (!isCollectableBrowseUrl(url)) return
    this.scheduleScan(900)
  }

  onSettingsChanged(settings: Settings): void {
    const was = this.autoCollect
    this.autoCollect = settings.buddyAdd.autoCollectBrowse
    if (!was && this.autoCollect) this.scheduleScan(200)
  }

  private scheduleScan(delayMs: number): void {
    if (this.scanTimer) clearTimeout(this.scanTimer)
    this.scanTimer = setTimeout(() => {
      this.scanTimer = null
      this.scanVisiblePage()
    }, delayMs)
  }

  /** 사용자가 "지금 화면 담기"를 눌렀을 때 지금 보이는 웹뷰(모든 프레임)의 블로그 링크를 담는다 */
  scanNow(): Promise<{ ok: boolean; added: number; message: string }> {
    const naver = this.deps.naver()
    if (!naver || naver.webContents.isDestroyed()) {
      return Promise.resolve({ ok: false, added: 0, message: '웹뷰가 아직 준비되지 않았어요.' })
    }
    const url = naver.webContents.getURL()
    if (!isCollectableBrowseUrl(url)) {
      return Promise.resolve({
        ok: false,
        added: 0,
        message: '네이버 블로그나 검색 화면을 열어 둔 상태에서 담아 주세요.'
      })
    }
    if (this.manualScan) {
      clearTimeout(this.manualScan.timer)
      this.manualScan.resolve({ ok: true, added: this.manualScan.added, message: '' })
      this.manualScan = null
    }
    const requestId = this.sendScanToFrames(naver)
    if (!requestId) {
      return Promise.resolve({ ok: false, added: 0, message: '지금 화면에서 링크를 읽지 못했어요.' })
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const active = this.manualScan
        if (!active || active.requestId !== requestId) return
        this.manualScan = null
        const n = active.added
        resolve({
          ok: true,
          added: n,
          message: n > 0 ? `새 후보 ${n}명을 담았어요.` : '새로 담을 후보가 없어요. (이미 이웃이거나 후보함에 있어요)'
        })
      }, 700)
      this.manualScan = { requestId, added: 0, resolve, timer }
    })
  }

  private scanVisiblePage(): void {
    const naver = this.deps.naver()
    if (!naver || naver.webContents.isDestroyed()) return
    const url = naver.webContents.getURL()
    if (!isCollectableBrowseUrl(url)) return
    this.sendScanToFrames(naver)
  }

  private sendScanToFrames(naver: NaverView): string | null {
    const wc = naver.webContents
    if (wc.isDestroyed()) return null
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    this.lastScanRequestId = requestId
    let sent = 0
    for (const frame of wc.mainFrame.framesInSubtree) {
      if (frame.isDestroyed()) continue
      try {
        frame.send(NAVER_FRAME.scanPageLinks, { requestId })
        sent++
      } catch {
        // 이동 중 프레임
      }
    }
    return sent > 0 ? requestId : null
  }

  private onBrowseLinks(r: BrowseLinksFound): void {
    const isManual = this.manualScan?.requestId === r.requestId
    if (!isManual && r.requestId !== this.lastScanRequestId) return
    if (/BuddyAddForm\.naver/i.test(r.url)) return
    const myBlogId = getSettings(this.db).myBlogId
    const candidates = extractBlogCandidatesFromLinks(r.links, myBlogId)
    const items = candidates.map((c) => ({ ...c, source: 'browse' as const }))
    const added = repo.upsertBuddyCandidates(this.db, items, myBlogId)
    if (isManual && this.manualScan) this.manualScan.added += added
    if (added > 0) this.emit()
  }

  // ── 신청서 상태와 미리 채우기 ──

  private onFormState(e: IpcMainEvent, s: BuddyFormState): void {
    if (s.groups.length > 0) this.learnGroups(s.groups)
    if (!this.state.running || !this.state.currentBlogId) return
    if (s.blogId && s.blogId !== this.state.currentBlogId) return
    this.frame = e.senderFrame
    if (s.state === 'login') {
      this.setState({
        status: 'error',
        message: '네이버 로그인이 필요해요. 가운데 화면에서 로그인한 뒤 다시 열어 주세요.',
        alert: null
      })
      return
    }
    if (s.state === 'alert') {
      this.handleAlert(this.state.currentBlogId, s.alert)
      return
    }
    if (s.state !== 'form') {
      this.setState({ status: 'error', message: '신청 화면을 찾지 못했어요. 잠시 뒤 다시 시도해 주세요.', alert: null })
      return
    }
    this.setState({ targetName: s.targetName || this.state.targetName, groups: s.groups })
    if (s.bothDisabled) {
      this.markUnavailable('서로이웃 미허용')
      return
    }
    // 이미 한 번 채웠으면 중복 채우기하지 않는다 (그룹이 뒤늦게 로드돼 그룹만 못 맞췄던 경우는 예외)
    if (this.filledCurrent && !this.lastFillMissingGroup) return
    this.fillCurrent()
  }

  private fillCurrent(): void {
    const blogId = this.state.currentBlogId
    if (!blogId) return
    const settings = getSettings(this.db).buddyAdd
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    this.fillRequestId = requestId
    this.filledCurrent = true
    this.setState({ status: 'filling', message: '신청 항목을 채우는 중…', alert: null })
    const req = {
      requestId,
      blogId,
      groupId: settings.groupId,
      groupName: settings.groupName,
      inviteMessage: settings.inviteMessage
    }
    const frame = this.frame
    try {
      if (frame && !frame.isDestroyed()) frame.send(NAVER_FRAME.buddyFormFill, req)
      else this.deps.naver()?.webContents.mainFrame.send(NAVER_FRAME.buddyFormFill, req)
    } catch {
      this.setState({ status: 'error', message: '신청 화면을 찾지 못했어요. 다시 열어 주세요.' })
    }
  }

  private onFillResult(r: BuddyFormFillResult): void {
    if (r.requestId !== this.fillRequestId) return
    this.fillRequestId = null
    this.lastFillMissingGroup = r.outcome === 'no-group'
    if (r.outcome === 'both-disabled') {
      this.markUnavailable('서로이웃 미허용')
      return
    }
    if (r.outcome === 'filled' || r.outcome === 'no-group') {
      const message =
        r.outcome === 'filled'
          ? '신청 항목을 채웠어요.'
          : '멘트까지 채웠어요. 설정한 그룹을 찾지 못해 그룹은 그대로 뒀어요.'
      this.setState({ status: 'filled', message, alert: null })
      return
    }
    if (r.outcome === 'login') {
      this.setState({ status: 'error', message: '네이버 로그인이 필요해요. 가운데 화면에서 로그인해 주세요.' })
      return
    }
    this.setState({
      status: 'error',
      message:
        r.outcome === 'no-form'
          ? '신청 화면을 찾지 못했어요. 잠시 뒤 다시 시도해 주세요.'
          : '신청 항목을 다 채우지 못했어요. 가운데 화면에서 확인해 주세요.'
    })
  }

  private onSubmitResult(r: BuddyFormSubmitResult): void {
    if (!this.state.running || !this.state.currentBlogId || r.blogId !== this.state.currentBlogId) return
    if (r.outcome === 'alert') {
      this.handleAlert(r.blogId, r.alert)
      return
    }
    repo.updateBuddyCandidateStatus(this.db, r.blogId, 'requested', '')
    this.setState({ status: 'completed', alert: null, message: '서로이웃 신청을 확인했어요.' })
    if (this.state.mode === 'continuous') this.advance(1500)
  }

  /** 네이버 #_alertLayer 문구에 따라 이미 신청함/불가/한도 초과를 나눠 처리한다 */
  private handleAlert(blogId: string, alert: string): void {
    const clean = alert.replace(/\s+/g, ' ').trim().slice(0, 120)
    const kind = classifyBuddyAlert(clean)
    if (kind === 'already-requested') {
      repo.updateBuddyCandidateStatus(this.db, blogId, 'requested', clean || '이미 신청함')
      this.setState({ status: 'alert', alert: clean, message: clean || '이미 서로이웃 신청한 블로그예요.' })
      if (this.state.mode === 'continuous') this.advance(pickRequestDelay())
      return
    }
    if (kind === 'unavailable') {
      this.markUnavailable(clean || '서로이웃 불가')
      return
    }
    // 하루 한도 초과·보안문자 등은 후보 상태를 바꾸지 않고 멈춰 사용자가 직접 보게 한다
    this.clearTimer()
    this.setState({
      status: 'alert',
      alert: clean,
      message: clean || '신청이 완료되지 않았어요. 가운데 화면의 안내를 확인해 주세요.'
    })
  }

  private markUnavailable(note = '서로이웃 미허용'): void {
    const blogId = this.state.currentBlogId
    if (blogId) repo.updateBuddyCandidateStatus(this.db, blogId, 'unavailable', note)
    this.setState({
      status: 'unavailable',
      alert: null,
      message: note === '서로이웃 미허용' ? '서로이웃 신청을 받지 않는 블로그예요.' : note
    })
    // 연속 모드에서 불가능한 블로그를 자동으로 넘길 때는 요청이 몰리지 않게 3~6초 쉰다
    if (this.state.mode === 'continuous') this.advance(pickRequestDelay())
  }

  private advance(delayMs: number): void {
    this.clearTimer()
    if (this.state.mode !== 'continuous') return
    this.timer = setTimeout(() => {
      this.timer = null
      this.index++
      this.openCurrent()
    }, delayMs)
  }

  private openCurrent(): void {
    if (this.state.mode !== 'continuous') return
    const naver = this.deps.naver()
    while (this.index < this.queue.length) {
      const blogId = this.queue[this.index]!
      const candidate = repo.getBuddyCandidate(this.db, blogId)
      if (!candidate || candidate.status !== 'pending' || repo.findNeighborByBlogId(this.db, blogId)) {
        this.index++
        continue
      }
      this.frame = null
      this.fillRequestId = null
      this.filledCurrent = false
      this.lastFillMissingGroup = false
      this.setState({
        running: true,
        mode: 'continuous',
        currentBlogId: blogId,
        targetName: candidate.name,
        sampleComment: candidate.sampleComment,
        samplePostTitle: candidate.samplePostTitle,
        status: 'opening',
        message: '신청 화면을 여는 중…',
        alert: null,
        position: { index: this.index + 1, total: this.queue.length },
        groups: []
      })
      if (!naver) {
        this.setState({ running: false, mode: 'idle', status: 'error', message: '웹뷰가 아직 준비되지 않았어요.' })
        return
      }
      naver.load(mobileBuddyAddUrl(blogId))
      return
    }
    this.clearTimer()
    this.setState({
      running: false,
      mode: 'idle',
      currentBlogId: null,
      targetName: '',
      sampleComment: '',
      samplePostTitle: '',
      status: 'idle',
      message: '대기 중인 후보를 다 확인했어요.',
      alert: null,
      position: null,
      groups: []
    })
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /** 신청서를 열 때 읽은 그룹 목록을 설정에 저장한다 (다음 신청부터 드롭다운으로 고를 수 있게) */
  private learnGroups(groups: BuddyGroup[]): void {
    const cur = getSettings(this.db)
    const merged = [...cur.buddyAdd.knownGroups]
    let changed = false
    for (const g of groups) {
      const at = merged.findIndex((x) => x.id === g.id)
      if (at < 0) {
        merged.push({ id: g.id, name: g.name })
        changed = true
      } else if (merged[at]!.name !== g.name) {
        merged[at] = { id: g.id, name: g.name }
        changed = true
      }
    }
    let groupId = cur.buddyAdd.groupId
    let groupName = cur.buddyAdd.groupName
    if (groupId) {
      const selected = merged.find((g) => g.id === groupId)
      if (selected && selected.name !== groupName) {
        groupName = selected.name
        changed = true
      }
    } else if (groupName) {
      // 그룹 이름만 미리 적어 둔 경우 실제 그룹 ID와 연결한다
      const byName = merged.find((g) => g.name.trim() === groupName.trim())
      if (byName) {
        groupId = byName.id
        groupName = byName.name
        changed = true
      }
    }
    if (!changed) return
    const next = updateSettings(this.db, {
      buddyAdd: { ...cur.buddyAdd, knownGroups: merged, groupId, groupName }
    })
    this.deps.settingsChanged(next)
  }
}