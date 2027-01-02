<script lang="ts">
  /** 답방 반응 아이콘: 연필(댓글)과 하트(공감). 버튼이 아니라 상태 표시다. */
  let { kind, title = '' }: { kind: 'comment' | 'like'; title?: string } = $props()
</script>

<span class="ico {kind}" {title} aria-label={kind === 'comment' ? '댓글' : '공감'}>
  {#if kind === 'comment'}
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M11.6 2.1a1.4 1.4 0 0 1 2 2L6 11.7 2.8 12.6l.9-3.2L11.6 2.1Z"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linejoin="round"
      />
      <path d="M9.9 3.8 12 5.9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
    </svg>
  {:else}
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 13.7 2.7 8.7a3.4 3.4 0 0 1 4.8-4.8L8 4.4l.5-.5a3.4 3.4 0 0 1 4.8 4.8L8 13.7Z"
        fill="currentColor"
      />
    </svg>
  {/if}
</span>

<style>
  .ico {
    display: inline-flex;
    align-items: center;
    vertical-align: -2px;
    cursor: help;
  }
  .ico.comment {
    color: var(--pen-blue);
  }
  .ico.like {
    color: var(--margin);
  }
  svg {
    width: 13px;
    height: 13px;
    display: block;
  }
</style>
