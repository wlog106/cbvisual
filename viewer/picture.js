// A picture of what is on the map now, for a document or a message: twice as sharp as the screen, and with a line below
// that says what it shows.
import { $, h } from './dom.js';
import { fileOf } from './graph.js';
import { clip, setFont } from './labels.js';
import { titleOf } from './symbols.js';

const SHARP = 2; // pixels of the picture for each on the screen, at least
const FOOT = 40; // height of the line below

/** Draw the view, without what the panel covers, and the line below it. */
export function pictureOf(app) {
  const { view } = app;
  const { canvas, g, dpr, cam } = view;
  const scale = Math.max(SHARP, dpr);
  const width = Math.round(cam.w - app.covered);
  const out = h('canvas', { width: width * scale, height: (Math.round(cam.h) + FOOT * rowsOf(width)) * scale });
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
  const rows = rowsOf(width);
  g.globalAlpha = 1;
  g.fillStyle = theme.ground[0];
  g.fillRect(0, top, width, FOOT * rows);
  g.fillStyle = theme.mute;
  g.fillRect(0, top, width, 0.5);
  g.textBaseline = 'middle';
  g.textAlign = 'left';
  const y = top + FOOT / 2;
  // Side by side, or what the colours mean below.
  const left = rows > 1 ? 14 : width * 0.3;
  const right = writeKey(app, g, left, width - 14, y + (rows - 1) * FOOT);
  writeName(app, g, 14, rows > 1 ? width - 14 : right, y);
}
const rowsOf = (width) => (width < 760 ? 2 : 1);

/** From right to left: first what the colours mean, then the arrows if there is room. Returns where it begins. */
function writeKey(app, g, left, end, y) {
  const { theme } = app.view;
  let right = end;
  const itemsOf = (id) => ($(id).hidden ? [] : [...$(id).querySelectorAll('li')].reverse());
  const write = (li) => {
    const mark = li.querySelector('i');
    const isArrow = Boolean(li.closest('#meaning'));
    const size = isArrow ? 26 : 11;
    const from = right - g.measureText(li.textContent).width - size - 6;
    if (from < left) return false;
    g.fillStyle = theme.ink;
    g.fillText(li.textContent, from + size + 6, y);
    if (isArrow) drawArrow(g, from, y, size, mark);
    else {
      g.fillStyle = mark.style.background.includes('gradient') ? app.view.hatch() : mark.style.background;
      g.fillRect(from, y - size / 2, size, size);
    }
    right = from - 16;
    return true;
  };
  setFont(g, 500, 13);
  itemsOf('legend').every(write);
  if (!$('legend').hidden) {
    const title = clip(g, $('legend-title').textContent, right - left);
    g.fillStyle = theme.mute;
    right -= g.measureText(title).width;
    g.fillText(title, right, y);
    right -= 16;
  }
  itemsOf('meaning').every(write);
  return right;
}
function writeName(app, g, left, right, y) {
  const { theme } = app.view;
  const { commit, name } = app.graph.model;
  const place = app.pair ? null : app.view.selected || app.place;
  const nameOf = (n) => (n.path ?? fileOf(n).path) + (n.type === 'sym' ? `: ${titleOf(n)}` : '');
  const about = app.pair
    ? [app.pair.from, app.pair.to].map((n) => (n === app.root ? name : nameOf(n))).join(' → ')
    : place && place !== app.root && nameOf(place);
  setFont(g, 700, 15);
  g.fillStyle = theme.ink;
  const title = clip(g, name, right - left);
  g.fillText(title, left, y);
  const after = left + g.measureText(title).width + 10;
  setFont(g, 500, 13);
  g.fillStyle = theme.mute;
  // The commit goes before the path does.
  const all = [about, commit].filter(Boolean);
  while (all.length > 1 && g.measureText(all.join(' · ')).width > right - after) all.pop();
  g.fillText(clip(g, all.join(' · '), right - after), after, y);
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
