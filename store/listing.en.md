# Store listing: English

Copy each block into the store field named in its heading. The description is plain text, so it
pastes unchanged into the Chrome Web Store, Microsoft Edge Add-ons and Firefox Add-ons (which also
accepts it as is). Keep it in step with the release and with its translations
(`listing.<language>.md`), which `tests/store.test.ts` compares with this file. The description and the
captions are translated; the screenshots are in English.

## Name

```text
Velum
```

## Short description

Chrome Web Store and Edge read it from the manifest (`extDescription`, at most 132 characters);
Firefox Add-ons calls it “Summary” (at most 250 characters).

```text
Calm, fast, privacy-first blocker for ads, trackers and annoyances.
```

## Category

| Store | Category |
| --- | --- |
| Chrome Web Store | Privacy & Security |
| Microsoft Edge Add-ons | Productivity |
| Firefox Add-ons | Privacy & Security; Firefox for Android: Security & Privacy |

Firefox Add-ons tags: `ad blocker`, `anti-tracker`, `privacy`, `security`, `content blocker`.

## Links

| Field | Value |
| --- | --- |
| Homepage / website | https://github.com/noname-wq/Velum |
| Support | https://github.com/noname-wq/Velum/issues |
| Privacy policy | https://github.com/noname-wq/Velum/blob/main/PRIVACY.md |
| Licence (Firefox Add-ons) | GNU General Public License v3.0 or later |

## Description

```text
Velum blocks ads, trackers and annoyances quietly and fast, and explains what it did. It has no telemetry, no accounts, no “acceptable ads” and no prompts to upgrade or donate. It is free and open source (GPL-3.0).

FAST BY DESIGN
• The built-in filter lists (EasyList, EasyPrivacy, uBlock filters, AdGuard lists and more) are compiled into ready-made blocking rules before each release, so your browser does not have to process the raw lists.
• Element hiding is lazy: only the hiding rules a page can use are applied, which keeps pages light.
• Small scripts from the filter lists defuse video ads, anti-adblock walls and trackers before the page's own scripts run.
• Tabs that pages open to known ad addresses are closed by themselves. Links you click stay open.

PROTECTION THAT FITS EACH SITE
• Four levels, by default or per site: Relaxed only blocks requests; Balanced also hides leftovers; Strict also blocks third-party fonts and frames; Lockdown also blocks third-party scripts.
• Pause any site from the popup in one click, for good or just for a while.
• Hide an element or pause the site with a keyboard shortcut or from the right-click menu.

WHEN A SITE BREAKS
• “Fix this site” reloads the page with parts of the protection switched off, asks you whether it works, and narrows the cause down to one blocked address or feature. The fix applies to that site only and can be undone at any time.
• When a page looks broken, the popup suggests it on its own. That judgement is made on your device and never reported.

COOKIE BANNERS
• Velum answers cookie banners with “reject all” on sites that use a known consent platform (about 2,100 rules), then hides what is left. It never accepts. Turn it off globally, or per site from the popup.

MORE PRIVACY
• Tracking tags such as utm_source, fbclid and gclid are removed from addresses before the page loads.
• Sends the Global Privacy Control signal, which tells sites you opt out of the sale or sharing of your data.
• Links from search results and social networks that pass through click-tracking redirects open the destination directly.
• Links no longer send hidden “ping” requests, and WebRTC can be kept behind your proxy.
• A warning page appears before you open a site known for malware or phishing.
• Fake “verify you are human” pages that ask you to paste a command into Windows Run or a terminal cannot put known scam commands on your clipboard.
• Private windows, where you allow Velum, are left out of the counters and the privacy report.

SEE AND CONTROL EVERYTHING
• Request log: every request of a tab, with the exact filter and list behind each block, plus the hiding rules and scripts at work on the page. Also as a “Velum” panel in the developer tools.
• Element zapper: point at anything on a page and hide it, with a precision slider and undo.
• Privacy report: which companies tried to follow you this week and on how many sites, worked out on your device.
• Site tweaks: plain switches for YouTube Shorts, recommendations and comments, X trends and “Who to follow”, pop-ups, chat widgets, “open in app” banners, notification requests and autoplaying video.
• My filters: write your own filters in uBlock Origin or AdGuard syntax, with highlighting and line-by-line checks, or subscribe to any list by address.
• Report a missed ad or a broken site to the filter list's maintainers, with the report drafted for you. Nothing is sent until you file it yourself.
• Command palette (Ctrl+K), first-run setup, light and dark themes.
• In English, Ukrainian, German, French, Spanish, Portuguese (Brazil), Dutch, Turkish, Japanese and Simplified Chinese.

ALWAYS CURRENT, ALWAYS YOURS
• Filter lists update every 6 hours between releases through a small file that is signed and checked before it is applied. The download carries no identifiers and can be switched off.
• Import your filters, lists and trusted sites from a uBlock Origin backup.
• Export your settings to a password-encrypted backup, or keep them in sync through your browser account. Velum has no server.
• Organisations can set and lock Velum's settings through the browser's enterprise policies.

PRIVACY
Velum does not collect, transmit, sell or share any personal data. Everything it records, such as the request log and the privacy report, stays on your device. Privacy policy: https://github.com/noname-wq/Velum/blob/main/PRIVACY.md

Source code and issue tracker: https://github.com/noname-wq/Velum
```

## Screenshot captions

Firefox Add-ons shows a caption under each screenshot (`store/images/`); the other stores show
the images only.

| File | Caption |
| --- | --- |
| `screenshot-1-popup.png` | The popup: what was blocked on this page, the protection level, and one-click tools |
| `screenshot-2-overview.png` | The dashboard overview |
| `screenshot-3-request-log.png` | The request log names the filter and list behind every block |
| `screenshot-4-privacy-report.png` | The weekly privacy report, computed on your device |
| `screenshot-5-lists.png` | Filter lists, in the dark theme |
