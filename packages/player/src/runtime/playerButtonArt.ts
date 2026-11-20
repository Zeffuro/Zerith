import type { PlayerButtonArtRole, PlayerConfig } from '@zeffuro/zerith-core';

import back from '../assets/button-art/arrow-left.svg?no-inline';
import menu from '../assets/button-art/bars.svg?no-inline';
import settings from '../assets/button-art/gear.svg?no-inline';
import { element } from './playerShellDom';

const defaults: Record<PlayerButtonArtRole, string> = { back, menu, settings };

export function addPlayerButtonArt(
    control: HTMLButtonElement, role: PlayerButtonArtRole, buttonArt: PlayerConfig['buttonArt'], baseUrl: string,
): HTMLElement {
    const art = element('span', 'zerith-button-art');
    art.setAttribute('aria-hidden', 'true');
    art.style.setProperty('--zerith-button-art', `url(${JSON.stringify(defaults[role])})`);
    const path = buttonArt?.[role];
    if (path) {
        const image = element('img');
        image.alt = '';
        image.draggable = false;
        image.addEventListener('load', () => { art.dataset.loaded = 'true'; }, { once: true });
        image.addEventListener('error', () => { image.remove(); }, { once: true });
        image.src = new URL(path, baseUrl).href;
        art.append(image);
    }
    control.prepend(art);
    return art;
}
