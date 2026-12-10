<script lang="ts">
  import PageHeader from './PageHeader.svelte';
  import RequestLogView from '@/src/ui/request-log/RequestLogView.svelte';

  let { tabId = null }: { tabId?: number | null } = $props();
</script>

<PageHeader
  title="Request log"
  subtitle="Every request on a tab and the filter behind each block, plus what Velum hides and runs on the page. Kept in memory only and cleared when the tab closes."
/>

<RequestLogView {tabId} />
