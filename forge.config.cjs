const { resolve } = require('node:path');

const runtimeArchives = process.env.MAP_MARKER_ELECTRON_ZIP_DIR;
const appIcon = resolve(__dirname, 'src/assets/app-icon');

module.exports = {
  ...(process.env.MAP_MARKER_BUILD_OUT_DIR ? { outDir: resolve(process.env.MAP_MARKER_BUILD_OUT_DIR) } : {}),
  packagerConfig: {
    asar: true,
    icon: appIcon,
    appBundleId: 'com.mapmarkertool.desktop',
    executableName: 'MapMarkerTool',
    ...(runtimeArchives ? { electronZipDir: resolve(runtimeArchives) } : {}),
    ...(process.platform === 'darwin' ? {
      osxSign: {
        identity: '-',
        identityValidation: false,
        optionsForFile: () => ({ hardenedRuntime: false }),
        preAutoEntitlements: false,
        preEmbedProvisioningProfile: false,
        continueOnError: false,
      },
    } : {}),
    ignore: [
      /^\/(\.stackpilot|data|design|out|plan|prompt|scripts|tests)(\/|$)/,
      /^\/(AGENTS|CLAUDE|code_rule)\.md$/,
      /\.(mapproject(?:-[^/]+)?|stcmx?)$/i,
    ],
  },
  makers: [
    {
      name: '@electron-forge/maker-dmg',
      platforms: ['darwin'],
      config: { format: 'UDZO' },
    },
    {
      name: '@electron-forge/maker-squirrel',
      platforms: ['win32'],
      config: {
        name: 'MapMarkerTool',
        authors: 'Map Marker Tool',
        exe: 'MapMarkerTool.exe',
        setupExe: 'Setup.exe',
        setupIcon: `${appIcon}.ico`,
      },
    },
  ],
};
