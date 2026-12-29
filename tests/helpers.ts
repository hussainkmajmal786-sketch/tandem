import type { Screen, ScreenElement } from '../src/core/types';
export const el = (p: Partial<ScreenElement> = {}): ScreenElement => ({ id: 'e1', role: 'button', name: 'OK', enabled: true, rect: { x: 0, y: 0, w: 10, h: 10 }, ...p });
export const scr = (elements: ScreenElement[] = [], app = 'chrome', title = 'Page'): Screen => {
  const w = { id: 'w1', title, app };
  return { window: w, windows: [w], elements };
};
