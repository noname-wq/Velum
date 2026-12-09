<script lang="ts">
  let { size = 28 }: { size?: number } = $props();
  const id = `velum-g-${Math.random().toString(36).slice(2, 8)}`;
</script>

<!-- Velum mark: a curtain rod with two drapes drawn back into a "V". -->
<svg width={size} height={size} viewBox="0 0 128 128" aria-label="Velum" role="img">
  <defs>
    <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#7c6cf2" />
      <stop offset="1" stop-color="#4a2fc4" />
    </linearGradient>
  </defs>
  <rect width="128" height="128" rx="30" fill="url(#{id})" />
  <rect x="22" y="24" width="84" height="7" rx="3.5" fill="#fff" opacity="0.95" />
  <path d="M26 36h30c0 26 3 46 8 66-16-16-34-38-38-66z" fill="#fff" opacity="0.95" />
  <path d="M102 36H72c0 26-3 46-8 66 16-16 34-38 38-66z" fill="#fff" opacity="0.78" />
</svg>
