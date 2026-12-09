# Privacy Policy

_Last updated: 9 December 2026_

Velum is built to protect your privacy, and it holds itself to the same standard.

## Summary

**Velum does not collect, transmit, sell or share any personal data.** It has no servers,
no analytics and no accounts.

## What stays on your device

Velum stores the following in your browser’s local extension storage so it can work:

| Data | Purpose |
| --- | --- |
| Your settings (theme, default protection level, badge preference, cookie auto-reject) | Remember your choices |
| Sites you paused or customised, exceptions made with “Fix this site” (including sites where cookie auto-reject is off), and the selectors of elements you hid with the element zapper | Apply per-site behaviour |
| Enabled filter lists | Decide which rules are active |
| Aggregate counters (total requests blocked, by category) | Show your statistics |

This data never leaves your browser. Uninstalling Velum deletes it.

### Request log

To show what a page loaded and which filter blocked what, Velum keeps a log of each tab’s
requests (address, type, time and outcome) for the page currently open in that tab. The log is
held in the browser’s **session storage**: it is kept in memory only, never written to disk, and
is deleted when you close the tab, navigate to another page, or quit the browser. It is never sent
anywhere.

The log’s “On this page” view shows which hiding rules match elements on the page and which
scriptlets run there. It is computed only when you open that view, by a small script that counts
matching elements in the tab’s frames without changing them; the result is shown in the dashboard
and not stored at all.

“Fix this site” keeps its progress (which tests ran and your answers) in session storage in the
same way, and deletes it when the test ends or the tab closes.

### Cookie banners

When cookie auto-reject is on, Velum answers cookie-consent banners on your behalf with
**“reject all”** (it never accepts). On the page, it looks for known consent platforms and clicks
their reject or opt-out controls, or calls the platform’s own opt-out function in the page. The
website then records your refusal the way it normally would, usually in its own cookie. Velum
itself stores nothing about which banners it answered, and sends nothing anywhere: the
consent-platform rules ship inside the extension and are never downloaded at runtime. Turn it off
in Settings, or for a single site with “Fix this site”.

### Clean links, link unwrapping and Global Privacy Control

With **Clean links** on, Velum removes known tracking parameters (such as `utm_source`, `fbclid`
and `gclid`) from the address of a page or frame before it loads. The browser does this itself
from a fixed list built into Velum; no address is stored or sent anywhere.

With **Skip tracking redirects** on, a link that passes through a known click-logging redirect
(for example `google.com/url?q=…` or `l.facebook.com/l.php?u=…`) is sent by the browser to a page
inside Velum instead, which reads the destination from the address and opens it. The redirect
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

## Permissions and why they are needed

| Permission | Why |
| --- | --- |
| `declarativeNetRequest`, `declarativeNetRequestFeedback` | Block requests natively, remove tracking parameters from addresses, skip tracking redirects, send the Global Privacy Control header, and count what was blocked on the current page |
| `scripting`, host access to all sites | Hide ad and annoyance elements, run the filter lists’ scriptlets (small scripts that neutralise ad, anti-adblock and tracking code) and reject cookie banners on the pages you visit |
| `privacy` | Turn off hyperlink auditing (link-click pings) and, if you choose, keep WebRTC behind your proxy |
| `webNavigation` | Apply site-specific rules as soon as a page starts loading |
| `webRequest` | Observe (never modify or block) requests to build the request log described above |
| `tabs` | Show the current site in the popup and reload it when you change settings |
| `storage` | Save the settings listed above |

Velum never reads page content for any purpose other than applying filters (for example,
matching an element’s text against a filter that hides “Sponsored” posts), and never sends it
anywhere. To apply generic hiding filters only where they can match, a small script tells Velum’s
own background which class names and ids a page uses; this stays inside the browser, is not
stored, and is discarded once the matching styles are applied.

When a filter replaces a request instead of blocking it (`$redirect`), the page receives a
harmless stand-in file bundled with Velum, such as an empty script or a transparent image. These
files are served from a per-session address, so websites cannot use them to detect Velum.

## Network requests made by Velum

None at runtime. Filter lists and cookie-banner rules are downloaded when the extension is
**built** and ship inside the package. Pages linked from the dashboard (for example, a filter list’s homepage) open only when
you click them.

## Changes

Changes to this policy will be published in this file and noted in the release notes.

## Contact

Please open an issue in the project repository.
