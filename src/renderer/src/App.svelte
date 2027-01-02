<script lang="ts">
  import { formatAgo, formatRollDate } from '@shared/format'
  import BuddyPanel from './components/BuddyPanel.svelte'
  import NeighborBook from './components/NeighborBook.svelte'
  import RightPanel from './components/RightPanel.svelte'
  import SettingsDialog from './components/SettingsDialog.svelte'
  import Roll from './components/Roll.svelte'
  import TitleBar from './components/TitleBar.svelte'
  import WebPane from './components/WebPane.svelte'
  import Mark from './components/Mark.svelte'
  import ReactionIcon from './components/ReactionIcon.svelte'
  import { appState, type LeftTab } from './lib/app-state.svelte'
  const api = window.masil
  let copied = $state(false)
  let note = $state<string | null>(null)

  void appState.init()

  const visit = $derived(appState.visitStatus)
  const myBlogId = $derived(appState.settings?.myBlogId ?? null)
  const postsToCheck = $derived(appState.settings?.replyCheckPosts ?? 3)
  // "답방 확인 N분 전"이 그대로 멈춰 있지 않게 1분마다 다시 그린다
  let now = $state(Date.now())
  $effect(() => {
    const timer = setInterval(() => (now = Date.now()), 60_000)
    return () => clearInterval(timer)
  })
  // 날이 바뀌면 "오늘 댓글을 남긴 이웃"이 달라지므로 출석부를 다시 읽는다
  const today = $derived(formatRollDate(new Date(now)))
  let shownDay = formatRollDate()
  $effect(() => {
    if (today === shownDay) return
    shownDay = today
    void appState.refresh()
  })

  async function copyDiag(): Promise<void> {
    if (!visit?.diag) return
    try {
      await navigator.clipboard.writeText(visit.diag)
      copied = true
      setTimeout(() => (copied = false), 2000)
    } catch {
      note = '복사하지 못했어요.'
    }
  }

  // ── 패널 폭 (끌어서 조절, 놓으면 저장) ──
  let left = $state(352)
  let right = $state(380)
  let collapsed = $state(false)
  let synced = false
  $effect(() => {
    const s = appState.settings
    if (!s || synced) return
    synced = true
    left = s.paneWidths.left
    right = s.paneWidths.right
    collapsed = s.rightCollapsed
  })

  const columns = $derived(collapsed ? `${left}px 8px 1fr 30px` : `${left}px 8px 1fr 8px ${right}px`)

  function startDrag(which: 'left' | 'right', e: PointerEvent): void {
    e.preventDefault()
    const startX = e.clientX
    const start = which === 'left' ? left : right
    // 끄는 동안 마우스가 웹뷰 위를 지나가면 이벤트를 놓치므로 잠시 숨긴다
    appState.hideNaver('drag', true)
    const move = (ev: PointerEvent): void => {
      const dx = ev.clientX - startX
      if (which === 'left') left = Math.min(560, Math.max(280, start + dx))
      else right = Math.min(560, Math.max(300, start - dx))
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      appState.hideNaver('drag', false)
      void appState.saveSettings({ paneWidths: { left, right } })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  function nudge(which: 'left' | 'right', e: KeyboardEvent): void {
    const step = e.shiftKey ? 40 : 10
    const dir = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    if (!dir) return
    e.preventDefault()
    if (which === 'left') left = Math.min(560, Math.max(280, left + dir * step))
    else right = Math.min(560, Math.max(300, right - dir * step))
    void appState.saveSettings({ paneWidths: { left, right } })
  }

  function setCollapsed(v: boolean): void {
    collapsed = v
    void appState.saveSettings({ rightCollapsed: v })
  }

  const tabs: { id: LeftTab; label: () => string; tip: () => string; badge?: () => number; badgeTip?: () => string }[] = [
    {
      id: 'today',
      label: () => '오늘 새 글',
      tip: () => '내 글에 댓글·공감을 남긴 답방 대상과 최근 3일 안의 이웃 새 글을 출석부처럼 봐요.'
    },
    {
      id: 'neighbors',
      label: () => `이웃 명단 ${appState.neighbors.length}`,
      tip: () => '마실에 등록한 이웃 목록이에요. 이웃 추가, 수첩(호칭·말투·메모) 수정, 가져오기를 해요.'
    },
    {
      id: 'quiet',
      label: () => '오래 못 간 집',
      tip: () => '마지막으로 댓글을 남긴 지 오래된 이웃부터 보여 줘요.'
    },
    {
      id: 'buddy',
      label: () => '서이추',
      tip: () => '서로이웃 후보를 모아 두고, 신청 문구와 그룹을 미리 채워 편하게 신청해요.',
      badge: () => appState.buddyPendingCount,
      badgeTip: () => `서로이웃 신청 대기 중인 후보가 ${appState.buddyPendingCount}명 있어요.`
    }
  ]

  // 서이추 연속 모드 단축키: S 건너뛰기, → 다음. 앱 화면에 포커스가 있을 때만 (웹뷰 입력은 가로채지 않는다)
  function onBuddyKey(e: KeyboardEvent): void {
    const b = appState.buddy
    if (!b?.running || b.mode !== 'continuous' || appState.settingsOpen || appState.round) return
    if (e.metaKey || e.ctrlKey || e.altKey || !document.hasFocus()) return
    const t = e.target as HTMLElement | null
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      void api.buddy.next()
    } else if (e.key.toLowerCase() === 's') {
      e.preventDefault()
      void api.buddy.skip()
    }
  }
</script>

<svelte:window onkeydown={onBuddyKey} />

<div class="app" style:grid-template-columns={columns}>
  <TitleBar />

  <aside class="page roll">
    <div class="roll-head">
      <h2>{today} 출석부</h2>
      <p class="counts" title="아직 답방하지 않은 블로그 수와 안 들른 이웃 새 글 수예요.">
        답방 {appState.pendingVisitCount}곳 남음 · 새 글 {appState.newPostCount}곳
      </p>
      <div class="visit-check">
        {#if visit?.running && visit.automatic}
          <p class="status auto" role="status">답방 확인 중…</p>
        {:else if visit?.running}
          <p class="status" role="status">
            내 글을 차례로 여는 중 <b>{visit.done}</b>/{visit.total || '?'}{#if visit.found > 0}, 읽은 반응 {visit.found}건{/if}
          </p>
          <progress max={visit.total || 1} value={visit.done}></progress>
          <button type="button" class="ghost" title="진행 중인 답방 확인을 중단해요." onclick={() => api.visits.cancel()}>그만하기</button>
        {:else}
          <p class="check-line">
            <span title="내 최신 글의 댓글과 공감 목록을 마지막으로 확인한 시각이에요.">
              {visit?.lastAt ? `답방 확인: ${formatAgo(visit.lastAt, new Date(now))}` : '답방 확인 전'}
            </span>
            <button
              type="button"
              class="ghost"
              title="내 최신 글 {postsToCheck}편의 댓글과 공감 목록을 지금 바로 확인해요."
              disabled={!myBlogId}
              onclick={() => api.visits.scan()}
            >
              지금 확인
            </button>
          </p>
          {#if !myBlogId}
            <p class="hint">설정의 "내 블로그"에서 블로그 ID를 먼저 찾아 주세요.</p>
          {:else}
            <p class="hint">내 최신 글 {postsToCheck}편의 댓글과 공감을 새 글 확인 때마다 저절로 살펴봐요. 네이버에 로그인해 두어야 해요.</p>
          {/if}
          {#if visit?.message && (!visit.automatic || (visit.failed ?? 0) > 0 || visit.diag)}<p class="msg" role="status">{visit.message}</p>{/if}
          {#if note}<p class="msg" role="status">{note}</p>{/if}
          {#if visit?.diag}
            <p class="hint">
              진단 정보에는 단계와 개수만 있고 이름, 블로그 ID, 댓글 내용은 없어요. 복사해서 개발자에게 보내 주세요.
              <button type="button" class="ghost" title="오류 진단용 요약 정보를 클립보드에 복사해요." onclick={copyDiag}>{copied ? '복사했어요' : '진단 정보 복사'}</button>
            </p>
          {/if}
        {/if}
      </div>
    </div>
    <div class="switch" role="tablist">
      {#each tabs as t (t.id)}
        <button
          type="button"
          role="tab"
          aria-selected={appState.leftTab === t.id}
          title={t.tip()}
          onclick={() => (appState.leftTab = t.id)}
        >
          {t.label()}{#if t.badge && t.badge() > 0}<span class="badge" title={t.badgeTip?.()}>{t.badge()}</span>{/if}
        </button>
      {/each}
    </div>
    <div class="scroll">
      {#if appState.leftTab === 'today'}
        <Roll />
      {:else if appState.leftTab === 'neighbors'}
        <NeighborBook />
      {:else if appState.leftTab === 'buddy'}
        <BuddyPanel />
      {:else}
        <NeighborBook quiet />
      {/if}
    </div>
    {#if appState.leftTab === 'today'}
      <div class="legend">
        <span title="답방 목록의 연필 아이콘: 내 글에 댓글을 달아 준 분"><ReactionIcon kind="comment" />댓글</span>
        <span title="답방 목록의 하트 아이콘: 내 글에 공감(하트)을 눌러 준 분"><ReactionIcon kind="like" />공감</span>
        <span class="sep" aria-hidden="true">·</span>
        <span title="빨간 동그라미: 댓글 등록까지 확인된 글"><Mark kind="comment" label="" />댓글</span>
        <span title="파란 동그라미: 열어 읽었거나 공감(하트)을 누른 글"><Mark kind="read" label="" />읽음</span>
        <span title="회색 세모: 댓글을 남기지 않고 건너뛴 글"><Mark kind="skip" label="" />건너뜀</span>
      </div>
    {/if}
    {#if appState.leftTab !== 'buddy'}
      <div class="start">
        <button
          class="pencil"
          type="button"
          title="출석부에 남은 답방과 이웃 새 글을 위에서부터 한 편씩 차례로 열어요. (단축키: → 다음, S 건너뛰기, 1~3 초안 채우기)"
          disabled={appState.pendingCount === 0}
          onclick={() => appState.startRound()}
        >
          <span class="tip"></span>
          <span class="body">마실 시작 <small>{appState.pendingCount > 0 ? `남은 ${appState.pendingCount}편` : '들를 글 없음'}</small></span>
          <span class="ferrule"></span><span class="eraser"></span>
        </button>
        <p>출석부에 보이는 순서대로 열어요.</p>
      </div>
    {/if}
  </aside>

  <!-- 포커스 가능한 separator는 키보드로 폭을 조절하는 ARIA 위젯이다 -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    class="splitter"
    role="separator"
    aria-orientation="vertical"
    aria-label="왼쪽 패널 폭"
    title="좌우로 끌어서 왼쪽 출석부 폭을 조절할 수 있어요."
    aria-valuenow={left}
    tabindex="0"
    onpointerdown={(e) => startDrag('left', e)}
    onkeydown={(e) => nudge('left', e)}
  ></div>

  <WebPane />

  {#if collapsed}
    <button type="button" class="reopen" title="접어 둔 오른쪽 초안·이웃 수첩 패널을 다시 펼쳐요." onclick={() => setCollapsed(false)}>초안 펼치기</button>
  {:else}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div
      class="splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label="오른쪽 패널 폭"
      title="좌우로 끌어서 오른쪽 초안 패널 폭을 조절할 수 있어요."
      aria-valuenow={right}
      tabindex="0"
      onpointerdown={(e) => startDrag('right', e)}
      onkeydown={(e) => nudge('right', e)}
    ></div>
    <RightPanel oncollapse={() => setCollapsed(true)} />
  {/if}
</div>

{#if appState.settingsOpen && appState.settings}
  <SettingsDialog />
{/if}

<style>
  .app {
    height: 100vh;
    display: grid;
    grid-template-rows: var(--titlebar-h) 1fr;
    padding: 0 30px 10px 10px;
  }
  :global(.page) {
    background: var(--paper);
    border-radius: 3px;
    min-height: 0;
    overflow: hidden;
    box-shadow: 0 1px 0 var(--cover-deep);
  }
  .roll {
    display: flex;
    flex-direction: column;
  }
  .roll-head {
    padding: 16px 18px 10px;
    border-bottom: 2px solid var(--graphite);
  }
  .roll-head h2 {
    margin: 0;
    font-family: var(--font-head);
    font-weight: 800;
    font-size: 21px;
    line-height: 1.2;
  }
  .roll-head p {
    margin: 4px 0 0;
    color: var(--graphite-soft);
    font-size: 12.5px;
  }
  .roll-head .counts {
    color: var(--graphite);
  }
  .visit-check {
    margin-top: 6px;
    font-size: 12px;
    color: var(--graphite-soft);
  }
  .check-line {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
  }
  .visit-check .hint {
    margin: 4px 0 0;
    line-height: 1.5;
  }
  .visit-check .msg {
    margin: 4px 0 0;
    color: var(--cover);
    line-height: 1.5;
  }
  .visit-check .status {
    margin: 0 0 4px;
    font-size: 12.5px;
    color: var(--graphite);
  }
  .visit-check .status b {
    font-family: var(--font-head);
    color: var(--pen-blue);
  }
  .visit-check .status.auto {
    color: var(--graphite-soft);
    font-weight: 400;
  }
  .visit-check progress {
    width: 100%;
    accent-color: var(--cover);
  }
  .ghost {
    background: var(--paper);
    border: 1px solid #bdbaae;
    font-size: 12px;
    padding: 1px 10px;
    border-radius: 3px;
    color: var(--graphite-soft);
  }
  .check-line .ghost {
    margin-left: auto;
  }
  .visit-check .hint .ghost {
    margin-left: 4px;
  }
  .ghost:disabled {
    opacity: 0.5;
  }
  .switch {
    display: flex;
    gap: 14px;
    padding: 8px 18px 0;
    font-size: 13px;
    border-bottom: 1px solid var(--line);
  }
  .switch button {
    background: none;
    border: 0;
    padding: 0 0 6px;
    color: var(--graphite-soft);
    border-bottom: 2px solid transparent;
    margin-bottom: -1px;
  }
  .switch button[aria-selected='true'] {
    color: var(--graphite);
    font-weight: 600;
    border-bottom-color: var(--margin);
  }
  .switch .badge {
    display: inline-block;
    min-width: 17px;
    margin-left: 4px;
    padding: 0 5px;
    border-radius: 999px;
    background: var(--margin);
    color: var(--paper);
    font-size: 10.5px;
    font-weight: 600;
    line-height: 16px;
    text-align: center;
    vertical-align: 1px;
  }
  .scroll {
    flex: 1;
    overflow-y: auto;
    min-height: 0;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 10px;
    padding: 6px 18px;
    font-size: 11.5px;
    color: var(--graphite-soft);
    border-top: 1px solid var(--line);
  }
  .legend .sep {
    color: var(--rule-soft);
  }
  .legend span {
    display: inline-flex;
    align-items: center;
    gap: 2px;
  }
  .legend :global(svg) {
    width: 15px;
    height: 15px;
  }
  .start {
    padding: 12px 18px 14px;
    display: flex;
    align-items: center;
    gap: 14px;
    border-top: 1px solid var(--line);
  }
  .start p {
    margin: 0;
    font-size: 12px;
    color: var(--graphite-soft);
    line-height: 1.5;
  }
  /* 연필 버튼 */
  .pencil {
    flex: none;
    border: 0;
    padding: 0;
    background: none;
    display: flex;
    align-items: stretch;
    height: 40px;
    filter: drop-shadow(0 2px 0 rgba(0, 0, 0, 0.18));
  }
  .pencil:disabled {
    opacity: 0.55;
    cursor: default;
  }
  .pencil .tip {
    width: 30px;
    background: #e8c99b;
    clip-path: polygon(0 50%, 100% 0, 100% 100%);
    position: relative;
  }
  .pencil .tip::before {
    content: '';
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 10px;
    background: var(--graphite);
    clip-path: polygon(0 50%, 100% 33%, 100% 67%);
  }
  .pencil .body {
    background: var(--pencil-y);
    color: var(--graphite);
    font-weight: 600;
    font-size: 14px;
    padding: 0 16px;
    display: flex;
    align-items: center;
    gap: 8px;
    background-image: linear-gradient(
      transparent 32%,
      rgba(0, 0, 0, 0.06) 32%,
      rgba(0, 0, 0, 0.06) 34%,
      transparent 34%,
      transparent 66%,
      rgba(0, 0, 0, 0.06) 66%,
      rgba(0, 0, 0, 0.06) 68%,
      transparent 68%
    );
  }
  .pencil .body small {
    font-weight: 400;
    font-size: 12px;
    color: #5b4a12;
  }
  .pencil .ferrule {
    width: 10px;
    background: repeating-linear-gradient(90deg, #b9b7ae 0 2px, #d9d7ce 2px 4px);
  }
  .pencil .eraser {
    width: 18px;
    background: var(--eraser);
    border-radius: 0 6px 6px 0;
  }
  .pencil:hover:not(:disabled) .body {
    background-color: #f7cf55;
  }

  .splitter {
    cursor: col-resize;
    position: relative;
  }
  .splitter::after {
    content: '';
    position: absolute;
    top: 40%;
    bottom: 40%;
    left: 3px;
    width: 2px;
    border-radius: 1px;
    background: rgba(231, 239, 233, 0.25);
  }
  .splitter:hover::after,
  .splitter:focus-visible::after {
    background: rgba(231, 239, 233, 0.6);
  }
  .reopen {
    writing-mode: vertical-rl;
    border: 0;
    background: var(--tab-1);
    border-radius: 0 5px 5px 0;
    align-self: start;
    margin-top: 14px;
    padding: 12px 0;
    width: 28px;
    font-size: 12.5px;
    margin-left: 2px;
  }
</style>
