import type { VisitorScan } from './visitor-scan'
import { ipcMain } from 'electron'
import { addressToUrl, blogHomeUrl, parseBlogId, postUrl } from '@shared/blog-id'
import { IPC, type NaverNav } from '@shared/ipc'
import type { BrowserWindow } from 'electron'
import type { AddNeighborResult, BuddyCandidatePageQuery, BuddyCandidateStatus, NeighborPatch, Rect, Settings } from '@shared/types'
import { app } from 'electron'
import { exportData, importData } from './backup'
import type { Updater } from './updater'
import { buddyPageUrl, type NeighborImport } from './neighbor-import'
import type { StyleService } from './style'
import type { DB } from './db'
import { describeAiError, listModels, testConnection } from './ai'
import { fetchLatestPostLogNo } from './naver-request'
import type { NaverView } from './naver-view'
import type { PostSession } from './post-session'
import { isBuddyCandidateStatus, type BuddyAddController } from './buddy-add'
import * as repo from './repo'
import { registerNeighbor, type RssChecker } from './rss-checker'
import { getApiKey, getSettings, setApiKey, updateSettings } from './settings'

interface Ctx {
  db: DB
  checker: RssChecker
  naver: () => NaverView | null
  postSession: () => PostSession | null
  /** 이웃·글 목록이 바뀌었음을 renderer에 알린다 */
  dataChanged: () => void
  openPost: (postId: number) => void
  onSettingsChanged: (s: Settings) => void
  style: StyleService
  importer: NeighborImport
  visits: VisitorScan
  window: () => BrowserWindow | null
  /** 웹뷰에서 "내 블로그"를 열어 ID를 알아낸다 */
  findMyBlog: () => void
  updater: Updater
  buddy: BuddyAddController
}

const REASON_TEXT: Record<'duplicate' | 'not-found' | 'network' | 'self', string> = {
  self: '내 블로그는 이웃으로 등록하지 않아도 돼요.',
  duplicate: '이미 등록한 이웃이에요.',
  'not-found': '블로그를 찾지 못했어요. ID나 주소를 확인해 주세요.',
  network: '네이버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.'
}

