/** Whether a matched rule stopped or replaced the request (exceptions and header rules match too). */
export const isBlockingAction = (action: string) => action === 'block' || action === 'redirect' || action === 'upgradeScheme';
