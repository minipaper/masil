<script lang="ts">
  import { daysSince, formatAgo, formatLastComment, formatPostTime } from '@shared/format'
  import {
    ROLL_FILTERS,
    ROLL_SORTS,
    visitTargetTitle,
    type RollSort,
    type VisitTarget
  } from '@shared/roll'
  import type { Post, ReturnVisitItem } from '@shared/types'
  import { appState } from '../lib/app-state.svelte'
  import Mark from './Mark.svelte'
  import ReactionIcon from './ReactionIcon.svelte'

  const api = window.masil
  const QUIET_DAYS = 30

  let adding = $state<string | null>(null)
  let note = $state<string | null>(null)
  let doneOpen = $state(false)

  const view = $derived(appState.rollView)
  const counts = $derived(view.counts)
  const filter = $derived(appState.rollFilter)
  const showVisitSection = $derived(filter === 'all' || filter === 'pending')
  const showNewSection = $derived(filter === 'all' || filter === 'pending')
  const showDoneSection = $derived(filter === 'all' || filter === 'done')
  const showVisitList = $derived(filter === 'visits')
  const doneExpanded = $derived(filter === 'done' || doneOpen)
  const hasAnything = $derived(appState.posts.length > 0 || appState.returnVisits.length > 0)

  function readKind(p: Post): 'read' | 'skip' | 'none' {
    if (p.status === 'skipped') return 'skip'
    return p.status === 'new' ? 'none' : 'read'
  }

  /** 새 글이 있는데 오래 못 간 이웃이면 "34일 만" 표시 */
  function lateLabel(p: Post): string | null {
    if (p.status !== 'new' && p.status !== 'read') return null
    const n = appState.neighbors.find((x) => x.id === p.neighborId)
    if (!n?.lastCommentAt) return null
    const days = daysSince(n.lastCommentAt)
    return days > QUIET_DAYS ? `${days}일 만` : null
  }

  function targetOf(v: ReturnVisitItem): VisitTarget {
    return view.targets.get(v.blogId) ?? { kind: 'blog', blogId: v.blogId }
  }

  function targetLabel(target: VisitTarget): string {
    return target.kind === 'post' ? visitTargetTitle(target) : '가장 최신 글 열기'
  }

  async function openVisit(v: ReturnVisitItem): Promise<void> {
    const target = targetOf(v)
    if (target.kind === 'post') await appState.openPost(target.post.id)
    else await api.naver.openLatest(target.blogId)
  }

  const FILTER_TIP: Record<string, string> = {
    all: '답방할 분, 이웃 새 글, 다녀옴 목록을 모두 보여 줘요.',
    pending: '아직 답방하지 않은 분과 안 읽은 이웃 새 글만 모아 봐요.',
    visits: '최근 30일 안에 내 글에 댓글이나 공감을 남긴 분을 모두 봐요 (아직인 분 먼저).',
    done: '이미 댓글을 남겼거나 건너뛴 글, 답방 완료한 분을 모아 봐요.'
  }

  function visitRowTip(v: ReturnVisitItem): string {
    if (v.visitedAt) return '이미 답방을 마친 분이에요. 누르면 블로그를 다시 열어요.'
    if (v.kind === 'like') return '내 글에 공감만 눌러 준 분이에요. 눌러서 블로그에 가 공감(하트)만 눌러도 답방 완료돼요.'
    return '내 글에 댓글을 달아 준 분이에요. 눌러서 블로그에 가 댓글을 남기면 답방 완료돼요.'
  }

  function groupHeading(postTitle: string, visits: readonly ReturnVisitItem[]): string {
    const title = postTitle || '내 글'
    const c = visits.filter((v) => v.kind !== 'like').length
    const l = visits.filter((v) => v.kind === 'like').length
    if (c > 0 && l > 0) return `내 글 「${title}」 · 댓글 ${c} · 공감만 ${l}`
    if (l > 0) return `내 글 「${title}」에 공감한 분 ${l}`
    return `내 글 「${title}」에 댓글 단 분 ${c}`
  }

  async function add(blogId: string): Promise<void> {
    adding = blogId
    note = null
    try {
      const res = await api.neighbors.add(blogId)
      note = res.ok ? `${res.neighbor.name} 님을 명단에 적었어요.` : res.message
      await appState.refresh()
    } finally {
      adding = null
    }
  }
</script>

