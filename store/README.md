# Store submissions

Everything needed to list Velum in the Chrome Web Store, Microsoft Edge Add-ons and Firefox
Add-ons (desktop and Android): listing texts, permission and privacy answers, images, notes for
reviewers, and a manual workflow that submits each release.

| File | Contents |
| --- | --- |
| [`listing.en.md`](listing.en.md) | Name, short description, description, category, links, screenshot captions |
| `listing.<language>.md` | The description and the captions in the other nine interface languages and in the Spanish of Argentina, Chile and Mexico |
| `translations.json` | Fingerprints of the English lines each translation was made from, see [Changing the texts](#changing-the-texts) |
| [`permissions.md`](permissions.md) | Single purpose, permission justifications, remote code, data usage answers |
| [`firefox-review-notes.md`](firefox-review-notes.md) | “Notes to reviewer” for Firefox Add-ons: how to rebuild the package from the sources zip |
| `images/` | Five 1280×800 screenshots, the 440×280 small promo tile and the 1400×560 marquee tile |
| `images/logo-300.png` | The 300×300 logo Edge asks for (the 128×128 store icon is `public/icon/128.png`) |

Regenerate the images after a visible change to the popup or the dashboard:

```bash
npm run build && npm run store:images
```

## Changing the texts

`listing.en.md` comes first; every translation says the same, line by line. After a change to the English
description, a caption or the short description (`extDescription`), `npm test` fails and names the lines to
translate again in each language:

```bash
npm run store:translated            # what is out of date, in every language
npm run store:translated -- de fr   # German and French are translated again
```

The second command refuses a language while a changed line still has its old translation. Add
`--unchanged` when the old wording still says the same, for example after a typing error in English.
Then update the pages of the stores by hand.

## Packages

The release workflow (`.github/workflows/release.yml`, run by pushing a `v*` tag) attaches to the
GitHub release:

| File | Store |
| --- | --- |
| `velum-<version>-chrome.zip` | Chrome Web Store and Microsoft Edge Add-ons (the same package) |
| `velum-<version>-firefox.zip` | Firefox Add-ons, desktop and Android |
| `velum-<version>-sources.zip` | Firefox Add-ons, “Source code” |

Always submit the release's zips rather than a local build: filter updates are published per build
id, and only the release's packages share the id of the update baseline.

The Firefox build is reproducible: the sources zip carries the filter lists exactly as they were
downloaded for the release (`.cache/lists`), and `npm run build:firefox:offline` in the unpacked
zip gives a `.output/firefox-mv2` identical to the package, file for file.

## First submission

Each store's first version is created by hand in its developer dashboard; later versions can go
through the [publishing workflow](#later-versions).

### Chrome Web Store

1. Register a developer account at the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole)
   (one-time registration fee) and verify the contact email.
2. “New item”: upload `velum-<version>-chrome.zip`.
3. **Store listing:** description, category and links from `listing.en.md`. Icon: taken from the
   package. Screenshots `images/screenshot-*.png`, small promo tile and marquee from the same folder.
4. **Privacy practices:** single purpose, each permission's justification, remote code and data
   usage, all from `permissions.md`; privacy policy URL from `listing.en.md`.
5. **Distribution:** public, all regions. Submit for review.

### Microsoft Edge Add-ons

1. Register in [Partner Center](https://partner.microsoft.com/dashboard/microsoftedge/overview)
   (no fee).
2. “Create new extension”: upload `velum-<version>-chrome.zip`.
3. **Availability:** public, all markets. **Properties:** category Productivity, privacy policy URL,
   website and support links, “collects personal data”: no.
4. **Store listings:** English, from `listing.en.md`; logo `images/logo-300.png`, tiles and
   screenshots from `images/`.
5. Paste the permission justifications from `permissions.md` into “Notes for certification” and
   publish.

### Firefox Add-ons

1. Sign in at the [Add-on Developer Hub](https://addons.mozilla.org/developers/) (no fee). Submitting
   asks for two-step authentication on the Mozilla account and, the first time, the distribution agreement.
2. “Submit a New Add-on”, on this site (listed), for Firefox and Firefox for Android: upload
   `velum-<version>-firefox.zip`. The add-on id is `velum@velum.dev` (from the manifest).
3. **Describe add-on:** the summary comes from the manifest; description from `listing.en.md`,
   category Privacy & Security, support website the issues page. Licence: “Other”, named
   “GNU General Public License v3.0 or later”, with the text of `LICENSE` (the built-in choices are
   “only” licences). Privacy policy: paste the text of `PRIVACY.md` (Firefox Add-ons stores the
   policy itself rather than a link). Paste `firefox-review-notes.md` into “Notes to Reviewer”: the
   field takes at most 3000 characters, which `tests/store.test.ts` checks.
4. **Source code** (asked after “Submit Version”): yes, upload `velum-<version>-sources.zip`.
5. **Images** (“Manage Listing” once the version is submitted): screenshots from `images/` with the
   captions from `listing.en.md`.
6. **Other languages:** pick a language under “Localize for”, then fill in the summary (`extDescription` of
   that language), the description and the captions from `listing.<language>.md`. `es` goes under
   “Español (de España)”, `es-AR`, `es-CL` and `es-MX` under the Spanish of their country, with the
   summary of `es`. The privacy policy stays in English.

## Later versions

Push the `v<version>` tag, wait for the release workflow, then run **Publish to stores** from the
repository's Actions tab with the tag, the stores, and “dry run” first. The workflow uploads the
release's zips and submits them for review; for Firefox it also uploads the sources zip and these
review notes.

The workflow does not change the listings. After a release, update by hand what changed: the description
and captions in every language, the screenshots and, on Firefox Add-ons, the text of `PRIVACY.md`.

It reads these repository secrets (Settings › Secrets and variables › Actions). A store whose
secrets are missing is skipped.

| Secret | Where it comes from |
| --- | --- |
| `CHROME_EXTENSION_ID` | The item's id in the Developer Dashboard |
| `CHROME_PUBLISHER_ID` | Developer Dashboard › Account |
| `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL`, `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY` | A Google Cloud service account with the Chrome Web Store API enabled, added to the publisher under Account › Service accounts |
| `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, `EDGE_API_KEY` | Partner Center › Microsoft Edge › Publish API |
| `FIREFOX_JWT_ISSUER`, `FIREFOX_JWT_SECRET` | Add-on Developer Hub › Tools › Manage API Keys |

Store reviews can still ask for changes; answer them in each dashboard. Listing texts and images
are not sent by the workflow: update them by hand when they change.
