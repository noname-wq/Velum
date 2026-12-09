<script lang="ts">
  let {
    checked = $bindable(false),
    label,
    size = 'md',
    disabled = false,
    onchange,
  }: {
    checked?: boolean;
    label: string;
    size?: 'md' | 'lg';
    disabled?: boolean;
    onchange?: (value: boolean) => void;
  } = $props();

  function toggle() {
    if (disabled) return;
    checked = !checked;
    onchange?.(checked);
  }
</script>

<button
  type="button"
  role="switch"
  aria-checked={checked}
  aria-label={label}
  {disabled}
  onclick={toggle}
  class={[
    'relative inline-flex shrink-0 items-center rounded-full transition-colors duration-200',
    'disabled:cursor-not-allowed disabled:opacity-50',
    size === 'lg' ? 'h-8 w-14' : 'h-6 w-10',
    checked ? 'bg-brand' : 'bg-surface-3 ring-1 ring-line-strong ring-inset',
  ]}
>
  <span
    class={[
      'absolute rounded-full bg-white shadow-sm transition-transform duration-200 ease-out',
      size === 'lg' ? 'size-6 left-1' : 'size-[18px] left-[3px]',
      checked && (size === 'lg' ? 'translate-x-6' : 'translate-x-4'),
    ]}
  ></span>
</button>
