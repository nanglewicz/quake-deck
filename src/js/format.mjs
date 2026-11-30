const dateTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const full = new Intl.DateTimeFormat(undefined, {
  year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
});

export const shortTime = (ms) => dateTime.format(ms);
export const fullTime = (ms) => full.format(ms);
export const magText = (mag) => (mag === null ? '–' : mag.toFixed(1));
export const depthText = (depth) => (depth === null ? 'unknown depth' : `${depth.toFixed(1)} km deep`);
export const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Element builder. Text always goes through textContent, since place names come from the network. */
export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Where the fault and plate files are, which differs between the desktop app and the website. */
export const dataUrl = (name) =>
  new URL(name, new URL(document.querySelector('meta[name="data-root"]').content, document.baseURI)).href;

/** A signal that aborts with the given one or after a time limit. Works on older phones too. */
export function anySignal(signal, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms);
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    controller.abort(signal.reason);
  });
  return controller.signal;
}

export const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const depthColors = () => [cssVar('--depth-0'), cssVar('--depth-1'), cssVar('--depth-2')];
