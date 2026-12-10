/**
 * Malicious-site warning: the page a navigation to a host on an enabled
 * security list is sent to by the rules in `src/engine/threats.ts`. The
 * address arrives in the fragment. “Go back” leaves; “Continue anyway” asks
 * the background to allow the host in this tab, then opens the address.
 */
import '@/src/ui/app.css';
import { browser } from 'wxt/browser';
import { applyTheme, getSettings } from '@/src/storage/settings';
import { isExtension } from '@/src/platform/ext';
import { initI18n, t, translateDocument } from '@/src/i18n';
import { httpHostname, type ThreatLookup, type ThreatMessage } from '@/src/engine/threats-core';
import { reportableList, reportRoute } from '@/src/engine/report-core';

const $ = (id: string) => document.getElementById(id)!;
const target = location.hash.slice(1);
const hostname = httpHostname(target);
const send = (msg: ThreatMessage) => browser.runtime.sendMessage(msg);

const settings = await getSettings();
applyTheme(settings.theme);
await initI18n(settings.language);
translateDocument();

// Only a top-level page with an http(s) address; a site cannot use this page in a frame.
if (window.top === window && hostname) {
  $('host').textContent = hostname;
  document.title = t('warning_doc_title', { host: hostname });
  const lookup = isExtension
    ? (send({ type: 'threat:lookup', url: target }) as Promise<ThreatLookup | null>)
    : Promise.resolve({ lists: ['Phishing URL Blocklist'], rulesets: ['security-phishing'] }); // design preview
  void lookup.then((res) => {
    if (res?.lists.length) $('lists').textContent = t('warning_reported_by', { lists: new Intl.ListFormat(document.documentElement.lang).format(res.lists) });
    // A mistake goes to the maintainers of the lists that report the site; the user sees the report first.
    const lists = res?.rulesets.filter((id) => reportableList(id)) ?? [];
    if (!lists.length) return;
    $('report').hidden = false;
    $('report').addEventListener('click', () => {
      const hash = `#/${reportRoute({ kind: 'dangerous', page: target, lists })}`;
      if (isExtension) void browser.tabs.create({ url: browser.runtime.getURL(`/dashboard.html${hash}`) });
      else window.open(`dashboard.html${hash}`);
    });
  });

  // Opened straight into this tab: there is nowhere to go back to, so close it.
  const canGoBack = history.length > 1;
  if (!canGoBack) $('back').textContent = t('page_close_tab');
  $('back').addEventListener('click', () => {
    if (canGoBack) history.back();
    else
      void browser.tabs.getCurrent().then((tab) => {
        if (tab?.id !== undefined) return browser.tabs.remove(tab.id);
      });
  });

  $('proceed').addEventListener('click', async () => {
    if (await send({ type: 'threat:proceed', url: target })) location.replace(target);
  });
  $('app').hidden = false;
}
