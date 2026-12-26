/**
 * Build id of the bundled lists (`CompiledIndex.buildId`), set at build time in
 * `wxt.config.ts`. Kept apart from `compiled.ts` so the popup can tell which
 * filter update is its own without bundling the whole list index.
 */
declare const __VELUM_BUILD_ID__: string;

/** Hash of the generated files bundled with this build; empty before lists are compiled. */
export const BUILD_ID: string = typeof __VELUM_BUILD_ID__ === 'string' ? __VELUM_BUILD_ID__ : '';
