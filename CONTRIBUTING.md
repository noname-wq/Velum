# Contributing to Velum

Thank you for helping make Velum better. This guide covers how to report problems and how to send
changes.

## Reporting problems

- **Ads or annoyances not blocked, or a site broken by Velum.** Open an issue with the page URL,
  your browser and version, and Velum’s version (shown in the dashboard sidebar). If pausing Velum
  on the site fixes it, say so.
- **Filter list problems** are usually best fixed upstream, at the list’s own repository (linked
  from *Filter lists* in the dashboard). Velum picks up fixes the next time lists are compiled.
- **Security issues:** please do not open a public issue; contact the maintainer privately.

## Development setup

```bash
npm install
npm run dev
```

See the [README](README.md#development) for all scripts.

## Before you open a pull request

```bash
npm run check      # types
npm test           # unit tests
npm run build && npm run test:e2e   # end-to-end, in real Chromium
npm run build:firefox && npm run test:e2e:firefox   # end-to-end, in your installed Firefox
```

All four must pass; CI runs them on every pull request, with the current Firefox release (set `FIREFOX`
to use another binary). The managed-configuration tests in both browsers give
the browser a real policy file by running it in a user and mount namespace (`unshare`); where
unprivileged user namespaces are disabled they are skipped, or fail in CI.

For changes that can break sites (default lists, levels, cosmetic filtering, scriptlets, cookie-banner
rejection), also run the breakage regression suite against live sites:

```bash
npm run build && npm run test:breakage -- --strict
```

It loads the sites in `tests/breakage/sites.json` with and without Velum and writes
`breakage-report/report.html`. Mention new findings in the pull request; if one is expected (a site
that only works without a tracker Velum must block), accept it with `--update-baseline` and commit
the changed `tests/breakage/baseline.json`. CI does not run this suite on pull requests: the
*Breakage suite* workflow runs it once a week on `main`, with `--strict`, and can be started by hand.
To add a site, append it to `sites.json` with a stable `id`, a public page that needs no sign-in, its
category and, where useful, key `selectors` and the other domains it serves its own files from
(`firstParty`).

## Guidelines

- **Commits** follow [Conventional Commits](https://www.conventionalcommits.org/):
  `feat(popup): …`, `fix(engine): …`, `docs: …`.
- **Design.** Use the tokens in `src/ui/tokens.css` and the shared components in
  `src/ui/components`. Do not use raw colour values in components. Check both light and dark themes.
- **Performance.** The popup must open instantly. Keep heavy dependencies out of
  `entrypoints/popup`, and keep work off the request path where the browser can do it natively.
- **Privacy.** No telemetry, remote configuration or third-party requests at runtime.
- **Tests.** Add unit tests for compiler and engine logic, and an end-to-end test for user-visible
  behaviour.
- **Language.** Code, comments and documentation are written in English.
- **Interface text** goes into the `messages.json` of every folder in `public/_locales`, never straight
  into components: `t('key')`, or `tp('key', n)` for counts, with the plural forms each language uses
  (`npm test` names what is missing). If you do not speak a language, translate as well as you can and say
  so in the pull request. Check that the text fits wherever the English one does, German and French above all. For a link or `<code>` inside a sentence, use
  `<Message key="…" slots={{ … }} />` rather than HTML in the message. Do not end a key that is not a plural
  form in `_one`, `_few`, `_many` or `_other`.
- **Translations.** The languages other than English and Ukrainian have not been reviewed by native
  speakers, so corrections are very welcome, even of a single word. Edit
  `public/_locales/<language>/messages.json`: change only the `message` texts, keep `{name}` slots as they
  are, and run `npm test`. `npm run i18n:sheets -- <language>` writes every text beside its English into a
  CSV file for a spreadsheet, with our questions about doubtful ones first
  (`scripts/translation-questions.json`); a reviewer can fill in the last two columns and attach the file to an
  issue. A new language needs its folder there and an entry in `LOCALES` and
  `LOCALE_NAMES` (`src/i18n/index.ts`). The texts of the store pages are in `store/listing.<language>.md`;
  [`store/README.md`](store/README.md#changing-the-texts) says how to change them.

## License

By contributing, you agree that your contributions are licensed under the
[GPL-3.0-or-later](LICENSE).
