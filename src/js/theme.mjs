// Light or dark: follows the device until the toggle is used, then remembers the choice.
const device = window.matchMedia('(prefers-color-scheme: dark)');
const listeners = new Set();
let choice = null;
try {
  choice = localStorage.getItem('theme');
} catch {
  // Without storage the device setting is followed.
}

export const isDark = () => (choice ? choice === 'dark' : device.matches);
/** Calls back after the colors have changed, so canvases can redraw. */
export const onThemeChange = (callback) => listeners.add(callback);

function apply() {
  document.documentElement.dataset.theme = isDark() ? 'dark' : 'light';
  for (const callback of listeners) callback();
}

export function setTheme(theme) {
  choice = theme;
  try {
    localStorage.setItem('theme', theme);
  } catch {
    // The choice then lasts until the page closes.
  }
  apply();
}

device.addEventListener('change', apply);
apply();
