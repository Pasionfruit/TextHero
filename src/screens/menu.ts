import type { AppCtx, Screen } from '../app';
import { HOVER_SFX, PLAY_SFX } from '../audio/uiSounds';
import { canInstall, installApp, needsIosInstallHint, onInstallChange } from '../pwa';
import { el, isMobile } from '../util';

export function menuScreen(root: HTMLElement, ctx: AppCtx, _params: any): Screen {
  root.innerHTML = '';
  const phone = isMobile();
  const s = ctx.settings;
  const item = (label: string, go: () => void, clickSfx?: string) =>
    el('button', {
      class: 'menu-item',
      onmouseenter: () => {
        if (s.uiSounds) void ctx.audio.playUiSound(HOVER_SFX, 0.5);
      },
      onclick: () => {
        if (clickSfx && s.uiSounds) void ctx.audio.playUiSound(clickSfx);
        go();
      },
    }, label);

  // shown only when the browser offers installing (Android and desktop Chrome/Edge)
  const installBtn = item('Install App', () => void installApp());
  const syncInstall = (): void => {
    installBtn.hidden = !canInstall();
  };
  const offInstall = onInstallChange(syncInstall);
  syncInstall();

  const page = el('div', { class: 'menu-page' },
    el('div', { class: 'logo' }, el('span', { class: 'logo-text' }, 'Type-to-'), el('span', { class: 'logo-hero' }, 'Beat')),
    el('div', { class: 'muted tagline' }, phone ? 'A rhythm game' : 'A keyboard rhythm game'),
    el('div', { class: 'menu-list' },
      item('Play', () => ctx.nav('playmode'), PLAY_SFX),
      !phone && item('Chart Editor', () => ctx.nav('editor')),
      item('Settings', () => ctx.nav('settings')),
      installBtn,
    ),
    needsIosInstallHint() && el('div', { class: 'muted sm menu-foot' }, 'To install: tap Share, then “Add to Home Screen”.'),
    el('div', { class: 'muted sm menu-foot' },
      ...(phone
        ? ['Tap the four lanes as the gems reach the line. The gear button pauses.']
        : ['Five-Key: hit D · F · SPACE · J · K as the gems reach the line.  ',
          'Letters: any letter can fall — press that letter on the beat.  Esc pauses.'])),
  );
  root.append(page);
  return { destroy: offInstall };
}
