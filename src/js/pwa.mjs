// Lets the website be installed like an app, and keeps it working without a connection.
const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
// iPhones and iPads have no install prompt: the person has to use the Share menu.
const apple = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** buttons: the "Install app" buttons, hidden until installing is possible. say(text) shows a message. */
export function setupInstall({ buttons, say }) {
  if (!/^https?:$/.test(location.protocol)) return;
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => {
      // Without it the site still works online; it just cannot be installed or used offline.
    });
  }
  let prompt = null;
  const show = (visible) => { for (const b of buttons) b.hidden = !visible; };
  if (standalone()) return;

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    prompt = event;
    show(true);
  });
  window.addEventListener('appinstalled', () => {
    prompt = null;
    show(false);
    say('Quake Deck is installed. Open it from your home screen or app list.');
  });
  if (apple) show(true);

  for (const b of buttons) {
    b.addEventListener('click', async () => {
      if (!prompt) return say('To install: tap the Share button, then Add to Home Screen.');
      prompt.prompt();
      await prompt.userChoice;
      prompt = null;
      show(false);
    });
  }
}
