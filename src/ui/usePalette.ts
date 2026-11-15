import { useCallback, useState } from 'react';

/** "color" is the default warm palette; "mono" uses only black, white and grays. */
export type Palette = 'color' | 'mono';

const STORAGE_KEY = 'dsh-flowchart.palette';

/**
 * The colour palette setting. Sets `data-palette` on <html>, which switches
 * the colour tokens in styles.css, and remembers the choice in this browser.
 */
export function usePalette() {
  const [palette, setPaletteState] = useState<Palette>(() => {
    const initial = loadPalette();
    applyPalette(initial);
    return initial;
  });

  const setPalette = useCallback((next: Palette) => {
    setPaletteState(next);
    applyPalette(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage blocked: the choice just won't be remembered.
    }
  }, []);

  return { palette, setPalette };
}

function loadPalette(): Palette {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'mono' ? 'mono' : 'color';
  } catch {
    return 'color';
  }
}

function applyPalette(palette: Palette) {
  if (palette === 'mono') document.documentElement.dataset.palette = 'mono';
  else delete document.documentElement.dataset.palette;
}
