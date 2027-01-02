<script lang="ts">
  import ImportPanel from './ImportPanel.svelte'
  import { daysSince, formatLastComment } from '@shared/format'
  import { matchesNeighbor } from '@shared/neighbor-name'
  import type { Neighbor, NeighborPatch } from '@shared/types'
  import { appState } from '../lib/app-state.svelte'
  import MemoEditor from './MemoEditor.svelte'

  /** quiet=true면 "오래 못 간 집" 순서 */
  let { quiet = false }: { quiet?: boolean } = $props()

  const api = window.masil
  let input = $state('')
  let adding = $state(false)
  let message = $state<{ kind: 'ok' | 'error'; text: string } | null>(null)
  let editingId = $state<number | null>(null)
  let confirmDeleteId = $state<number | null>(null)

  const list = $derived.by(() => {
    const found = appState.neighbors.filter((n) => matchesNeighbor(n, appState.neighborQuery))
    if (!quiet) return found
    return found.sort((a, b) => (a.lastCommentAt ?? '').localeCompare(b.lastCommentAt ?? ''))
  })
  const searching = $derived(appState.neighborQuery.trim() !== '')

  function onSearchKey(e: KeyboardEvent): void {
    if (e.key === 'Escape') appState.neighborQuery = ''
  }

  function isQuiet(n: Neighbor): boolean {
    return appState.pendingNeighborIds.has(n.id) && (!n.lastCommentAt || daysSince(n.lastCommentAt) > 30)
  }

  async function add(e: SubmitEvent): Promise<void> {
    e.preventDefault()
    if (!input.trim() || adding) return
    adding = true
    message = null
    try {
      const res = await api.neighbors.add(input)
      if (res.ok) {
        message = { kind: 'ok', text: `${res.neighbor.name} 님을 명단에 적었어요. 지금 있는 글은 읽은 것으로 두고, 앞으로 올라오는 글부터 알려 드릴게요.` }
        input = ''
        await appState.refresh()
      } else {
        message = { kind: 'error', text: res.message }
      }
    } finally {
      adding = false
    }
  }

  async function save(id: number, patch: NeighborPatch): Promise<void> {
    await api.neighbors.update(id, patch)
    editingId = null
    await appState.refresh()
  }

  async function remove(id: number): Promise<void> {
    await api.neighbors.remove(id)
    confirmDeleteId = null
    await appState.refresh()
  }
</script>

