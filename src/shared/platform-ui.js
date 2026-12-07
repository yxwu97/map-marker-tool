export function normalizePlatform(value) {
  return ['darwin', 'win32', 'linux'].includes(value) ? value : 'darwin';
}

export function isWindowsLikePlatform(platform) {
  return platform === 'win32' || platform === 'linux';
}

export function formatShortcutForPlatform(shortcut, platform) {
  if (typeof shortcut !== 'string' || !isWindowsLikePlatform(platform)) return shortcut;
  return shortcut.split(' / ')[1] ?? shortcut;
}

export function paletteTriggerShortcutLabel(platform) {
  return isWindowsLikePlatform(platform) ? 'Ctrl+K' : '⌘ K';
}
