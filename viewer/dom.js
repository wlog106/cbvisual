// The little DOM help the interface needs. Text always goes in as text, never as markup.
export const $ = (id) => document.getElementById(id);

/** h('button', { class: 'row', onclick: fn }, 'text', node, null) */
export function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (name.startsWith('on')) e.addEventListener(name.slice(2), value);
    else if (name === 'style') e.style.cssText = value;
    else e.setAttribute(name, value === true ? '' : value);
  }
  e.append(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false && k !== ''));
  return e;
}

export const num = (n) => n.toLocaleString('en-US');

/** Preferences kept in this browser. Storage may be missing or refuse. */
export const prefs = {
  key: 'cbvisual',
  read() {
    try {
      return JSON.parse(localStorage.getItem(this.key)) || {};
    } catch {
      return {};
    }
  },
  save(change) {
    try {
      localStorage.setItem(this.key, JSON.stringify({ ...this.read(), ...change }));
    } catch {
      // Private windows and sandboxed frames may forbid storage; the choice then lasts for the visit.
    }
  },
};