{#snippet visitRow(v: ReturnVisitItem, showDone: boolean)}
  {@const target = targetOf(v)}
  <li class:visited={v.visitedAt !== null}>
    <button type="button" class="row-btn visit-row" title={visitRowTip(v)} onclick={() => openVisit(v)}>
      <span class="nm">
        {v.name}
        <span class="rx">
          {#if v.kind === 'comment' || v.kind === 'both'}
            <ReactionIcon
              kind="comment"
              title={v.kind === 'both'
                ? '내 글에 댓글을 달아 준 분이에요 (공감도 함께 눌렀어요). 가서 댓글을 남기면 답방 완료돼요.'
                : '내 글에 댓글을 달아 준 분이에요. 가서 댓글을 남기면 답방 완료돼요.'}
            />
          {/if}
          {#if v.kind === 'like' || v.kind === 'both'}
            <ReactionIcon
              kind="like"
              title={v.kind === 'like'
                ? '내 글에 공감(하트)만 눌러 준 분이에요. 가서 공감만 눌러 주셔도 답방 완료돼요.'
                : '내 글에 공감(하트)도 함께 눌러 준 분이에요.'}
            />
          {/if}
        </span>
        {#if v.kind === 'like' && v.likeCount > 1}
          <span class="cnt" title="최근 30일 안에 내 글 {v.likeCount}편에 공감을 눌러 준 분이에요.">{v.likeCount}편</span>
        {:else if v.count > 1}
          <span class="cnt" title="최근 30일 안에 내 글에 댓글을 {v.count}번 달아 준 분이에요.">댓글 {v.count}번</span>
        {/if}
        {#if showDone && v.visitedAt}
          <span class="done-badge" title="답방을 마친 분이에요 ({formatPostTime(v.visitedAt)}).">답방 완료</span>
        {/if}
      </span>
      <span class="sub" title="{v.kind === 'like' ? '공감 발견 시각' : '댓글 시각'}: {formatPostTime(v.lastAt)}">
        {targetLabel(target)} · {formatAgo(v.lastAt)} {v.kind === 'like' ? '공감' : '댓글'}
      </span>
      <span class="sub id">{v.blogId}{#if !v.neighborId}, 이웃 명단에 없음{/if}</span>
    </button>
    {#if !v.neighborId}
      <button
        type="button"
        class="add"
        title="이 블로그를 마실 이웃 명단에 추가해 새 글을 받아 봐요."
        disabled={adding !== null}
        onclick={() => add(v.blogId)}
      >
        {adding === v.blogId ? '확인 중' : '명단에 추가'}
      </button>
    {/if}
  </li>
{/snippet}

{#if !hasAnything}
  <div class="empty">
    {#if appState.neighbors.length === 0}
      <p>아직 등록한 이웃이 없어요.</p>
      <button type="button" class="link" onclick={() => (appState.leftTab = 'neighbors')}>이웃 명단에서 추가하기</button>
    {:else}
      <p>새 글이 없어요. 새 글이 올라오면 여기에 적어 둘게요.</p>
    {/if}
  </div>
{:else}
  <div class="tools">
    <div class="chips" role="group" aria-label="보여 줄 글">
      {#each ROLL_FILTERS as f (f.id)}
        <button
          type="button"
          class:on={appState.rollFilter === f.id}
          aria-pressed={appState.rollFilter === f.id}
          title={FILTER_TIP[f.id]}
          onclick={() => appState.setRollFilter(f.id)}
        >
          {f.label} <small>{counts[f.id]}</small>
        </button>
      {/each}
    </div>
    {#if showNewSection}
      <select
        aria-label="정렬"
        title="이웃 새 글 목록의 정렬 순서를 바꿔요."
        value={appState.rollSort}
        onchange={(e) => appState.setRollSort(e.currentTarget.value as RollSort)}
      >
        {#each ROLL_SORTS as s (s.id)}<option value={s.id}>{s.label}</option>{/each}
      </select>
    {/if}
  </div>

  {#if note}<p class="msg pad" role="status">{note}</p>{/if}

  {#if showVisitList}
    {#if view.visitList.length === 0}
      <p class="none">
        {appState.visitStatus?.lastAt ? '최근 30일 안에 내 글에 댓글이나 공감을 남긴 분이 없어요.' : '아직 찾아본 적이 없어요.'}
      </p>
    {:else}
      <ul class="visits flat">
        {#each view.visitList as v (v.blogId)}
          {@render visitRow(v, true)}
        {/each}
      </ul>
    {/if}
  {:else}
    {#if showVisitSection && view.pendingVisits.length > 0}
      <section class="visit-section" aria-label="답방">
        {#each view.visitGroups as g (g.logNo)}
          <div class="group">
            <p class="group-head" title="이 내 글에 댓글이나 공감을 남겨 주신 분들 중 아직 답방하지 않은 목록이에요.">
              {groupHeading(g.postTitle, g.visits)}
            </p>
            <ul class="visits">
              {#each g.visits as v (v.blogId)}
                {@render visitRow(v, false)}
              {/each}
            </ul>
          </div>
        {/each}
      </section>
    {/if}

    {#if showNewSection}
      <section aria-label="이웃 새 글">
        <h3 class="sec-head">이웃 새 글</h3>
        {#if view.newRows.length === 0}
          <p class="none">남은 새 글이 없어요.</p>
        {:else}
          <table>
            <thead>
              <tr>
                <th title="이웃마다 최근 3일 안의 가장 최신 새 글 1편씩만 보여 줘요.">이웃과 새 글</th>
                <th title="○: 글을 열어 읽음 / △: 건너뜀 / ·: 아직 안 봄">읽음</th>
                <th title="○: 내가 공감(하트) 버튼을 직접 눌렀음 / ·: 아직 안 누름">공감</th>
                <th title="○: 내가 댓글을 등록해 확인됨 / ·: 아직 안 남김">댓글</th>
              </tr>
            </thead>
            <tbody>
              {#each view.newRows as { post: p, more } (p.id)}
                {@const late = lateLabel(p)}
                <tr class:current={p.id === appState.selectedPostId}>
                  <td class="who">
                    <button type="button" class="row-btn" title="누르면 가운데 화면에 이 글을 열어요." onclick={() => appState.openPost(p.id)}>
                      <span class="nm">
                        {p.neighborName}{#if late}<span class="late" title="마지막으로 댓글을 남긴 지 {late} 지난 이웃이에요.">{late}</span>{/if}
                      </span>
                      <span class="pt">{p.title}</span>
                      <span class="tm">{formatPostTime(p.publishedAt)}{#if more > 0}<span class="more" title="이웃마다 가장 최근 글 하나만 들러요. 댓글을 남기면 나머지도 들른 것으로 쳐요">, 이 이웃의 다른 새 글 {more}편</span>{/if}</span>
                    </button>
                  </td>
                  <td class="mark" title={p.status === 'skipped' ? '건너뛴 글이에요.' : readKind(p) === 'read' ? '열어 본 글이에요.' : '아직 열지 않은 글이에요.'}>
                    <Mark kind={readKind(p)} label={p.status === 'skipped' ? '건너뜀' : readKind(p) === 'read' ? '읽음' : '아직'} />
                  </td>
                  <td class="mark" title={p.liked ? '내가 공감(하트)을 눌렀어요.' : '아직 공감을 누르지 않았어요.'}>
                    <Mark kind={p.liked ? 'read' : 'none'} label={p.liked ? '공감함' : '아직'} />
                  </td>
                  <td class="mark" title={p.status === 'commented' ? '댓글 등록이 확인됐어요.' : '아직 댓글을 남기지 않았어요.'}>
                    <Mark kind={p.status === 'commented' ? 'comment' : 'none'} label={p.status === 'commented' ? '댓글 남김' : '아직'} />
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      </section>
    {/if}

    {#if showDoneSection}
      <section class="done-section" aria-label="다녀옴">
        {#if filter === 'all'}
          <button
            type="button"
            class="sec-toggle"
            aria-expanded={doneOpen}
            title="이미 다녀온 글과 답방 완료한 분 목록을 펼치거나 접어요."
            onclick={() => (doneOpen = !doneOpen)}
          >
            다녀옴 <small>{counts.done}</small>
            <span class="caret">{doneOpen ? '접기' : '펼치기'}</span>
          </button>
        {:else}
          <h3 class="sec-head">다녀옴 <small>{counts.done}</small></h3>
        {/if}
        {#if doneExpanded}
          {#if view.doneEntries.length === 0}
            <p class="none">아직 다녀온 곳이 없어요.</p>
          {:else}
            <table>
              <thead>
                <tr>
                  <th>이웃과 새 글</th>
                  <th title="○: 글을 열어 읽음 / △: 건너뜀 / ·: 아직 안 봄">읽음</th>
                  <th title="○: 내가 공감(하트) 버튼을 직접 눌렀음 / ·: 아직 안 누름">공감</th>
                  <th title="○: 내가 댓글을 등록해 확인됨 / ·: 아직 안 남김">댓글</th>
                </tr>
              </thead>
              <tbody>
                {#each view.doneEntries as e (e.kind === 'post' ? `p${e.row.post.id}` : `v${e.visit.blogId}`)}
                  {#if e.kind === 'post'}
                    {@const p = e.row.post}
                    {@const commented = p.status === 'commented' || e.row.commentedAt !== null}
                    <tr class="done" class:current={p.id === appState.selectedPostId}>
                      <td class="who">
                        <button type="button" class="row-btn" title="누르면 가운데 화면에 이 글을 다시 열어요." onclick={() => appState.openPost(p.id)}>
                          <span class="nm">
                            {p.neighborName}{#if e.visit}<span class="done-badge" title="답방을 마친 분이에요.">답방 완료</span>{:else if e.row.commentedAt}<span class="done-badge" title="이 이웃 블로그에 댓글을 남겨 다녀온 것으로 표시됐어요.">{formatLastComment(e.row.commentedAt)}</span>{/if}
                          </span>
                          <span class="pt">{p.title}</span>
                          <span class="tm">{formatPostTime(p.publishedAt)}</span>
                        </button>
                      </td>
                      <td class="mark" title={p.status === 'skipped' ? '건너뛴 글이에요.' : readKind(p) === 'read' ? '열어 본 글이에요.' : '아직 열지 않은 글이에요.'}>
                        <Mark kind={readKind(p)} label={p.status === 'skipped' ? '건너뜀' : readKind(p) === 'read' ? '읽음' : '아직'} />
                      </td>
                      <td class="mark" title={p.liked ? '내가 공감(하트)을 눌렀어요.' : '아직 공감을 누르지 않았어요.'}>
                        <Mark kind={p.liked ? 'read' : 'none'} label={p.liked ? '공감함' : '아직'} />
                      </td>
                      <td class="mark" title={commented ? '댓글을 남긴 이웃이에요.' : '아직 댓글을 남기지 않았어요.'}>
                        <Mark kind={commented ? 'comment' : 'none'} label={commented ? '댓글 남김' : '아직'} />
                      </td>
                    </tr>
                  {:else}
                    {@const v = e.visit}
                    <tr class="done">
                      <td class="who">
                        <button type="button" class="row-btn" title={visitRowTip(v)} onclick={() => openVisit(v)}>
                          <span class="nm">
                            {v.name}
                            <span class="rx">
                              {#if v.kind === 'comment' || v.kind === 'both'}<ReactionIcon kind="comment" title="댓글을 달아 준 분이에요." />{/if}
                              {#if v.kind === 'like' || v.kind === 'both'}<ReactionIcon kind="like" title="공감(하트)을 눌러 준 분이에요." />{/if}
                            </span>
                            <span class="done-badge" title="답방을 마친 분이에요.">답방 완료</span>
                          </span>
                          <span class="pt">{targetLabel(e.target)}</span>
                          <span class="tm">{formatAgo(v.lastAt)} {v.kind === 'like' ? '공감' : '댓글'}</span>
                        </button>
                      </td>
                      <td class="mark" colspan="3"></td>
                    </tr>
                  {/if}
                {/each}
              </tbody>
            </table>
          {/if}
        {/if}
      </section>
    {/if}
  {/if}
{/if}

<style>
  .tools {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 8px 12px 8px 18px;
    border-bottom: 1px solid var(--line);
    flex-wrap: wrap;
  }
  .chips {
    display: flex;
    gap: 4px;
    flex: 1 1 auto;
    flex-wrap: wrap;
  }
  .chips button {
    background: var(--paper);
    border: 1px solid #bdbaae;
    border-radius: 12px;
    font-size: 12px;
    padding: 1px 9px;
    color: var(--graphite-soft);
  }
  .chips button small {
    font-family: var(--font-head);
    font-size: 11px;
    margin-left: 2px;
  }
  .chips button.on {
    background: var(--cover);
    border-color: var(--cover);
    color: #fff;
  }
  .tools select {
    font-size: 12px;
    padding: 1px 4px;
    border: 1px solid #bdbaae;
    border-radius: 3px;
    background: var(--paper);
    color: var(--graphite);
  }
  .none {
    margin: 0;
    padding: 16px 18px;
    font-size: 13px;
    color: var(--graphite-soft);
  }
  .more {
    color: var(--graphite-soft);
  }
  .visit-section {
    border-bottom: 1px solid var(--line);
  }
  .group-head {
    margin: 0;
    padding: 10px 18px 4px;
    font-size: 11.5px;
    color: var(--graphite-soft);
  }
  .sec-head {
    margin: 0;
    padding: 12px 18px 5px;
    font-size: 11.5px;
    font-weight: 500;
    color: var(--graphite-soft);
  }
  .sec-head small {
    font-family: var(--font-head);
    margin-left: 2px;
  }
  .sec-toggle {
    display: flex;
    align-items: baseline;
    gap: 5px;
    width: 100%;
    background: none;
    border: 0;
    padding: 12px 18px 5px;
    text-align: left;
    font-size: 11.5px;
    color: var(--graphite-soft);
  }
  .sec-toggle small {
    font-family: var(--font-head);
  }
  .caret {
    margin-left: auto;
    font-size: 11px;
    color: var(--graphite-soft);
  }
  .visits {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .visits li {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    border-bottom: 1px solid var(--line);
  }
  .visit-row {
    flex: 1;
    min-width: 0;
    padding: 9px 8px 9px 18px;
  }
  .visits li.visited .nm,
  .visits li.visited .sub {
    color: var(--graphite-soft);
  }
  .sub {
    display: block;
    font-size: 12px;
    color: var(--graphite-soft);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub.id {
    font-size: 11px;
  }
  .rx {
    display: inline-flex;
    align-items: center;
    gap: 3px;
    margin-left: 5px;
    vertical-align: middle;
  }
  .cnt {
    margin-left: 6px;
    font-weight: 400;
    font-size: 11.5px;
    color: var(--margin);
  }
  .done-badge {
    margin-left: 6px;
    padding: 0 5px;
    font-size: 11px;
    font-weight: 600;
    color: var(--pen-blue);
    border: 1px solid var(--pen-blue);
    border-radius: 3px;
    line-height: 16px;
    display: inline-block;
    transform: rotate(-3deg);
  }
  .add {
    flex: none;
    align-self: center;
    margin-right: 14px;
    background: var(--paper);
    border: 1px solid #bdbaae;
    font-size: 12px;
    padding: 1px 8px;
    border-radius: 3px;
    color: var(--graphite-soft);
  }
  .add:hover:not(:disabled) {
    border-color: var(--graphite);
    color: var(--graphite);
  }
  .msg {
    margin: 0;
    font-size: 12.5px;
    color: var(--cover);
    line-height: 1.5;
  }
  .msg.pad {
    padding: 8px 18px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
  }
  thead th {
    position: sticky;
    top: 0;
    background: var(--paper);
    font-weight: 500;
    font-size: 11.5px;
    color: var(--graphite-soft);
    text-align: center;
    padding: 8px 0 5px;
    border-bottom: 1px solid var(--graphite);
  }
  thead th:first-child {
    text-align: left;
    padding-left: 18px;
  }
  tbody td {
    border-bottom: 1px solid var(--line);
    vertical-align: middle;
  }
  td.who {
    padding: 0;
  }
  td.mark {
    width: 34px;
    text-align: center;
    border-left: 1px solid var(--line);
  }
  tbody tr:hover td {
    background: #f8f7ef;
  }
  tbody tr.current td {
    background: linear-gradient(transparent 12%, var(--hl) 12%, var(--hl) 88%, transparent 88%);
  }
  .row-btn {
    display: block;
    width: 100%;
    text-align: left;
    background: none;
    border: 0;
    padding: 9px 8px 9px 18px;
  }
  .nm {
    font-weight: 600;
    font-size: 13.5px;
    display: block;
    line-height: 1.3;
  }
  .pt {
    display: block;
    font-size: 12.5px;
    line-height: 1.4;
    margin-top: 1px;
  }
  .tm {
    font-size: 11.5px;
    color: var(--graphite-soft);
  }
  tr.done .pt {
    color: var(--graphite-soft);
  }
  .late {
    font-family: var(--font-hand);
    font-size: 15px;
    font-weight: 400;
    color: var(--margin);
    margin-left: 6px;
  }
  .empty {
    padding: 28px 18px;
    color: var(--graphite-soft);
  }
  .empty p {
    margin: 0 0 8px;
  }
  .link {
    background: none;
    border: 0;
    padding: 0;
    color: var(--pen-blue);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
</style>