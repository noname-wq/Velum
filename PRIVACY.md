# Privacy Policy

_Last updated: 27 December 2026_

Velum is built to protect your privacy, and it holds itself to the same standard.

## Summary

**Velum does not collect, transmit, sell or share any personal data.** It has no analytics,
no accounts and no servers that receive anything about you. The only request it makes on its own
is a download of signed filter-list updates every 6 hours, which carries no identifiers and can be turned
off (see [Filter updates](#filter-updates)). If you subscribe to filter lists by address, Velum
downloads those too (see [Subscribed lists](#subscribed-lists)). Your settings leave the device
only when you export a backup or turn on browser sync (see [Backups and sync](#backups-and-sync)).

## What stays on your device

Velum stores the following in your browser’s local extension storage so it can work:

| Data | Purpose |
| --- | --- |
| Your settings (theme, default protection level, badge preference, cookie auto-reject) | Remember your choices |
| Sites you paused or customised, exceptions made with “Fix this site” (including sites where cookie auto-reject is off), and the selectors of elements you hid with the element zapper | Apply per-site behaviour |
| Temporary pauses: the site and when the pause ends. In memory only: never backed up or synced, gone when you quit the browser | Turn protection back on by itself |
| Enabled filter lists | Decide which rules are active |
| The filter update in effect and the time of the last check | Apply list changes published since the release |
| Your own filters (“My filters”), the addresses of lists you subscribed to, and both in compiled form | Apply your filters |
| Aggregate counters (total requests blocked, by category) | Show your statistics |
| The privacy report: per day, the domains of third-party trackers blocked, how often, and short salted hashes of the sites they were blocked on | Show which companies tried to follow you, and on how many sites |

This data never leaves your browser unless you export a backup or turn on sync (below). Uninstalling
Velum deletes it.

### Privacy report

While the privacy report is on (Settings, “Keep a privacy report”; on by default), Velum notes
each third-party request that an ad or tracker list blocked: the day, the blocked domain (for
example `doubleclick.net`) and the site it was blocked on. The site is not stored by name: it is
reduced to a short hash mixed with a random value created on your device, so the report can count
on how many different sites a company tried to follow you, but cannot list them. Days older than
five weeks are deleted. The report is grouped by company in the dashboard with a map that ships
with Velum; nothing is looked up online. “Clear report” deletes it and starts over with a new
random value, and turning the setting off deletes it and stops counting. The report is not part
of backups or sync.

### Private windows

Browsers keep extensions out of private (incognito) windows unless you allow them there. If you allow Velum,
it protects those pages like any other, but writes nothing about them to disk: they are left out of the
privacy report and of the blocked-request counters. The request log and the other session data described
below are held in memory only, as everywhere, and are gone when the tab closes. Only choices you make
yourself in a private window, such as pausing a site for good or hiding an element, are kept like your
other settings.

### Request log

To show what a page loaded and which filter blocked what, Velum keeps a log of each tab’s
requests (address, type, time and outcome) for the page currently open in that tab. The log is
held in the browser’s **session storage**: it is kept in memory only, never written to disk, and
is deleted when you close the tab, navigate to another page, or quit the browser. In Chromium
browsers, the addresses Velum blocked on a page you just left stay in session storage for up to a few
minutes more, until the filters that blocked them are known and counted. The log is never sent
anywhere. The “Velum” panel in the browser’s developer tools shows the same log for the inspected
tab; it reads the log only while it is open and keeps nothing of its own.

The log’s “On this page” view shows which hiding rules match elements on the page and which
scriptlets run there. It is computed only when you open that view, by a small script that counts
matching elements in the tab’s frames without changing them; the result is shown in the dashboard
and not stored at all. The view also says what happened to the page’s cookie banners. This cannot be
worked out later, so Velum notes it when it answers a banner: the consent platform, the host of the
frame and the result. The note is kept in session storage only and deleted when you leave the page or
close the tab.

“Fix this site” keeps its progress (which tests ran and your answers) in session storage in the
same way, and deletes it when the test ends or the tab closes.

To suggest “Fix this site” when a page looks broken, Velum notes in session storage, per tab, the
site open in it, when you reloaded it in the last few minutes, and how many script errors the
current page reported. The errors are counted by a small script in the page's top frame; only the
counts reach Velum, never the error messages or the page's content. This is deleted when you
close the tab, is not collected on paused sites, and can be turned off in Settings (“Suggest a
fix when a page looks broken”).

### Cookie banners

When cookie auto-reject is on, Velum answers cookie-consent banners on your behalf with
**“reject all”** (it never accepts). On the page, it looks for known consent platforms and clicks
their reject or opt-out controls, or calls the platform’s own opt-out function in the page. The
website then records your refusal the way it normally would, usually in its own cookie. Velum
notes what it did with a banner in session storage only, until you leave the page or close the tab
(see [Request log](#request-log)), and sends nothing anywhere: the consent-platform rules ship
inside the extension and are never downloaded at runtime. Turn it off in Settings, or for a single
site in the popup.

### Clipboard protection

With **Stop “paste this command” scams** on (the default), a small script in the pages you visit checks
text at the moment a page tries to put it on your clipboard. Text that looks like a command of a known
scam is kept out, and a notice shows it to you. The script never reads what is already on your clipboard;
the text it checks stays in the page and is not stored or sent anywhere.

### Pages filtered in Firefox

Some filters change what a site sends: HTML filters remove elements from a page, and `$replace` filters change
the text of a page, a script or an answer to one. On sites with such filters, Firefox hands Velum the response
before the page reads it. It is held in memory for that moment only. What was changed (the filter and a count) is kept in session storage for the request log's “On this page” view and deleted when you leave the
page or close the tab.

### Clean links, link unwrapping and Global Privacy Control

With **Clean links** on, Velum removes known tracking parameters (such as `utm_source`, `fbclid`
and `gclid`) from the address of a page or frame before it loads. The browser does this itself
from a fixed list built into Velum; no address is stored or sent anywhere.

With **Skip tracking redirects** on, a link that passes through a known click-logging redirect
(for example `google.com/url?q=…` or `l.facebook.com/l.php?u=…`, and those that the filter lists you
use name) is sent by the browser to a page inside Velum instead, which reads the destination from the
address and opens it. The redirect
service never receives the request. AMP addresses on Google and the AMP cache are opened on the
publisher’s own site. Nothing is stored or sent anywhere.

With **Global Privacy Control** on, every request carries the `Sec-GPC: 1` header and pages see
`navigator.globalPrivacyControl` as `true`. This tells websites that you do not want your
personal data sold or shared; in some jurisdictions they are required to honour it. It reveals
nothing about you beyond that preference.

All three are on by default, are off on sites where Velum is paused, and can be turned off in Settings.

### Dangerous-site warning

The security lists (malware and phishing sites) ship inside Velum and are matched by the browser
itself. When you open one of those sites, the browser shows Velum’s warning page instead, before
any request reaches the site; the address you were opening is passed to that page within the
browser and is not stored or sent anywhere. If you choose “Continue anyway”, Velum lets that site
load in that tab until you close it; this choice is kept in the browser’s session memory only.
Turning the security lists off under Filter lists turns the warning off too.

### Leak protection

With **Block link-click pings** on (the default), Velum turns off the browser's hyperlink
auditing, so a link marked with a `ping` address no longer sends a separate request there when you
click it. With **Keep WebRTC behind your proxy** on (off by default), the browser routes WebRTC
traffic through your proxy, so pages cannot use it to learn the IP address behind the proxy.

Both are browser-wide settings, so they also apply on sites where Velum is paused. When you
turn one off, Velum hands the setting back to the browser instead of changing it further. If your
organisation or another extension controls a setting, Velum leaves it alone and says so in Settings.

### Backups and sync

**Export backup** in Settings saves your settings, the sites you customised (including paused sites,
exceptions and hidden elements), your list choices, My filters and the addresses of lists you
subscribed to in a file you choose where to keep. By default the file is encrypted with a password
you pick (AES-256-GCM with a PBKDF2-SHA-256 key); Velum does not keep the password and cannot recover
it. Counters, the request log and filter updates are not included. Restoring a backup checks every
field of the file before anything is stored.

**Import from uBlock Origin** reads the backup file you choose on your device and adds its filters, lists
and trusted sites to your own. The file itself is not kept or sent anywhere. Lists you had added in uBlock
Origin by address become subscriptions, so Velum downloads them from those addresses.

**Sync across browsers** is off by default. When you turn it on, the same data as in a backup is kept
in your browser's extension sync storage, so every browser signed in to your browser account (for
example a Google account in Chrome, or Firefox Sync) uses the same settings. Firefox for Android
keeps extension sync storage on the device, so sync is not offered there. It is stored and
transmitted by your browser's sync service under that service's privacy policy (Chrome encrypts it
end to end only if you set a sync passphrase). Velum has no server of its own, adds no identifiers and
sees nothing of it outside your browsers. Turning sync off removes Velum's data from your account;
your browsers keep their current settings.

### Policies set by an organisation

If your organisation manages your browser, it may set some of Velum's settings through the
browser's enterprise policies (`storage.managed`). Velum reads that policy from the browser on your
device, applies it and marks what it sets as “Set by your organisation”. It does not store a copy,
report anything back to your organisation, or include the policy in backups or sync. A policy may
subscribe to filter lists, which Velum then downloads like lists you subscribe to yourself.

### Filter updates

Filter lists change several times a day, so between releases Velum downloads the changes to its bundled
lists every 6 hours (and when you click “Check now” under Filter lists) from
`https://noname-wq.github.io/Velum/updates/v1/`, a static file host (GitHub Pages). The request:

- asks for one file named after the version of the lists bundled with your copy of Velum (the
  build id), which every installation of that release shares;
- sends no cookies, no referrer, no query string and no custom headers. Like any web server,
  GitHub sees your IP address and the browser’s standard request headers; Velum has no access to
  its logs;
- is never combined with anything about you, your browsing or your settings.

The file is signed. Velum checks the signature with a public key bundled in the extension and
validates its contents before applying anything; a file that fails either check is ignored. Updates
contain filter rules, pop-up filters, and element-hiding and scriptlet data only, never program code. Turn
**Update filters between releases** off in Settings to stop the downloads; the update in effect is
then removed and the lists bundled with the release are used.

### Subscribed lists

When you subscribe to a filter list under My filters, Velum downloads it from the address you
entered, and again about once a day while the subscription is on (“Update” downloads it at once).
The request sends no cookies, no referrer and no custom headers; the server sees your IP address and
the browser’s standard request headers, as with any download. Lists are compiled on your device and
contain filter rules only: element hiding and scriptlet arguments from a list are data, and the
scriptlet code always comes from the package. Lists you subscribe to cannot use `trusted-*`
scriptlets. Remove a subscription to stop its downloads.

### Reports to list maintainers

“Report” in the element zapper, in “Fix this site” and on the dangerous-site warning opens a Velum
page with a draft issue for the filter list's maintainers: the page address (without anything after
`?` or `#`), the filters involved, your description, and your browser's name and major version with
Velum's version. Nothing leaves your device while you review and edit it. Only when you choose
“Open on GitHub” or “Open on GitLab” does the browser open the list's public issue tracker with the
draft in the address of that page, so the tracker's operator receives the draft then, like any page
you open. The issue is published only if you submit it there, under your own account.

## Permissions and why they are needed

| Permission | Why |
| --- | --- |
| `declarativeNetRequest`, `declarativeNetRequestFeedback` (Chromium) | Block requests natively, remove tracking parameters from addresses, skip tracking redirects, send the Global Privacy Control header, and count what was blocked on the current page |
| `webRequestBlocking` (Firefox) | The same in Firefox, where Velum applies its rules itself: block or replace requests, remove tracking parameters, skip tracking redirects, send the Global Privacy Control header and count what was blocked. Requests are checked in memory and never recorded beyond the session-only request log. Also removes elements from pages before they are shown, on sites with HTML filters |
| `dns` (Firefox) | Look up the real host behind a site's subdomain (its CNAME record), so trackers disguised as part of the site are blocked too. Lookups go through Firefox's own resolver, as loading the request would; requests that go through a proxy are never looked up, and the answers are kept in memory for a few minutes only. Turn it off in Settings, “Uncover hidden trackers” |
| `scripting`, host access to all sites | Hide ad and annoyance elements, run the filter lists’ scriptlets (small scripts that neutralise ad, anti-adblock and tracking code), reject cookie banners on the pages you visit, and tell links you clicked from ad tabs a page opened |
| `privacy` | Turn off hyperlink auditing (link-click pings) and, if you choose, keep WebRTC behind your proxy |
| `webNavigation` | Apply site-specific rules as soon as a page starts loading, and notice tabs that pages open, to close ad pop-ups |
| `webRequest` | Observe requests to build the request log described above (in Firefox, also to apply the rules, see `webRequestBlocking`) |
| `tabs` | Show the current site in the popup, reload it when you change settings, and close tabs that pages open to ads |
| `storage` | Save the settings listed above, and keep them in your browser account's sync storage if you turn sync on |
| `alarms` | Check for filter updates every 6 hours (only while filter updates are on), refresh subscribed lists and end temporary pauses |
| `contextMenus` | Add Velum's actions (hide an element, pause the site, open the request log) to the right-click menu; hide them in Settings |
| `offscreen` (Chromium) | Compile the lists you subscribed to in a short-lived background page, since the service worker cannot hold the filter converter |

Velum never reads page content for any purpose other than applying filters (for example,
matching an element’s text against a filter that hides “Sponsored” posts), and never sends it
anywhere. To apply generic hiding filters only where they can match, a small script tells Velum’s
own background which class names and ids a page uses; this stays inside the browser, is not
stored, and is discarded once the matching styles are applied.

When a filter replaces a request instead of blocking it (`$redirect`), the page receives a
harmless stand-in file bundled with Velum, such as an empty script or a transparent image. These
files are served from a per-session address, so websites cannot use them to detect Velum.

## Network requests made by Velum

Filter lists and cookie-banner rules are downloaded when the extension is **built** and ship
inside the package. At runtime Velum makes one kind of request on its own: the regular check for
signed filter updates described under [Filter updates](#filter-updates), which you can turn off.
Lists you subscribe to are downloaded from the addresses you chose (see
[Subscribed lists](#subscribed-lists)).
Cookie-banner rules are never downloaded at runtime. Pages linked from the dashboard (for example,
a filter list’s homepage or its issue tracker for a report) open only when you click them.

## Changes

Changes to this policy will be published in this file and noted in the release notes.

## Contact

Please open an issue in the project repository.
