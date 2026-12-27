<script lang="ts">
  import { Tween } from 'svelte/motion';
  import { cubicOut } from 'svelte/easing';
  import { fmt } from '@/src/i18n';

  let { value, format = (n: number) => fmt(Math.round(n)) }: {
    value: number;
    format?: (n: number) => string;
  } = $props();

  const tween = new Tween(0, { duration: 650, easing: cubicOut });
  $effect(() => {
    tween.target = value;
  });
</script>

<span class="tabular-nums">{format(tween.current)}</span>
