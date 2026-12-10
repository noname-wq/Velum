<!-- “Set by your organisation”, beside a control a managed policy locks (`src/storage/managed-core.ts`). -->
<script lang="ts">
  import Icon from './Icon.svelte';
  import { t } from '../../i18n';

  let { class: klass = '' }: { class?: string } = $props();
</script>

<span class={['flex items-center gap-1 text-[12px] font-medium text-subtle', klass]} data-managed>
  <Icon name="building" size={13} class="shrink-0" />{t('managed_note')}
</span>
