<script lang="ts">
  import PageHeader from './PageHeader.svelte';
  import Icon, { type IconName } from '@/src/ui/components/Icon.svelte';

  let { title, text, icon }: { title: string; text: string; icon: IconName } = $props();
</script>

<PageHeader {title} />

<div class="rounded-2xl bg-surface px-6 py-20 text-center shadow-card ring-1 ring-line ring-inset">
  <div class="mx-auto grid size-14 place-items-center rounded-2xl bg-brand-soft text-brand"><Icon name={icon} size={24} /></div>
  <h2 class="mt-5 text-[16px] font-semibold">Coming in a later milestone</h2>
  <p class="mx-auto mt-1.5 max-w-md text-[14px] leading-relaxed text-muted">{text}</p>
</div>
