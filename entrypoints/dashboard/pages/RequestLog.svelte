<script lang="ts">
  import PageHeader from './PageHeader.svelte';
  import RequestLogView from '@/src/ui/request-log/RequestLogView.svelte';
  import { t } from '@/src/i18n';

  let { tabId = null }: { tabId?: number | null } = $props();
</script>

<PageHeader title={t('nav_logger')} subtitle={t('log_page_subtitle')} />

<RequestLogView {tabId} />
