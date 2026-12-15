// The head every page of the installed app needs: one fragment for the main shell and the login page, so they cannot drift.
import { html, type Raw } from '../lib/html.ts';

/** iPhone screens in points and their scale (portrait). The images are made by `scripts/splash.ts`: run it after a change here.
 *  A screen that is not listed opens on the plain background. */
export const SPLASH: readonly (readonly [width: number, height: number, scale: number])[] = [
  [440, 956, 3], // 18/17/16 Pro Max
  [402, 874, 3], // 18/17/16 Pro, 17
  [420, 912, 3], // Air
  [466, 678, 3], // Duo, outer display (scale assumed: Apple lists only pixels)
  [669, 951, 3], // Duo, inner display
  [430, 932, 3], // 16/15 Plus, 15/14 Pro Max
  [393, 852, 3], // 16, 15, 15/14 Pro
  [390, 844, 3], // 17e, 16e, 14, 13, 12 and their Pro
  [428, 926, 3], // 14 Plus, 13/12 Pro Max
  [375, 812, 3], // 13/12 mini, 11 Pro, XS, X
  [414, 896, 3], // 11 Pro Max, XS Max
  [414, 896, 2], // 11, XR
  [414, 736, 3], // 8 Plus
  [375, 667, 2], // SE 2 and 3, 8
];
export const splashFile = (w: number, h: number, scale: number): string => `splash/${w * scale}x${h * scale}.png`;

export function pwaHead(): Raw {
  return html`<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#FBF6EC"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Abelinha">
<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/static/icons/icon-180.png"><link rel="icon" href="/static/icons/icon-192.png">
${SPLASH.map(([w, h, s]) => html`<link rel="apple-touch-startup-image" media="screen and (device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${s}) and (orientation: portrait)" href="/static/${splashFile(w, h, s)}">
`)}`;
}