export function registerIpc(ctx: Ctx): void {
  const { db } = ctx

  ipcMain.handle(IPC.neighborsList, () => repo.listNeighbors(db))

  ipcMain.handle(IPC.neighborsAdd, async (_e, input: string): Promise<AddNeighborResult> => {
    const blogId = parseBlogId(String(input ?? ''))
    if (!blogId) return { ok: false, reason: 'invalid', message: '블로그 ID나 주소를 알아보지 못했어요.' }
    const res = await registerNeighbor(db, blogId)
    if (!res.ok) return { ok: false, reason: res.reason, message: REASON_TEXT[res.reason] }
    // 그 블로그 글을 보고 있다면 이미 읽은 닉네임을 바로 쓴다
    const nick = ctx.postSession()?.authorNickOf(blogId)
    if (nick) repo.setNaverNick(db, blogId, nick)
    ctx.dataChanged()
    const neighbor = repo.getNeighbor(db, res.id)
    return neighbor ? { ok: true, neighbor } : { ok: false, reason: 'network', message: REASON_TEXT.network }
  })

  ipcMain.handle(IPC.neighborsUpdate, (_e, id: number, patch: NeighborPatch) => {
    repo.updateNeighbor(db, id, patch)
    ctx.dataChanged()
    return repo.getNeighbor(db, id)
  })

  ipcMain.handle(IPC.neighborsRemove, (_e, id: number) => {
    repo.deleteNeighbor(db, id)
    ctx.dataChanged()
  })

  ipcMain.handle(IPC.postsList, () => repo.listRollPosts(db))

  ipcMain.handle(IPC.postsNewestPerBlog, () => repo.newestPostPerBlog(db))

  ipcMain.handle(IPC.postsOpen, (_e, id: number) => ctx.openPost(id))

  ipcMain.handle(IPC.postsSkip, (_e, id: number) => {
    const post = repo.applyPostEvent(db, id, 'skip')
    ctx.dataChanged()
    return post
  })

  ipcMain.handle(
    IPC.postsNextPending,
    (_e, excludeId?: number) => repo.listPendingOldestFirst(db).find((p) => p.id !== excludeId) ?? null
  )

  ipcMain.handle(IPC.checkNow, () => void ctx.checker.checkAll({ force: true }))
  ipcMain.handle(IPC.checkStatus, () => ctx.checker.getStatus())

  ipcMain.handle(IPC.settingsGet, () => getSettings(db))
  ipcMain.handle(IPC.settingsSet, (_e, patch: Partial<Settings>) => {
    const next = updateSettings(db, patch)
    ctx.onSettingsChanged(next)
    return next
  })

  ipcMain.on(IPC.naverSetBounds, (_e, rect: Rect) => ctx.naver()?.setBounds(rect))
  ipcMain.on(IPC.naverSetHidden, (_e, hidden: boolean) => ctx.naver()?.setHidden(Boolean(hidden)))
  ipcMain.on(IPC.naverNav, (_e, action: NaverNav) => ctx.naver()?.nav(action, getSettings(db).webviewMode))
  ipcMain.handle(IPC.naverOpen, (_e, input: string) => {
    const url = addressToUrl(String(input ?? ''), getSettings(db).webviewMode)
    if (!url) return { ok: false, message: '네이버 블로그만 열 수 있어요.' }
    ctx.naver()?.load(url)
    return { ok: true, message: '' }
  })
  ipcMain.handle(IPC.naverOpenLatest, async (_e, blogIdInput: string) => {
    const blogId = parseBlogId(String(blogIdInput ?? ''))
    if (!blogId) return { ok: false, message: '블로그 ID를 알아보지 못했어요.' }
    const mode = getSettings(db).webviewMode
    const logNo = await fetchLatestPostLogNo(blogId)
    ctx.naver()?.load(logNo ? postUrl(blogId, logNo, mode) : blogHomeUrl(blogId, mode))
    return { ok: true, message: '' }
  })
  ipcMain.handle(IPC.naverState, () => ctx.naver()?.state() ?? null)

  // ── 초안과 댓글 ──
  ipcMain.handle(IPC.currentPost, () => ctx.postSession()?.currentPost() ?? null)
  ipcMain.handle(IPC.draftsState, () => ctx.postSession()?.draftsState() ?? null)
  ipcMain.handle(IPC.draftsGenerate, () => ctx.postSession()?.generate())
  ipcMain.handle(IPC.draftsFill, (_e, text: string, tone: string) =>
    ctx.postSession()?.fill(String(text ?? ''), String(tone ?? '')) ?? { ok: false, message: '열린 글이 없어요.' }
  )
  ipcMain.handle(IPC.commentsForBlog, (_e, blogId: string) => repo.listCommentsForBlog(db, String(blogId)))

  // ── AI 설정: 키는 저장만 하고 renderer로 돌려주지 않는다 ──
  ipcMain.handle(IPC.aiSetKey, (_e, key: string | null) => {
    try {
      setApiKey(db, key)
      const s = getSettings(db)
      ctx.onSettingsChanged(s)
      return { ok: true, settings: s }
    } catch (e) {
      return { ok: false, message: describeAiError(e), settings: getSettings(db) }
    }
  })
  // 저장 전 입력값으로 목록을 본다. 새로 입력한 키가 있으면 그 키를, 없으면 저장된 키를 쓴다 (키는 main 밖으로 나가지 않는다)
  ipcMain.handle(IPC.aiModels, (_e, baseUrl: string, typedKey?: string) =>
    listModels(String(baseUrl ?? ''), (typeof typedKey === 'string' && typedKey.trim()) || getApiKey(db))
  )
  ipcMain.handle(IPC.aiTest, (_e, prompt?: string) =>
    testConnection(getSettings(db).ai, getApiKey(db), typeof prompt === 'string' ? prompt : undefined)
  )

  // ── 답방: 내 글에 댓글 단 사람과 답글 ──
  ipcMain.handle(IPC.visitsScan, () => ctx.visits.run())
  ipcMain.handle(IPC.visitsCancel, () => ctx.visits.cancel())
  ipcMain.handle(IPC.visitsStatus, () => ctx.visits.getStatus())
  ipcMain.handle(IPC.visitsList, () => ctx.visits.returnVisits())
  ipcMain.handle(IPC.repliesState, () => ctx.postSession()?.repliesState() ?? null)
  ipcMain.handle(IPC.repliesGenerate, (_e, commentNo: string) => ctx.postSession()?.generateReply(String(commentNo ?? '')))
  ipcMain.handle(
    IPC.repliesFill,
    (_e, commentNo: string, text: string) =>
      ctx.postSession()?.fillReply(String(commentNo ?? ''), String(text ?? '')) ?? { ok: false, message: '열린 글이 없어요.' }
  )

  // ── 문체 가이드 ──
  ipcMain.handle(IPC.styleState, () => ctx.style.state())
  ipcMain.handle(IPC.styleRefresh, () => ctx.style.propose())
  ipcMain.handle(IPC.styleApprove, (_e, id: number) => ctx.style.approve(Number(id)))
  ipcMain.handle(IPC.styleReject, (_e, id: number) => ctx.style.reject(Number(id)))
  ipcMain.handle(IPC.styleSave, (_e, content: string) => ctx.style.saveManual(String(content ?? '')))

  // ── 이웃 가져오기 ──
  ipcMain.handle(IPC.importOpenPage, () => {
    const myBlogId = getSettings(db).myBlogId
    if (!myBlogId) return { ok: false, message: '먼저 내 블로그를 찾아 주세요.' }
    ctx.naver()?.load(buddyPageUrl(myBlogId))
    return { ok: true, message: '' }
  })
  ipcMain.handle(IPC.importScan, () => ctx.importer.scan())
  ipcMain.handle(IPC.importRun, (_e, ids: string[]) => {
    const valid = (Array.isArray(ids) ? ids : []).map((id) => parseBlogId(String(id))).filter((id): id is string => !!id)
    void ctx.importer.run(valid)
  })
  ipcMain.handle(IPC.importCancel, () => ctx.importer.cancel())
  ipcMain.handle(IPC.importStatus, () => ctx.importer.status())
  ipcMain.handle(IPC.findMyBlog, () => ctx.findMyBlog())

  // ── 서로이웃 후보함과 신청 도우미 ──
  ipcMain.handle(IPC.buddyList, () => ctx.buddy.list())
  ipcMain.handle(IPC.buddyListPage, (_e, q: BuddyCandidatePageQuery) => ctx.buddy.listPage(q))
  ipcMain.handle(IPC.buddyAdd, (_e, input: string) => ctx.buddy.addManual(String(input ?? '')))
  ipcMain.handle(IPC.buddyOpen, (_e, blogId: string) => ctx.buddy.open(String(blogId ?? '')))
  ipcMain.handle(IPC.buddyStart, () => ctx.buddy.start())
  ipcMain.handle(IPC.buddyStop, () => ctx.buddy.stop())
  ipcMain.handle(IPC.buddyNext, () => ctx.buddy.next())
  ipcMain.handle(IPC.buddySkip, () => ctx.buddy.skip())
  ipcMain.handle(IPC.buddySetStatus, (_e, blogId: string, status: string, note?: string) => {
    if (isBuddyCandidateStatus(status)) ctx.buddy.setStatus(String(blogId ?? ''), status as BuddyCandidateStatus, note)
  })
  ipcMain.handle(IPC.buddyRemove, (_e, blogId: string) => ctx.buddy.remove(String(blogId ?? '')))
  ipcMain.handle(IPC.buddyScanPage, () => ctx.buddy.scanNow())
  ipcMain.handle(IPC.buddySyncStart, () => ctx.buddy.startSync())
  ipcMain.handle(IPC.buddySyncStop, () => ctx.buddy.stopSync())
  ipcMain.handle(IPC.buddyState, () => ctx.buddy.getState())

  // ── 백업 ──
  ipcMain.handle(IPC.dataExport, () => exportData(db, ctx.window()))
  ipcMain.handle(IPC.dataImport, () => importData(db, ctx.window()))

  // ── 버전, 업데이트 ──
  ipcMain.handle(IPC.appInfo, () => ({ version: app.getVersion(), update: ctx.updater.getStatus() }))
  ipcMain.handle(IPC.appCheckUpdate, () => ctx.updater.check())
  ipcMain.handle(IPC.appRestartUpdate, () => ctx.updater.restartNow())
}
