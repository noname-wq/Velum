/**
 * Site tweaks: plain-language switches for popular sites and for common
 * annoyances. Shared by the list compiler (which compiles `filters` into
 * `public/tweaks.json`), the background and the UI.
 *
 * A tweak works in one of three ways:
 * - `filters`: filters in uBlock Origin syntax (element hiding, procedural
 *   hiding, scriptlets; no network filters), compiled at build time with the
 *   parser of the user's filters and applied like a source of “My filters”;
 * - `list`: switches a filter list of the catalogue on or off;
 * - `script`: a content script bundled with Velum (`entrypoints/<script>.ts`).
 *
 * Every tweak is off by default except list tweaks, which follow their list.
 */

export interface TweakGroup {
  id: string;
  name: string;
  /** Sites the group's tweaks apply to (subdomains included); empty for tweaks that apply everywhere. */
  hosts: string[];
}

export type TweakScript = 'autoplay';

export interface Tweak {
  id: string;
  group: string;
  title: string;
  description: string;
  filters?: string;
  list?: string;
  script?: TweakScript;
  /** Extra words the command palette finds the tweak by. */
  keywords?: string[];
}

export const TWEAK_GROUPS: TweakGroup[] = [
  { id: 'annoyances', name: 'Annoyances on every site', hosts: [] },
  { id: 'youtube', name: 'YouTube', hosts: ['youtube.com'] },
  { id: 'x', name: 'X (Twitter)', hosts: ['x.com', 'twitter.com'] },
];

const lines = (...l: string[]) => l.join('\n');

export const TWEAKS: Tweak[] = [
  // ── Annoyances ────────────────────────────────────────────────────────────
  {
    id: 'newsletters',
    group: 'annoyances',
    title: 'Hide pop-ups and newsletter prompts',
    description: 'Subscription prompts, “before you go” overlays and push-notification nags drawn by the page.',
    list: 'adguard-popups',
    keywords: ['overlays', 'subscribe', 'modal'],
  },
  {
    id: 'chat-widgets',
    group: 'annoyances',
    title: 'Hide chat and social widgets',
    description: 'Support chat bubbles, share bars and other floating widgets.',
    list: 'adguard-widgets',
    keywords: ['live chat', 'share buttons', 'intercom'],
  },
  {
    id: 'app-banners',
    group: 'annoyances',
    title: 'Hide “open in app” banners',
    description: 'Banners and sheets that push you to install a site’s mobile app.',
    list: 'adguard-mobile-app',
    keywords: ['mobile app', 'smart banner', 'install app'],
  },
  {
    id: 'push-prompts',
    group: 'annoyances',
    title: 'Stop notification requests',
    description:
      'Sites can no longer ask to show notifications, so the browser never prompts you. Sites you already allowed keep sending them.',
    filters: lines(
      '##+js(set-constant, Notification.requestPermission, noopPromiseResolve)',
      '##+js(set-constant, PushManager.prototype.subscribe, noopPromiseReject)',
    ),
    keywords: ['push notifications', 'permission prompt', 'onesignal'],
  },
  {
    id: 'autoplay',
    group: 'annoyances',
    title: 'Stop autoplaying video',
    description:
      'Video and audio start only when you press play. Pauses media that a page starts on its own, muted or not.',
    script: 'autoplay',
    keywords: ['autoplay', 'video ads', 'sound', 'media'],
  },

  // ── YouTube ───────────────────────────────────────────────────────────────
  {
    id: 'youtube-shorts',
    group: 'youtube',
    title: 'Hide Shorts',
    description: 'Shorts shelves on the home page, in subscriptions and search results, and the Shorts tab.',
    filters: lines(
      'youtube.com##ytd-reel-shelf-renderer',
      'youtube.com##ytd-rich-shelf-renderer[is-shorts]',
      'youtube.com##ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])',
      'youtube.com##grid-shelf-view-model:has(ytm-shorts-lockup-view-model)',
      'youtube.com##ytd-rich-item-renderer:has(a[href^="/shorts/"])',
      'youtube.com##ytd-video-renderer:has(a[href^="/shorts/"])',
      'youtube.com##ytd-grid-video-renderer:has(a[href^="/shorts/"])',
      'youtube.com##ytd-guide-entry-renderer:has(a[title="Shorts"])',
      'youtube.com##ytd-mini-guide-entry-renderer[aria-label="Shorts"]',
      'youtube.com##yt-tab-shape[tab-title="Shorts"]',
      'youtube.com##ytm-reel-shelf-renderer',
      'youtube.com##ytm-pivot-bar-item-renderer:has(.pivot-shorts)',
    ),
    keywords: ['short videos', 'reels'],
  },
  {
    id: 'youtube-related',
    group: 'youtube',
    title: 'Hide recommendations beside videos',
    description: 'The “Up next” column on watch pages, so a video is all there is.',
    filters: lines(
      'youtube.com##ytd-watch-next-secondary-results-renderer',
      'youtube.com##ytm-item-section-renderer[section-identifier="related-items"]',
    ),
    keywords: ['up next', 'suggested videos', 'focus'],
  },
  {
    id: 'youtube-endscreen',
    group: 'youtube',
    title: 'Hide end-of-video suggestions',
    description: 'Cards that cover the last seconds of a video, and the wall of suggestions when it ends.',
    filters: lines('youtube.com##.ytp-ce-element', 'youtube.com##.html5-endscreen'),
    keywords: ['end screen', 'end cards'],
  },
  {
    id: 'youtube-comments',
    group: 'youtube',
    title: 'Hide comments',
    description: 'The comment section under videos.',
    filters: lines('youtube.com##ytd-comments#comments', 'youtube.com##ytm-comment-section-renderer'),
  },

  // ── X ─────────────────────────────────────────────────────────────────────
  {
    id: 'x-sidebar',
    group: 'x',
    title: 'Hide trends and “Who to follow”',
    description: 'The trending topics and account suggestions in the sidebar.',
    filters: lines(
      'x.com,twitter.com##[data-testid="sidebarColumn"] section:has([data-testid="trend"])',
      'x.com,twitter.com##[data-testid="sidebarColumn"] aside:has([data-testid="UserCell"])',
    ),
    keywords: ['twitter', "what's happening", 'suggestions'],
  },
  {
    id: 'x-grok',
    group: 'x',
    title: 'Hide Grok',
    description: 'The Grok entry in the menu and the Grok buttons on posts.',
    filters: lines(
      'x.com,twitter.com##a[href="/i/grok"]',
      'x.com,twitter.com##[data-testid="GrokDrawer"]',
      'x.com,twitter.com##button[aria-label="Grok actions"]',
    ),
    keywords: ['twitter', 'ai assistant'],
  },
];

