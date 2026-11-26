/** Installing the game as an app. */

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
}

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const changed = (): void => listeners.forEach((fn) => fn());

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); // offered from the menu instead of a browser banner
  deferred = e as InstallPromptEvent;
  changed();
});
window.addEventListener('appinstalled', () => {
  deferred = null;
  changed();
});

export const canInstall = (): boolean => !!deferred;

export async function installApp(): Promise<void> {
  const prompt = deferred;
  if (!prompt) return;
  deferred = null; // a prompt can only be shown once
  await prompt.prompt();
  changed();
}

export function onInstallChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** iPhones and iPads have no install prompt: people add the game from the Share menu. */
export function needsIosInstallHint(): boolean {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const installed = window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;
  return ios && !installed;
}
