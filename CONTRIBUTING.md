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
```

All three must pass. The managed-configuration tests (Chromium and `npm run test:e2e:firefox`) give
the browser a real policy file by running it in a user and mount namespace (`unshare`); where
unprivileged user namespaces are disabled they are skipped.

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
- **Interface text** goes into `public/_locales/en/messages.json` and `uk/messages.json`, never straight
  into components: `t('key')`, or `tp('key', n)` for counts (Ukrainian has four plural forms). Check that
  the Ukrainian text fits wherever the English one does. For a link or `<code>` inside a sentence, use
  `<Message key="…" slots={{ … }} />` rather than HTML in the message. Do not end a key that is not a plural
  form in `_one`, `_few`, `_many` or `_other`.

## License

By contributing, you agree that your contributions are licensed under the
[GPL-3.0-or-later](LICENSE).
