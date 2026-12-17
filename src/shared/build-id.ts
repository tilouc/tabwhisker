declare const __TABWHISKER_BUILD_ID__: string | undefined;

/**
 * Shared build stamp injected by Vite into both panel.js and background.js in
 * the same build pass. Used to detect when Chrome is still running an older
 * in-memory MV3 service worker while a newly opened panel loaded fresher files
 * from an unpacked dist/ directory.
 */
export const BUILD_ID: string =
  typeof __TABWHISKER_BUILD_ID__ === 'string' && __TABWHISKER_BUILD_ID__.length > 0
    ? __TABWHISKER_BUILD_ID__
    : 'dev';

export function isStaleWorkerBuild(
  panelBuildId: string,
  workerBuildId: string | undefined,
): boolean {
  if (!panelBuildId || panelBuildId === 'dev') return false;
  return workerBuildId !== panelBuildId;
}
