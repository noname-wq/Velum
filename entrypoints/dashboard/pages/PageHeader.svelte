<script lang="ts">
  import type { Snippet } from 'svelte';

  let { title, subtitle, actions }: { title: string; subtitle?: string; actions?: Snippet } = $props();
</script>

<header class="mb-5 flex flex-col gap-4 sm:mb-7 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
  <div>
    <h1 class="text-[23px] font-semibold sm:text-[26px] tracking-tight">{title}</h1>
    {#if subtitle}<p class="mt-1 text-[14px] text-muted">{subtitle}</p>{/if}
  </div>
  {#if actions}<div class="flex flex-wrap items-center gap-2 sm:shrink-0">{@render actions()}</div>{/if}
</header>
