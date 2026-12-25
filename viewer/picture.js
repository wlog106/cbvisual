// A picture of what is on the map now, for a document or a message: twice as sharp as the screen, and with a line below
// that says what it shows.
import { $, h } from './dom.js';
import { fileOf } from './graph.js';
import { setFont } from './labels.js';
import { titleOf } from './symbols.js';

const SHARP = 2; // pixels of the picture for each on the screen, at least
const FOOT = 40; // height of the line below

/** Draw the view, without what the panel covers, and the line below it. */
export function pictureOf(app) {
  const { view } = app;
  const { canvas, g, dpr, cam } = view;
  const scale = Math.max(SHARP, dpr);
  const width = Math.round(cam.w - app.covered);
  const out = h('canvas', { width: width * scale, height: (Math.round(cam.h) + FOOT) * scale });
  Object.assign(view, { canvas: out, g: out.getContext('2d'), dpr: scale });
  try {
    view.draw();
    writeLine(app, view.g, width, Math.round(cam.h));
  } finally {
    Object.assign(view, { canvas, g, dpr });
    view.redraw();
  }
  return out;
}

/** What it is, of which commit, and what colours and arrows stand for: the same as on the page. */
function writeLine(app, g, width, top) {
  const { theme } = app.view;
  g.globalAlpha = 1;
  g.fillStyle = theme.ground[0];
  g.fillRect(0, top, width, FOOT);
  g.fillStyle = theme.mute;
  g.fillRect(0, top, width, 0.5);
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  const y = top + FOOT / 2;
  let right = width - 14;
  const items = ['meaning', 'legend'].flatMap((id) => ($(id).hidden ? [] : [...$(id).querySelectorAll('li')])).reverse();
  setFont(g, 500, 13);
  for (const li of items) {
    const mark = li.querySelector('i');
    const isArrow = Boolean(li.closest('#meaning'));
    const text = li.textContent;
    const size = isArrow ? 26 : 11;
    const from = right - g.measureText(text).width - size - 6;
    if (from < width * 0.3) break;
    g.fillStyle = theme.ink;
    g.fillText(text, from + size + 6, y);
    if (isArrow) drawArrow(g, from, y, size, mark);
    else {
      g.fillStyle = mark.style.background.includes('gradient') ? app.view.hatch() : mark.style.background;
      g.fillRect(from, y - size / 2, size, size);
    }
    right = from - 16;
  }
  if (!$('legend').hidden) {
    const title = $('legend-title').textContent;
    const from = right - g.measureText(title).width;
    if (from > width * 0.3) {
      g.fillStyle = theme.mute;
      g.fillText(title, from, y);
      right = from - 16;
    }
  }
  const { commit } = app.graph.model;
  const place = app.pair ? null : app.view.selected || app.place;
  const nameOf = (n) => (n.path ?? fileOf(n).path) + (n.type === 'sym' ? `: ${titleOf(n)}` : '');
  const about = app.pair
    ? [app.pair.from, app.pair.to].map((n) => (n === app.root ? app.graph.model.name : nameOf(n))).join(' → ')
    : place && place !== app.root && nameOf(place);
  const parts = [about, commit].filter(Boolean).join(' · ');
  g.save();
  g.beginPath();
  g.rect(0, top, right, FOOT);
  g.clip();
  setFont(g, 700, 15);
  g.fillStyle = theme.ink;
  g.fillText(app.graph.model.name, 14, y);
  const after = 14 + g.measureText(app.graph.model.name).width + 10;
  setFont(g, 500, 13);
  g.fillStyle = theme.mute;
  g.fillText(parts, after, y);
  g.restore();
}
function drawArrow(g, x, y, size, mark) {
  g.strokeStyle = g.fillStyle = mark.style.color;
  g.lineWidth = 2;
  g.setLineDash(mark.className === 'dashed' ? [4, 3] : []);
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(x + size - 6, y);
  g.stroke();
  g.setLineDash([]);
  g.beginPath();
  g.moveTo(x + size, y);
  g.lineTo(x + size - 8, y - 4);
  g.lineTo(x + size - 8, y + 4);
  g.fill();
}

/** Offer the picture as a file. */
export function savePicture(app) {
  const canvas = pictureOf(app);
  // Not toBlob: that waits for an idle moment, which may never come.
  const bytes = Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1]), (c) => c.charCodeAt(0));
  const blob = new Blob([bytes], { type: 'image/png' });
  const href = URL.createObjectURL(blob);
  const name = `${app.graph.model.name} ${app.place === app.root ? '' : app.place.name}`.trim();
  h('a', { href, download: `${name.replace(/[^\p{L}\p{N}._ -]+/gu, '-')}.png` }).click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
}