{#if !quiet && appState.importOpen}
  <ImportPanel />
{:else if !quiet}
  <form class="add" onsubmit={add}>
    <div class="label-row">
      <label for="neighbor-input">블로그 ID나 주소</label>
      <button
        type="button"
        class="import-btn"
        title="네이버 이웃 관리 화면에서 이웃을 골라 마실 출석부에 한꺼번에 등록해요."
        onclick={() => (appState.importOpen = true)}
      >
        내 이웃 목록에서 가져오기
      </button>
    </div>
    <div class="row">
      <input id="neighbor-input" bind:value={input} placeholder="예: springrain 또는 blog.naver.com/springrain" disabled={adding} />
      <button type="submit" title="이 블로그의 RSS를 확인해 마실 이웃 명단에 추가해요." disabled={adding || !input.trim()}>{adding ? '확인 중' : '추가'}</button>
    </div>
    {#if message}<p class="msg" class:error={message.kind === 'error'} role="status">{message.text}</p>{/if}
  </form>
{/if}

{#if appState.neighbors.length > 0}
  <div class="search" role="search">
    <input
      type="search"
      bind:value={appState.neighborQuery}
      onkeydown={onSearchKey}
      placeholder="이름, 닉네임, 블로그 ID, 메모로 찾기"
      aria-label="이웃 명단 검색"
    />
    {#if searching}<span class="count" aria-live="polite">{appState.neighbors.length}명 중 {list.length}명</span>{/if}
  </div>
{/if}

{#if list.length === 0}
  <p class="empty">
    {#if searching}
      "{appState.neighborQuery.trim()}"에 맞는 이웃이 없어요.
    {:else}
      {quiet ? '이웃을 등록하면 오래 못 간 집을 여기서 챙겨 드릴게요.' : '아직 명단이 비어 있어요.'}
    {/if}
  </p>
{:else}
  <ul>
    {#each list as n (n.id)}
      <li class:quiet={quiet && isQuiet(n)}>
        <div class="head">
          <div class="who">
            <span class="nm">
              {n.honorific || n.name}{#if appState.returnVisitIds.has(n.blogId)}<span class="visit" title="최근 내 글에 댓글이나 공감을 남겨 준 이웃이에요.">답방</span>{/if}
            </span>
            <span class="id">
              {n.blogId}{#if n.blogTitle && n.blogTitle !== n.name}, {n.blogTitle}{/if}{#if n.failCount > 0}<em title="새 글(RSS) 확인이 연속으로 {n.failCount}번 실패했어요. 비공개 블로그이거나 주소가 바뀌었을 수 있어요."> 확인 실패 {n.failCount}회</em>{/if}
            </span>
            <span class="last">
              {formatLastComment(n.lastCommentAt)}{#if appState.pendingNeighborIds.has(n.id)}, 들를 글 있음{/if}
            </span>
          </div>
          <div class="btns">
            <button type="button" title="{n.blogId} 블로그를 가운데에 열어요." onclick={() => api.naver.open(n.blogId)}>블로그</button>
            <button type="button" title="이 이웃의 호칭, 말투, 친밀도, 메모를 열거나 고쳐요." onclick={() => (editingId = editingId === n.id ? null : n.id)}>수첩</button>
            <button type="button" title="마실 출석부 명단에서 빼요. (네이버 이웃은 유지되고 댓글 기록도 남아요)" onclick={() => (confirmDeleteId = n.id)}>지우기</button>
          </div>
        </div>
        {#if confirmDeleteId === n.id}
          <div class="confirm" role="alert">
            <span>명단에서 지울까요? 남긴 댓글 기록은 그대로 둬요.</span>
            <button type="button" onclick={() => (confirmDeleteId = null)}>취소</button>
            <button type="button" class="danger" onclick={() => remove(n.id)}>지우기</button>
          </div>
        {/if}
        {#if editingId === n.id}
          <MemoEditor neighbor={n} onsave={(patch) => save(n.id, patch)} oncancel={() => (editingId = null)} />
        {/if}
      </li>
    {/each}
  </ul>
{/if}

<style>
  .add {
    padding: 12px 18px;
    border-bottom: 1px solid var(--line);
  }
  .label-row {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
  }
  .import-btn {
    background: none;
    border: 0;
    padding: 0;
    font-size: 12px;
    color: var(--pen-blue);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .add label {
    font-size: 12px;
    color: var(--graphite-soft);
  }
  .row {
    display: flex;
    gap: 6px;
    margin-top: 4px;
  }
  .row input {
    flex: 1;
    font: inherit;
    border: 1px solid #d6d3c6;
    border-radius: 3px;
    padding: 4px 8px;
    background: #fff;
    min-width: 0;
  }
  .row button {
    border: 0;
    background: var(--cover);
    color: #fff;
    padding: 0 14px;
    border-radius: 3px;
  }
  .row button:disabled {
    opacity: 0.55;
  }
  .msg {
    margin: 6px 0 0;
    font-size: 12.5px;
    color: var(--cover);
  }
  .msg.error {
    color: var(--margin);
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  li {
    padding: 10px 18px;
    border-bottom: 1px solid var(--line);
  }
  li.quiet {
    background: linear-gradient(90deg, rgba(214, 92, 88, 0.08), transparent 70%);
  }
  .head {
    display: flex;
    gap: 8px;
    align-items: flex-start;
  }
  .who {
    flex: 1;
    min-width: 0;
  }
  .nm {
    font-weight: 600;
    display: block;
  }
  .visit {
    margin-left: 6px;
    padding: 0 5px;
    font-size: 11px;
    color: var(--margin);
    border: 1px solid var(--margin);
    border-radius: 3px;
    line-height: 16px;
    display: inline-block;
  }
  .id,
  .last {
    display: block;
    font-size: 12px;
    color: var(--graphite-soft);
  }
  .id {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .id em {
    font-style: normal;
    color: var(--margin);
  }
  li.quiet .last {
    color: var(--margin);
  }
  .btns {
    display: flex;
    gap: 4px;
  }
  .btns button,
  .confirm button {
    background: var(--paper);
    border: 1px solid #bdbaae;
    font-size: 12px;
    padding: 1px 8px;
    border-radius: 3px;
    color: var(--graphite-soft);
  }
  .btns button:hover,
  .confirm button:hover {
    border-color: var(--graphite);
    color: var(--graphite);
  }
  .confirm {
    display: flex;
    gap: 6px;
    align-items: center;
    margin-top: 8px;
    font-size: 12.5px;
  }
  .confirm span {
    flex: 1;
  }
  .confirm .danger {
    border-color: var(--margin);
    color: var(--margin);
  }
  .search {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 8px 18px;
    background: var(--paper);
    border-bottom: 1px solid var(--line);
  }
  .search input {
    flex: 1;
    min-width: 0;
    font: inherit;
    font-size: 13px;
    border: 1px solid #d6d3c6;
    border-radius: 3px;
    padding: 4px 8px;
    background: #fff;
  }
  .search input:focus {
    outline: none;
    border-color: var(--pencil-y);
    box-shadow: 0 0 0 2px rgba(243, 196, 64, 0.25);
  }
  .count {
    flex: none;
    font-size: 12px;
    color: var(--graphite-soft);
  }
  .empty {
    padding: 20px 18px;
    color: var(--graphite-soft);
    margin: 0;
  }
</style>