/** Ruleset-like id a filter tweak is known by in the request log, page activity and “Fix this site”. */
export const tweakRulesetId = (id: string) => `tweak-${id}`;
export const isTweakRuleset = (rulesetId: string) => rulesetId.startsWith('tweak-');
export const tweakOf = (rulesetId: string) => TWEAKS.find((t) => tweakRulesetId(t.id) === rulesetId);

export const isTweakId = (id: string) => TWEAKS.some((t) => t.id === id);

/**
 * Whether a tweak is on. List tweaks follow their list (`listEnabled`); the
 * others are on when listed in `settings.tweaks`.
 */
export function tweakOn(tweak: Tweak, enabledTweaks: readonly string[], listEnabled: (id: string) => boolean): boolean {
  return tweak.list ? listEnabled(tweak.list) : enabledTweaks.includes(tweak.id);
}

/** Filter or script tweaks that are on, in catalogue order (list tweaks are lists, not tweaks, to the engine). */
export function activeTweaks(enabledTweaks: readonly string[]): Tweak[] {
  return TWEAKS.filter((t) => !t.list && enabledTweaks.includes(t.id));
}

/** `settings.tweaks` with one tweak switched; known ids only, in catalogue order. */
export function withTweak(enabledTweaks: readonly string[], id: string, on: boolean): string[] {
  const set = new Set(enabledTweaks);
  if (on) set.add(id);
  else set.delete(id);
  return TWEAKS.filter((t) => !t.list && set.has(t.id)).map((t) => t.id);
}

const coversHost = (hostname: string, host: string) => hostname === host || hostname.endsWith(`.${host}`);

/** Site groups (not the every-site annoyances) that cover `hostname`. */
export function tweakGroupsFor(hostname: string): TweakGroup[] {
  return TWEAK_GROUPS.filter((g) => g.hosts.some((h) => coversHost(hostname, h)));
}
