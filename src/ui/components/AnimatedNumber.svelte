<script lang="ts">
  import { Tween } from 'svelte/motion';
  import { cubicOut } from 'svelte/easing';

  let { value, format = (n: number) => Math.round(n).toLocaleString() }: {
    value: number;
    format?: (n: number) => string;
  } = $props();

  const tween = new Tween(0, { duration: 650, easing: cubicOut });
  $effect(() => {
    tween.target = value;
  });
</script>

<span class="tabular-nums">{format(tween.current)}</span>
