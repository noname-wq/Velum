<!--
  A message with markup around some of its `{name}` slots: a slot given as a
  snippet renders it, a string is shown as text. Messages never carry HTML.
-->
<script lang="ts">
  import type { Snippet } from 'svelte';
  import { tParts, type MessageKey } from '@/src/i18n';

  let { key, slots = {} }: { key: MessageKey; slots?: Record<string, Snippet | string | number> } = $props();

  const parts = $derived(tParts(key));
</script>

{#each parts as part, i (i)}{#if i % 2 === 0}{part}{:else}{@const slot = slots[part]}{#if typeof slot === 'function'}{@render slot()}{:else if slot !== undefined}{slot}{:else}{`{${part}}`}{/if}{/if}{/each}
