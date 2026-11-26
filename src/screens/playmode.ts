import type { AppCtx, Screen } from '../app';
import { HOVER_SFX, PLAY_SFX } from '../audio/uiSounds';
import { icon } from '../ui/icons';
import { el, toast } from '../util';

export type PlayMode = 'keys' | 'sing';

/** Play → pick a game mode (Keys / Sing / Party) → Solo or Multiplayer.
 *  params.mode set = show the second step (used by "back" from later screens). */
export function playModeScreen(root: HTMLElement, ctx: AppCtx, params: { mode?: PlayMode }): Screen {
  root.innerHTML = '';
  const page = el('div', { class: 'page' });
  root.append(page);
  let mode: PlayMode | null = params.mode ?? null;

  const sfx = (url: string, volume?: number): void => {
    if (ctx.settings.uiSounds) void ctx.audio.playUiSound(url, volume);
  };

  const card = (title: string, text: string, go: () => void, soon = false): HTMLElement =>
    el('button', {
      class: 'mode-card' + (soon ? ' soon' : ''),
      onmouseenter: () => sfx(HOVER_SFX, 0.5),
      onclick: go,
    },
      el('span', { class: 'mode-name' }, title),
      el('span', { class: 'muted' }, text),
      soon && el('span', { class: 'mode-tag' }, 'Coming soon'),
    );

  const back = (): void => {
    if (!mode) return ctx.nav('menu');
    mode = null;
    render();
  };

  function pickSolo(): void {
    sfx(PLAY_SFX);
    ctx.nav('songselect', { mode: mode! });
  }

  function pickMultiplayer(): void {
    if (mode === 'keys') ctx.nav('lobby');
    else toast('Sing multiplayer is coming soon');
  }

  function render(): void {
    page.replaceChildren(
      el('div', { class: 'page-head' },
        el('button', { class: 'btn back-btn', title: 'Back (Esc)', onclick: back }, icon('chevronleft', 18)),
        el('h1', { class: 'page-title centered' }, mode === null ? 'Game Mode' : mode === 'keys' ? 'Keys' : 'Sing'),
        el('div'),
      ),
      mode === null
        ? el('div', { class: 'mode-grid' },
            card('Keys', 'Hit the notes in time with the music', () => {
              mode = 'keys';
              render();
            }),
            card('Sing', 'Fill in the missing lyrics', () => {
              mode = 'sing';
              render();
            }),
            card('Party', 'Games to play together', () => toast('Party mode is coming soon'), true),
          )
        : el('div', { class: 'mode-grid' },
            card('Solo', 'Play on your own', pickSolo),
            card('Multiplayer', 'Play with others', pickMultiplayer, mode === 'sing'),
          ),
    );
  }

  const onKey = (e: KeyboardEvent): void => {
    if (e.code === 'Escape') back();
  };
  window.addEventListener('keydown', onKey);
  render();

  return {
    destroy() {
      window.removeEventListener('keydown', onKey);
    },
  };
}
