/**
 * “Stop autoplaying video” (a site tweak), pure side: when media may play.
 * The content script (`entrypoints/autoplay.ts`) pauses every audio or video
 * element that starts without the user having just interacted with the frame.
 */

/**
 * How long after a click, tap or key press a start still counts as the
 * user's: browsers keep transient user activation for about as long.
 */
export const GESTURE_WINDOW_MS = 5000;

export interface PlayContext {
  /** The browser's own transient user activation (`navigator.userActivation.isActive`), when it has the API. */
  activation: boolean | undefined;
  /** Time of the last trusted pointer or key event in the frame (`performance.now()` clock). */
  lastGesture: number;
  now: number;
  /** The user already started this element once (so its later starts are theirs too). */
  startedByUser: boolean;
}

/** Whether a media element that just started may keep playing. */
export function mayPlay(ctx: PlayContext): boolean {
  if (ctx.startedByUser || ctx.activation === true) return true;
  return ctx.now - ctx.lastGesture <= GESTURE_WINDOW_MS;
}
