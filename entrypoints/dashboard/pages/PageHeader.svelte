<script lang="ts">
  import type { Snippet } from 'svelte';

  let { title, subtitle, actions }: { title: string; subtitle?: string; actions?: Snippet } = $props();
</script>

<header class="mb-7 flex items-end justify-between gap-6">
  <div>
    <h1 class="text-[26px] font-semibold tracking-tight">{title}</h1>
    {#if subtitle}<p class="mt-1 text-[14px] text-muted">{subtitle}</p>{/if}
  </div>
  {#if actions}<div class="flex shrink-0 items-center gap-2">{@render actions()}</div>{/if}
</header>
