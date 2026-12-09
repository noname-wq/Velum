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
| Your settings (theme, default protection level, badge preference) | Remember your choices |
| Sites you paused or customised | Apply per-site behaviour |
| Enabled filter lists | Decide which rules are active |
| Aggregate counters (total requests blocked, by category) | Show your statistics |

This data never leaves your browser. Uninstalling Velum deletes it.

## Permissions and why they are needed

| Permission | Why |
| --- | --- |
| `declarativeNetRequest`, `declarativeNetRequestFeedback` | Block requests natively and count what was blocked on the current page |
| `scripting`, host access to all sites | Hide ad and annoyance elements on the pages you visit |
| `webNavigation` | Apply site-specific hiding rules as soon as a page starts loading |
| `tabs` | Show the current site in the popup and reload it when you change settings |
| `storage` | Save the settings listed above |

Velum never reads page content for any purpose other than hiding elements, and never sends it
anywhere.

## Network requests made by Velum

None at runtime. Filter lists are downloaded when the extension is **built** and ship inside the
package. Pages linked from the dashboard (for example, a filter list’s homepage) open only when
you click them.

## Changes

Changes to this policy will be published in this file and noted in the release notes.

## Contact

Please open an issue in the project repository.
