<script lang="ts" generics="T extends string">
  let {
    options,
    value = $bindable(),
    label,
    disabled = false,
    onchange,
  }: {
    options: readonly { id: T; label: string; hint?: string }[];
    value: T;
    label: string;
    disabled?: boolean;
    onchange?: (value: T) => void;
  } = $props();

  const index = $derived(Math.max(0, options.findIndex((o) => o.id === value)));

  function pick(id: T) {
    if (disabled || id === value) return;
    value = id;
    onchange?.(id);
  }

  function onkeydown(e: KeyboardEvent) {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = options[(index + step + options.length) % options.length];
    if (next) pick(next.id);
  }
</script>

<div
  role="radiogroup"
  aria-label={label}
  tabindex="-1"
  {onkeydown}
  class="relative grid rounded-xl bg-surface-2 p-1 ring-1 ring-line ring-inset"
  class:opacity-50={disabled}
  style="grid-template-columns: repeat({options.length}, minmax(0, 1fr));"
>
  <span
    aria-hidden="true"
    class="absolute top-1 bottom-1 left-1 rounded-lg bg-surface shadow-card ring-1 ring-line transition-transform duration-200 ease-out"
    style="width: calc((100% - 0.5rem) / {options.length}); transform: translateX({index * 100}%);"
  ></span>
  {#each options as opt (opt.id)}
    <button
      type="button"
      role="radio"
      aria-checked={opt.id === value}
      tabindex={opt.id === value ? 0 : -1}
      {disabled}
      onclick={() => pick(opt.id)}
      class={[
        'relative z-10 rounded-lg px-0.5 py-1.5 sm:px-2 text-[12.5px] font-medium transition-colors',
        opt.id === value ? 'text-fg' : 'text-muted hover:text-fg',
      ]}
    >
      {opt.label}
    </button>
  {/each}
</div>
