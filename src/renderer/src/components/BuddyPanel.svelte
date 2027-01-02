<script lang="ts">
  import { BUDDY_INVITE_MAX } from '@shared/buddy'
  import type {
    BuddyAddSettings,
    BuddyCandidateCounts,
    BuddyCandidateEntry,
    BuddyCandidateFilter,
    BuddyCandidateSource,
    BuddyCandidateStatus
  } from '@shared/types'
  import { appState } from '../lib/app-state.svelte'

  const api = window.masil
  const PAGE_SIZE = 50

  let filter = $state<BuddyCandidateFilter>('pending')
  let query = $state('')
  let onlyWithComment = $state(false)
  let page = $state(1)
  let items = $state<BuddyCandidateEntry[]>([])
  let total = $state(0)
  let counts = $state<BuddyCandidateCounts>({ pending: 0, requested: 0, excluded: 0 })
  let loadingPage = $state(false)
  let rootEl = $state<HTMLElement | null>(null)
  let pageReq = 0

  let settingsOpen = $state(false)
  let manual = $state('')
  let note = $state<{ kind: 'ok' | 'error'; text: string } | null>(null)
  let invite = $state('')
  let groupId = $state('')
  let groupName = $state('')
  let autoCollect = $state(false)
  let saving = $state(false)
  let scanning = $state(false)
  let initialized = false

  const buddy = $derived(appState.buddy)
  const sync = $derived(appState.buddy?.sync ?? null)
  const groups = $derived(appState.settings?.buddyAdd?.knownGroups ?? [])
  const autoCollectSaved = $derived(appState.settings?.buddyAdd?.autoCollectBrowse ?? false)
  const pendingCount = $derived(counts.pending || appState.buddyPendingCount)
  const totalPages = $derived(Math.max(1, Math.ceil(total / PAGE_SIZE)))

  async function fetchPage(): Promise<void> {
    const req = ++pageReq
    loadingPage = true
    try {
      const res = await api.buddy.listPage({
        filter,
        query,
        onlyWithComment,
        page,
        pageSize: PAGE_SIZE
      })
      if (req !== pageReq) return
      items = res.items
      total = res.total
      counts = res.counts
      if (res.page !== page) page = res.page
    } finally {
      if (req === pageReq) loadingPage = false
    }
  }

  // 필터·검색·페이지·상태 변경 시 현재 페이지(최대 50명)만 가볍게 다시 읽는다
  $effect(() => {
    void filter
    void query
    void onlyWithComment
    void page
    void appState.buddyVersion
    const timer = setTimeout(() => void fetchPage(), 120)
    return () => clearTimeout(timer)
  })

  function changeFilter(next: BuddyCandidateFilter): void {
    filter = next
    page = 1
  }

  function goPage(next: number): void {
    const clamped = Math.min(totalPages, Math.max(1, next))
    if (clamped === page) return
    page = clamped
    rootEl?.closest('.scroll')?.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const SOURCE_LABEL: Record<BuddyCandidateSource, string> = {
    visitor: '내 글 댓글',
    'post-comment': '이웃 글 댓글',
    browse: '웹뷰 수집',
    manual: '직접 추가'
  }
  const SOURCE_TIP: Record<BuddyCandidateSource, string> = {
    visitor: '내 글에 댓글을 달아 준 비이웃에서 자동으로 모은 후보예요.',
    'post-comment': '내가 열어 본 이웃 글의 댓글 목록에서 자동으로 모은 후보예요.',
    browse: '웹뷰에서 검색·추천·블로그 화면을 보며 담은 후보예요.',
    manual: '블로그 ID나 주소를 직접 입력해 추가한 후보예요.'
  }

  $effect(() => {
    const b = appState.settings?.buddyAdd
    if (!b) return
    if (!initialized) {
      initialized = true
      invite = b.inviteMessage
      groupId = b.groupId
      groupName = b.groupName
      autoCollect = b.autoCollectBrowse
      return
    }
    // 신청서에서 그룹 목록을 배워 groupId가 자동 연결되었을 때 드롭다운도 맞춘다
    if (!groupId && b.groupId) {
      groupId = b.groupId
      groupName = b.groupName
    }
  })

  async function saveBuddy(patch: Partial<BuddyAddSettings>): Promise<void> {
    const cur = appState.settings?.buddyAdd
    if (!cur) return
    saving = true
    try {
      await appState.saveSettings({ buddyAdd: { ...cur, ...patch } })
      note = { kind: 'ok', text: '신청 설정을 저장했어요.' }
    } finally {
      saving = false
    }
  }

  async function saveBuddySettings(): Promise<void> {
    const selected = groups.find((g) => g.id === groupId)
    const nextGroupName = selected ? selected.name : groupName
    groupName = nextGroupName
    await saveBuddy({
      inviteMessage: invite.slice(0, BUDDY_INVITE_MAX),
      groupId,
      groupName: nextGroupName,
      autoCollectBrowse: autoCollect
    })
  }

  async function onAutoCollect(e: Event): Promise<void> {
    autoCollect = (e.currentTarget as HTMLInputElement).checked
    await saveBuddy({ autoCollectBrowse: autoCollect })
  }

  async function addManual(e: SubmitEvent): Promise<void> {
    e.preventDefault()
    if (!manual.trim()) return
    const res = await api.buddy.add(manual)
    note = { kind: res.ok ? 'ok' : 'error', text: res.message }
    if (res.ok) {
      manual = ''
      page = 1
      await fetchPage()
    }
  }

  async function scanCurrentPage(): Promise<void> {
    scanning = true
    try {
      const res = await api.buddy.scanPage()
      note = { kind: res.ok ? 'ok' : 'error', text: res.message }
      if (res.added > 0) await fetchPage()
    } finally {
      scanning = false
    }
  }

  async function openCandidate(c: BuddyCandidateEntry): Promise<void> {
    const res = await api.buddy.open(c.blogId)
    if (!res.ok) note = { kind: 'error', text: res.message }
    await fetchPage()
  }

  async function setStatus(c: BuddyCandidateEntry, status: BuddyCandidateStatus): Promise<void> {
    await api.buddy.setStatus(c.blogId, status)
    await fetchPage()
  }

  async function remove(c: BuddyCandidateEntry): Promise<void> {
    await api.buddy.remove(c.blogId)
    await fetchPage()
  }

  async function startSync(): Promise<void> {
    const res = await api.buddy.syncStart()
    if (!res.ok && res.message) note = { kind: 'error', text: res.message }
  }
</script>

<section class="buddy" aria-labelledby="buddy-title" bind:this={rootEl}>
  <div class="top">
    <div>
      <h3 id="buddy-title">서이추 후보함</h3>
      <p class="sub">
        대기 {pendingCount}명 · 최종 확인은 직접 눌러요
        {#if autoCollectSaved}
          <span
            class="auto-badge"
            title="웹뷰에서 블로그 검색·추천 화면을 둘러볼 때 보이는 블로그 링크를 자동으로 후보함에 모으는 중이에요."
            >자동 담기 켜짐</span
          >
        {/if}
      </p>
    </div>
    {#if buddy?.running}
      <button type="button" class="stop" title="진행 중인 연속 서이추를 멈춰요." onclick={() => api.buddy.stop()}>중지</button>
    {:else}
      <button
        type="button"
        class="start"
        title="대기 중인 후보의 서로이웃 신청 화면을 한 명씩 차례로 열고, 지정한 그룹과 멘트를 미리 채워 줘요. 최종 [확인]은 직접 눌러요."
        disabled={pendingCount === 0 || Boolean(sync?.running)}
        onclick={() => api.buddy.start()}
      >
        서이추 시작
      </button>
    {/if}
  </div>

  <div class="sync-box">
    <div class="sync-row">
      <div class="sync-info">
        <span class="sync-title" title="마실 출석부(RSS)에는 넣지 않고, 서이추 후보함에서만 미리 제외하는 내 네이버 이웃 수예요.">
          {#if sync && sync.savedCount > 0}
            내 네이버 이웃 <b>{sync.savedCount}명</b> 제외 중
          {:else}
            내 네이버 이웃 목록 미동기화
          {/if}
        </span>
        <span class="sync-sub">
          {#if sync?.message}
            {sync.message}
          {:else if sync && sync.savedCount > 0}
            이미 추가한 이웃은 후보에서 미리 빠져요.
          {:else}
            먼저 동기화하면 이미 추가한 이웃을 후보에서 걸러내요.
          {/if}
        </span>
      </div>
      {#if sync?.running}
        <button type="button" class="sync-stop" title="이웃 목록 동기화를 멈춰요. 지금까지 읽은 이웃은 그대로 제외돼요." onclick={() => api.buddy.syncStop()}>중지</button>
      {:else}
        <button
          type="button"
          class="sync-btn"
          title="내 네이버 열린이웃관리 화면을 한 쪽씩(3~6초 간격) 읽어 이미 추가된 이웃을 후보함에서 미리 제외해요."
          onclick={startSync}
        >
          {sync && sync.savedCount > 0 ? '다시 동기화' : '내 이웃 동기화'}
        </button>
      {/if}
    </div>
  </div>

  {#if note}<p class="note" class:error={note.kind === 'error'} role="status">{note.text}</p>{/if}

  {#if buddy?.running}
    <div class="guide" role="status">
      <p class="who">
        <b>{buddy.targetName || buddy.currentBlogId}</b>
        {#if buddy.position}<span> · {buddy.position.index}/{buddy.position.total}</span>{/if}
      </p>
      {#if buddy.message}<p class="status">{buddy.message}</p>{/if}
      {#if buddy.alert && buddy.alert !== buddy.message}<p class="alert">{buddy.alert}</p>{/if}
      {#if buddy.sampleComment}
        <div class="sample in-guide">
          {#if buddy.samplePostTitle}<p class="sample-post">「{buddy.samplePostTitle}」에 단 댓글</p>{/if}
          <p class="sample-text">{buddy.sampleComment}</p>
        </div>
      {/if}
      {#if buddy.status === 'filled'}
        <p class="confirm">가운데 화면의 <b>[확인]</b> 버튼을 눌러 주세요.</p>
      {/if}
      {#if buddy.mode === 'continuous'}
        <div class="guide-btns">
          <button type="button" title="이 후보를 제외 목록으로 보내고 다음 후보를 열어요. (단축키 S)" onclick={() => api.buddy.skip()}>제외하고 다음 <kbd>S</kbd></button>
          <button type="button" title="이 후보는 대기에 남겨 두고 다음 후보로 넘어가요. (단축키 →)" onclick={() => api.buddy.next()}>다음 <kbd>→</kbd></button>
        </div>
      {/if}
    </div>
  {/if}

  <div class="settings">
    <button
      type="button"
      class="settings-toggle"
      aria-expanded={settingsOpen}
      title="서로이웃 신청 시 미리 채울 이웃 그룹, 고정 신청 멘트, 웹뷰 자동 담기를 설정해요."
      onclick={() => (settingsOpen = !settingsOpen)}
    >
      <span>신청 설정</span>
      <span>{settingsOpen ? '접기' : '펴기'}</span>
    </button>
    {#if settingsOpen}
      <div class="settings-body">
        <label for="buddy-group">이웃 그룹</label>
        {#if groups.length > 0}
          <select id="buddy-group" bind:value={groupId}>
            <option value="">그룹을 고르지 않음</option>
            {#each groups as g (g.id)}
              <option value={g.id}>{g.name}</option>
            {/each}
          </select>
        {:else}
          <input id="buddy-group" bind:value={groupName} placeholder="그룹 이름 (예: 서로이웃)" />
        {/if}
        <p class="hint">신청 화면을 한 번 열면 그룹 목록을 읽어 드려요. 그때부터는 목록에서 고를 수 있어요.</p>

        <label for="buddy-invite">고정 신청 멘트</label>
        <textarea id="buddy-invite" rows="4" maxlength={BUDDY_INVITE_MAX} bind:value={invite}></textarea>
        <p class="count">{invite.length} / {BUDDY_INVITE_MAX}자</p>

        <label class="check">
          <input type="checkbox" bind:checked={autoCollect} onchange={onAutoCollect} />
          웹뷰에서 자동 담기
        </label>
        <p class="hint">
          웹뷰로 블로그 검색·추천·이웃 목록을 둘러볼 때 지금 보이는 블로그 링크만 담아요. 자동으로 페이지를 열지는 않아요.
        </p>
        <button type="button" class="save" disabled={saving} onclick={saveBuddySettings}>
          {saving ? '저장 중' : '신청 설정 저장'}
        </button>
      </div>
    {/if}
  </div>

  <form class="manual" onsubmit={addManual}>
    <div class="manual-head">
      <label for="buddy-manual">후보 담기</label>
      <button
        type="button"
        class="scan-btn"
        title="지금 가운데 웹뷰에 보이는 블로그 검색·추천 화면의 링크들을 한 번에 후보함에 담아요."
        disabled={scanning}
        onclick={scanCurrentPage}
      >
        {scanning ? '읽는 중…' : '지금 화면 담기'}
      </button>
    </div>
    <div class="row">
      <input id="buddy-manual" bind:value={manual} placeholder="블로그 ID나 주소" />
      <button type="submit" title="입력한 블로그를 서이추 대기 후보로 추가해요." disabled={!manual.trim()}>추가</button>
    </div>
  </form>

  <div class="filters" role="tablist" aria-label="후보 상태">
    <button type="button" role="tab" aria-selected={filter === 'pending'} title="아직 서로이웃을 신청하지 않은 대기 후보들이에요." onclick={() => changeFilter('pending')}>
      대기 {counts.pending}
    </button>
    <button type="button" role="tab" aria-selected={filter === 'requested'} title="서로이웃 신청을 완료한 후보들이에요." onclick={() => changeFilter('requested')}>
      신청함 {counts.requested}
    </button>
    <button type="button" role="tab" aria-selected={filter === 'excluded'} title="직접 제외했거나 서로이웃 신청을 받지 않는 블로그들이에요." onclick={() => changeFilter('excluded')}>
      제외·불가 {counts.excluded}
    </button>
  </div>

  <div class="search-bar">
    <input
      type="search"
      bind:value={query}
      oninput={() => (page = 1)}
      placeholder="ID, 이름, 댓글 내용으로 찾기"
      aria-label="서이추 후보 검색"
      title="블로그 ID, 닉네임, 남긴 댓글 내용으로 후보를 걸러 봐요."
    />
    <label class="only-cmt" title="댓글 본문이 함께 저장된 후보만 먼저 모아 봐요.">
      <input type="checkbox" bind:checked={onlyWithComment} onchange={() => (page = 1)} />
      댓글 있음만
    </label>
  </div>

  {#snippet pager()}
    {#if totalPages > 1}
      <div class="pager" role="navigation" aria-label="후보 페이지">
        <button type="button" disabled={page <= 1} title="이전 50명 보기" onclick={() => goPage(page - 1)}>‹ 이전</button>
        <span class="page-info" title="한 쪽에 최대 {PAGE_SIZE}명씩 보여 줘요 (현재 조건 총 {total}명).">
          <b>{page}</b> / {totalPages}쪽 <small>({total}명)</small>
        </span>
        <button type="button" disabled={page >= totalPages} title="다음 50명 보기" onclick={() => goPage(page + 1)}>다음 ›</button>
      </div>
    {/if}
  {/snippet}

  {@render pager()}

  {#if items.length === 0 && !loadingPage}
    <p class="empty">
      {#if query.trim() || onlyWithComment}
        조건에 맞는 후보가 없어요.
      {:else if filter === 'pending'}
        대기 중인 후보가 없어요. 내 글 댓글, 열린 글의 댓글, 웹뷰 링크에서 저절로 모여요.
      {:else if filter === 'requested'}
        아직 신청한 후보가 없어요.
      {:else}
        제외했거나 서로이웃 신청을 받지 않는 블로그가 여기 모여요.
      {/if}
    </p>
  {:else}
    <ul>
      {#each items as c (c.blogId)}
        <li>
          <div class="who">
            <span class="name">{c.name || c.blogId}</span>
            <span class="id">{c.blogId}</span>
            <span class="meta">
              <span class="source" title={SOURCE_TIP[c.source]}>{SOURCE_LABEL[c.source]}</span>
              {#if c.status === 'unavailable'}<span class="state bad" title="상대방이 서로이웃 신청을 막아 둔 블로그예요.">서이추 불가</span>{/if}
              {#if c.status === 'requested'}<span class="state ok" title="서로이웃 신청을 보낸 기록이 있어요.">신청함</span>{/if}
              {#if c.status === 'dismissed'}<span class="state" title="직접 제외한 후보예요.">제외</span>{/if}
              {#if c.note}<span class="note-text" title={c.note}> · {c.note}</span>{/if}
            </span>
          </div>
          {#if c.sampleComment}
            <div class="sample" title="이 후보가 남겼던 댓글이에요. AI 투나 엉뚱한 댓글인지 확인하고 제외할 수 있어요.">
              {#if c.samplePostTitle}<p class="sample-post">「{c.samplePostTitle}」</p>{/if}
              <p class="sample-text">{c.sampleComment}</p>
            </div>
          {/if}
          <div class="actions">
            {#if c.status === 'pending'}
              <button type="button" class="primary" title="가운데 화면에 서로이웃 신청서를 열고 그룹과 고정 멘트를 채워 줘요." onclick={() => openCandidate(c)}>신청 열기</button>
              <button type="button" title="가운데 화면에서 이 블로그를 먼저 구경해 봐요." onclick={() => api.naver.open(c.blogId)}>블로그</button>
              <button type="button" title="이 후보를 제외·불가 탭으로 옮겨 신청 대상에서 빼요." onclick={() => setStatus(c, 'dismissed')}>제외</button>
            {:else}
              <button type="button" title="가운데 화면에서 이 블로그를 열어요." onclick={() => api.naver.open(c.blogId)}>블로그</button>
              <button type="button" title="이 후보를 다시 대기 목록으로 되돌려요." onclick={() => setStatus(c, 'pending')}>다시 대기</button>
              <button type="button" class="danger" title="후보함 기록에서 완전히 지워요." onclick={() => remove(c)}>삭제</button>
            {/if}
          </div>
        </li>
      {/each}
    </ul>
    {@render pager()}
  {/if}
</section>

<style>
  .buddy {
    padding: 12px 18px 18px;
    background: var(--paper);
    font-size: 13px;
  }
  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-bottom: 10px;
    border-bottom: 2px solid var(--graphite);
  }
  h3 {
    margin: 0;
    font-family: var(--font-head);
    font-weight: 800;
    font-size: 18px;
  }
  .sub {
    margin: 2px 0 0;
    font-size: 12px;
    color: var(--graphite-soft);
  }
  .auto-badge {
    display: inline-block;
    margin-left: 6px;
    padding: 0 5px;
    border-radius: 3px;
    background: var(--hl);
    color: var(--cover-deep);
    font-size: 11px;
    font-weight: 600;
  }
  .start,
  .stop {
    flex: none;
    border: 0;
    border-radius: 3px;
    padding: 6px 12px;
    font-weight: 600;
    color: var(--cover-ink);
  }
  .start {
    background: var(--cover);
  }
  .stop {
    background: var(--margin);
  }
  .start:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .sync-box {
    margin-top: 10px;
    padding: 8px 10px;
    background: var(--desk);
    border: 1px solid var(--line);
    border-radius: 3px;
  }
  .sync-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .sync-info {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .sync-title {
    font-size: 12.5px;
    color: var(--graphite);
  }
  .sync-sub {
    font-size: 11.5px;
    color: var(--graphite-soft);
    line-height: 1.4;
  }
  .sync-btn,
  .sync-stop {
    flex: none;
    border-radius: 3px;
    padding: 4px 10px;
    font-size: 12px;
    font-weight: 600;
  }
  .sync-btn {
    background: var(--paper);
    border: 1px solid var(--cover);
    color: var(--cover);
  }
  .sync-stop {
    background: var(--margin);
    border: 0;
    color: var(--cover-ink);
  }
  .note {
    margin: 8px 0 0;
    font-size: 12.5px;
    color: var(--cover);
  }
  .note.error {
    color: var(--margin);
  }
  .guide {
    margin-top: 10px;
    padding: 10px 12px;
    background: var(--hl);
    border-left: 3px solid var(--margin);
    border-radius: 2px;
  }
  .guide .who {
    margin: 0;
    font-weight: 600;
  }
  .guide .who span {
    font-weight: 400;
    color: var(--graphite-soft);
  }
  .guide .status {
    margin: 4px 0 0;
    line-height: 1.5;
  }
  .guide .alert {
    margin: 4px 0 0;
    color: var(--margin);
    line-height: 1.5;
  }
  .guide .confirm {
    margin: 6px 0 0;
    padding: 6px 8px;
    background: var(--cover-ink);
    color: var(--cover-deep);
    border-radius: 3px;
  }
  .guide-btns {
    display: flex;
    gap: 6px;
    margin-top: 8px;
  }
  .guide-btns button {
    background: var(--paper);
    border: 1px solid var(--cover);
    color: var(--cover);
    border-radius: 3px;
    padding: 2px 10px;
    font-size: 12px;
  }
  kbd {
    font: inherit;
    font-size: 11px;
    border: 1px solid var(--rule-soft);
    border-radius: 2px;
    background: var(--desk);
    padding: 0 3px;
  }
  .settings {
    margin-top: 10px;
    border: 1px solid var(--rule-soft);
    border-radius: 3px;
  }
  .settings-toggle {
    width: 100%;
    display: flex;
    justify-content: space-between;
    background: var(--desk);
    border: 0;
    padding: 6px 10px;
    font-weight: 600;
    text-align: left;
  }
  .settings-body {
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .settings-body label {
    font-size: 12px;
    color: var(--graphite-soft);
  }
  .settings-body input,
  .settings-body select,
  .settings-body textarea {
    font: inherit;
    border: 1px solid var(--rule-soft);
    border-radius: 3px;
    padding: 4px 8px;
    background: var(--paper);
    color: var(--graphite);
    width: 100%;
  }
  .settings-body textarea {
    resize: vertical;
    line-height: 1.5;
  }
  .settings-body input:focus,
  .settings-body select:focus,
  .settings-body textarea:focus {
    outline: none;
    border-color: var(--pencil-y);
    box-shadow: 0 0 0 2px var(--hl);
  }
  .hint {
    margin: 0;
    font-size: 12px;
    color: var(--graphite-soft);
    line-height: 1.5;
  }
  .count {
    margin: 0;
    text-align: right;
    font-size: 12px;
    color: var(--graphite-soft);
  }
  .check {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--graphite);
    font-size: 13px;
  }
  .check input {
    width: auto;
  }
  .save {
    align-self: flex-start;
    background: var(--cover);
    color: var(--cover-ink);
    border: 0;
    border-radius: 3px;
    padding: 4px 12px;
  }
  .save:disabled {
    opacity: 0.55;
  }
  .manual {
    margin-top: 12px;
  }
  .manual-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .manual label {
    font-size: 12px;
    color: var(--graphite-soft);
  }
  .scan-btn {
    background: var(--paper);
    border: 1px solid var(--cover);
    color: var(--cover);
    border-radius: 3px;
    padding: 1px 8px;
    font-size: 11.5px;
    font-weight: 600;
  }
  .scan-btn:disabled {
    opacity: 0.55;
  }
  .row {
    display: flex;
    gap: 6px;
    margin-top: 4px;
  }
  .row input {
    flex: 1;
    min-width: 0;
    font: inherit;
    border: 1px solid var(--rule-soft);
    border-radius: 3px;
    padding: 4px 8px;
    background: var(--paper);
    color: var(--graphite);
  }
  .row button {
    border: 0;
    background: var(--cover);
    color: var(--cover-ink);
    padding: 0 14px;
    border-radius: 3px;
  }
  .row button:disabled {
    opacity: 0.55;
  }
  .filters {
    display: flex;
    gap: 6px;
    margin-top: 12px;
    border-bottom: 1px solid var(--line);
    padding-bottom: 8px;
  }
  .filters button {
    background: var(--paper);
    border: 1px solid var(--rule-soft);
    border-radius: 999px;
    padding: 2px 10px;
    font-size: 12px;
    color: var(--graphite-soft);
  }
  .filters button[aria-selected='true'] {
    background: var(--cover);
    border-color: var(--cover);
    color: var(--cover-ink);
    font-weight: 600;
  }
  .search-bar {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 8px;
  }
  .search-bar input[type='search'] {
    flex: 1;
    min-width: 0;
    font: inherit;
    font-size: 12.5px;
    border: 1px solid var(--rule-soft);
    border-radius: 3px;
    padding: 3px 8px;
    background: var(--paper);
    color: var(--graphite);
  }
  .only-cmt {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11.5px;
    color: var(--graphite-soft);
    white-space: nowrap;
  }
  .pager {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-top: 8px;
    padding: 6px 0;
    border-bottom: 1px solid var(--line);
    font-size: 12px;
    color: var(--graphite-soft);
  }
  .pager button {
    background: var(--paper);
    border: 1px solid var(--rule-soft);
    border-radius: 3px;
    padding: 2px 10px;
    font-size: 12px;
    color: var(--graphite);
  }
  .pager button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .page-info b {
    font-family: var(--font-head);
    color: var(--graphite);
  }
  .empty {
    margin: 0;
    padding: 18px 0;
    color: var(--graphite-soft);
    line-height: 1.6;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    padding: 10px 0;
    border-bottom: 1px solid var(--line);
  }
  .who {
    min-width: 0;
  }
  .name {
    display: block;
    font-weight: 600;
  }
  .id {
    display: block;
    font-size: 12px;
    color: var(--graphite-soft);
  }
  .meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    margin-top: 2px;
    font-size: 11.5px;
    color: var(--graphite-soft);
  }
  .source {
    border: 1px solid var(--line);
    background: var(--desk);
    color: var(--pen-blue);
    border-radius: 3px;
    padding: 0 5px;
  }
  .state.ok {
    color: var(--cover);
  }
  .state.bad {
    color: var(--margin);
  }
  .sample {
    margin-top: 6px;
    padding: 6px 8px;
    background: var(--desk);
    border-left: 2px solid var(--rule-soft);
    border-radius: 2px;
  }
  .sample.in-guide {
    background: var(--paper);
    border-left-color: var(--cover);
  }
  .sample-post {
    margin: 0 0 2px;
    font-size: 11px;
    color: var(--graphite-soft);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sample-text {
    margin: 0;
    font-size: 12px;
    line-height: 1.45;
    color: var(--graphite);
    display: -webkit-box;
    line-clamp: 3;
    -webkit-line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }
  .actions {
    display: flex;
    gap: 4px;
    margin-top: 6px;
  }
  .actions button {
    background: var(--paper);
    border: 1px solid var(--rule-soft);
    font-size: 12px;
    padding: 1px 8px;
    border-radius: 3px;
    color: var(--graphite-soft);
  }
  .actions button:hover {
    border-color: var(--graphite);
    color: var(--graphite);
  }
  .actions .primary {
    border-color: var(--cover);
    color: var(--cover);
    font-weight: 600;
  }
  .actions .danger {
    border-color: var(--margin);
    color: var(--margin);
  }
</style>