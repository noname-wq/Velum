# Permissions and data disclosures

Answers for the privacy and permission sections of each store's submission form. They must stay
true to the code: when a permission is added or its use changes, update this file, the table in
[`PRIVACY.md`](../PRIVACY.md#permissions-and-why-they-are-needed) and `wxt.config.ts` together.

## Single purpose (Chrome Web Store, Edge)

```text
Velum is a content blocker: it blocks ads, trackers and other unwanted page content (cookie banners, annoyances, known malicious sites) and limits how pages track the user. Every feature serves that purpose: choosing what to block, showing what was blocked, and fixing sites the blocking breaks.
```

## Permission justifications (Chrome Web Store, “Privacy practices” tab)

The Chromium build (`.output/chrome-mv3`) asks for these permissions. The Firefox build has no
`declarativeNetRequest*` or `offscreen`, and adds `webRequestBlocking` and `dns` (see
[Firefox](#firefox-add-ons) below).

| Permission | Justification |
| --- | --- |
| `declarativeNetRequest` | Blocks ad, tracker and malicious requests with the filter lists compiled into static rulesets, applies the user's exceptions, pauses and own filters as dynamic rules, removes tracking parameters from addresses, skips click-tracking redirects and sends the Global Privacy Control header. |
| `declarativeNetRequestFeedback` | Reads which rule matched a request in the user's tab, to show per-page counters and to name the filter and list behind each block in the request log. Nothing is stored beyond the browsing session or sent anywhere. |
| `webRequest` | Observes (never blocks or changes) requests to build the per-tab request log, which is kept in session storage only and cleared when the tab closes. |
| `scripting` | Injects element-hiding styles, the filter lists' scriptlets (bundled in the package), the cookie-banner “reject all” script and the element zapper into the pages the user visits. One of the scriptlets keeps commands of “paste this into a terminal” scams from being written to the clipboard; it never reads the clipboard. When a tab a page opened matches an ad pop-up filter, checks whether the user clicked a link to it or has used the opened page, so that only ad tabs are closed. |
| `tabs` | Shows the current site and its counters in the popup, reloads a tab when settings change or “Fix this site” tests it, lists open tabs in the request log, and closes tabs that pages open to addresses on ad pop-up filters. |
| `webNavigation` | Applies site-specific hiding, scriptlets and cookie-banner rejection as soon as a page or frame starts loading, and tells which tabs a page opened, so that ad pop-ups can be closed. |
| `storage` | Saves settings, per-site choices and the user's own filters on the device, and in the browser account's sync storage only if the user turns sync on. |
| `alarms` | Checks every 6 hours for signed filter-list updates (only while that setting is on), refreshes the filter lists the user subscribed to, and turns protection back on when a temporary pause ends. |
| `privacy` | Turns off hyperlink auditing (`<a ping>`) and, if the user chooses, keeps WebRTC behind the user's proxy. Settings are released, not reversed, when switched off. |
| `contextMenus` | Adds three actions for the current page to the right-click menu: hide an element, pause or resume protection on the site, and open the request log. The user can remove them in Settings. |
| `offscreen` | Compiles filter lists the user subscribed to in a short-lived offscreen document, because the service worker cannot hold the filter converter. |
| Host permission `<all_urls>` | A content blocker must act on every site the user visits: hide elements, run scriptlets, reject cookie banners, and apply blocking and redirect rules to requests to any host. |

## Remote code (Chrome Web Store)

```text
No, I am not using remote code. All JavaScript is in the package. The only file Velum downloads on its own is a filter-list update every 6 hours, which is data (blocking rules, CSS selectors and arguments for scriptlets bundled in the package), verified with an Ed25519 signature before use and never executed. Filter lists the user subscribes to are also data, compiled into rules on the device; they may only call scriptlets bundled in the package.
```

## Data usage (Chrome Web Store, Edge)

Velum collects none of the listed kinds of user data. In the Chrome Web Store form, tick none of
the data types and tick all three certifications:

- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

Notes for reviewers who ask, consistent with [`PRIVACY.md`](../PRIVACY.md):

- The request log, the record of answered cookie banners and the breakage hint live in session storage and are cleared with the tab.
- The privacy report keeps blocked third-party domains with counts and salted hashes of the sites
  visited (never their names) on the device for five weeks; it is never sent anywhere.
- Sync, when the user turns it on, uses the browser's own `storage.sync`; Velum has no server.

Privacy policy URL: https://github.com/noname-wq/Velum/blob/main/PRIVACY.md

## Firefox Add-ons

- **Data collection:** none. The manifest declares
  `browser_specific_settings.gecko.data_collection_permissions.required: ["none"]`.
- **`webRequest`, `webRequestBlocking`:** Firefox has no static rulesets for Velum to use, so Velum
  applies the same compiled rules itself, with Chromium's semantics, in a blocking `webRequest`
  listener. Requests are matched in memory; nothing is recorded beyond the session-only request log. On
  sites with HTML filters (`##^`) or `$replace` filters, `filterResponseData` removes the elements or changes
  the text the filters name before the page reads the response; it is held in memory for that moment only and
  is never stored or sent.
- **`dns`:** checks the canonical name (CNAME) of request hosts, so trackers disguised as a
  first-party subdomain are blocked. Requests through a proxy are never looked up, answers are kept
  in memory only, and the user can turn it off (Settings, “Uncover hidden trackers”).
- The other permissions are used as described for the Chrome Web Store above.
- **Source code:** required, because the package is built with Vite and contains compiled filter
  lists. Upload the `velum-<version>-sources.zip` of the same release and paste
  [`firefox-review-notes.md`](firefox-review-notes.md) into “Notes to reviewer”.

## Microsoft Edge Add-ons

Edge takes the Chromium package unchanged (`velum-<version>-chrome.zip`). Its form asks for the
same privacy policy URL and, under “Properties”, whether the extension collects personal data:
answer no. The permission justifications above can be pasted into “Notes for certification”.
