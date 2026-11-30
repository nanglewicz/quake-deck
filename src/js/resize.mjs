// A drag bar that sets how the height is shared between the map and the panel below it.
const MIN_PANEL = 310; // px, enough for the panel controls and zoom buttons
const MIN_MAP = 100; // px
const STEP = 24; // px per arrow key press
const KEY = 'depthHeight';

export function createResizer({ handle, panel, above, column }) {
  /** Sets the panel height, kept as a share of the column so it follows the window size. */
  function setHeight(px) {
    const total = column.clientHeight;
    const most = panel.offsetHeight + above.offsetHeight - MIN_MAP;
    const height = Math.max(MIN_PANEL, Math.min(px, most));
    const share = (100 * height) / total;
    panel.style.flexBasis = `${share}%`;
    handle.setAttribute('aria-valuenow', String(Math.round(share)));
  }

  function save() {
    try {
      localStorage.setItem(KEY, panel.style.flexBasis);
    } catch {
      // The size is then only kept until the app closes.
    }
  }

  function reset() {
    panel.style.flexBasis = '';
    handle.removeAttribute('aria-valuenow');
    save();
  }

  let drag = null;
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    drag = { y: event.clientY, height: panel.offsetHeight };
    try {
      handle.setPointerCapture(event.pointerId);
    } catch {
      // Dragging still works while the pointer stays over the bar.
    }
    handle.classList.add('dragging');
  });
  handle.addEventListener('pointermove', (event) => {
    if (drag) setHeight(drag.height + drag.y - event.clientY);
  });
  const release = () => {
    if (!drag) return;
    drag = null;
    handle.classList.remove('dragging');
    save();
  };
  handle.addEventListener('pointerup', release);
  handle.addEventListener('pointercancel', release);
  handle.addEventListener('dblclick', reset);
  handle.addEventListener('keydown', (event) => {
    const change = { ArrowUp: STEP, ArrowDown: -STEP }[event.key];
    if (change) {
      setHeight(panel.offsetHeight + change);
      save();
    } else if (event.key === 'Home') reset();
    else return;
    event.preventDefault();
  });

  try {
    const saved = localStorage.getItem(KEY);
    if (/^\d+(\.\d+)?%$/.test(saved ?? '')) panel.style.flexBasis = saved;
  } catch {
    // Start at the default size.
  }
}
