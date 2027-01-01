// The way one came: our own Back and Forward, and those of the browser, which lead through the same places.
// Ours works at once, and the browser follows. Where it cannot, or may not, ours goes on without it.

const PLACES = 40; // fewer than the entries a browser keeps, which are 50
const REPLY_MS = 1000; // a browser that has nowhere to go says nothing

export class Journey {
  constructor(app) {
    this.app = app;
    this.past = [];
    this.future = [];
    this.isReady = false; // still on the way to the place in the address
    this.step = 0; // the entry in the browser's history that belongs to where we are
    this.entry = 0; // the one that the browser is at
    this.isAlone = false; // the browser keeps no history for us
    this.isCatching = false; // the browser is on its way to where we are
    this.tries = 0;
    this.written = location.hash; // the address as we wrote it: another one was typed
  }
  start() {
    this.isReady = true;
    this.step = this.entry = history.state?.step ?? 0; // another one than 0 if the page was loaded again
    this.isAlone = !this.write('replaceState', this.step);
    this.app.showHistory();
    addEventListener('popstate', (e) => e.state && this.follow(e.state));
    addEventListener('hashchange', () => location.hash !== this.written && this.typed());
  }

  /** Before going somewhere else. */
  remember() {
    if (!this.isReady) return; // where the address leads is where one starts
    this.leave();
    // Safari refuses when there were too many in a short time: then two places share an entry.
    if (!this.isAlone && this.write('pushState', this.entry + 1)) this.step = ++this.entry;
    this.app.showHistory();
  }
  leave() {
    this.past.push(this.stop());
    if (this.past.length > PLACES) this.past.shift();
    this.future.length = 0;
  }
  stop() {
    return { ...this.app.here(), step: this.step };
  }
  back() {
    if (this.travel(this.past, this.future)) this.catchUp();
  }
  forward() {
    if (this.travel(this.future, this.past)) this.catchUp();
  }
  travel(from, to) {
    const stop = from.pop();
    if (!stop) return false;
    to.push(this.stop());
    this.step = stop.step;
    this.app.returnTo(stop);
    this.app.showHistory();
    return true;
  }

  /** Is it done? A page inside another page may not have an address of its own. */
  write(how, step, hash = location.hash) {
    try {
      // The address without its end, whole: in a blob: page, or for //map, its path alone would be another address.
      history[how]({ step }, '', hash || location.href.split('#')[0]);
    } catch {
      return false;
    }
    this.written = location.hash;
    return true;
  }
  /** The address of where we are. After our own Back the entry is that of another place until the browser follows. */
  name(hash) {
    if (this.isReady && this.entry === this.step && hash !== location.hash) this.write('replaceState', this.step, hash);
  }
  /** However often Back is clicked meanwhile, one step of the browser is under way. */
  catchUp() {
    if (this.isCatching || this.isAlone) return;
    if (this.entry === this.step) {
      this.tries = 0;
      this.app.writeAddress();
      return;
    }
    if (this.tries++ > 3) {
      this.giveUp();
      return;
    }
    this.isCatching = true;
    this.timer = setTimeout(() => this.giveUp(), REPLY_MS);
    history.go(this.step - this.entry);
  }
  /** The browser does not get there: from here on, all our places belong to the entry that it is at. */
  giveUp() {
    this.isCatching = false;
    this.tries = 0;
    for (const stop of [...this.past, ...this.future]) stop.step = this.entry;
    this.step = this.entry;
    this.app.writeAddress();
  }
  /** The browser went to another of its entries. */
  follow({ step }) {
    this.written = location.hash;
    this.entry = step;
    clearTimeout(this.timer);
    if (this.isCatching) {
      this.isCatching = false;
      this.catchUp();
      return;
    }
    while (this.step > step && this.travel(this.past, this.future));
    while (this.step < step && this.travel(this.future, this.past));
    if (this.step === step) {
      this.app.writeAddress();
      return;
    }
    // From before the page was loaded again: all that is left of that place is its address, and none of the others.
    this.past.length = this.future.length = 0;
    this.step = step;
    this.arrive();
  }
  /** Someone wrote another address, for which the browser has made an entry. */
  typed() {
    this.leave();
    this.step = ++this.entry;
    this.write('replaceState', this.step);
    this.arrive();
  }
  /** To where the address leads, which is no step of its own. */
  arrive() {
    const isReady = this.isReady;
    this.isReady = false;
    this.app.visit(addressIn(location.hash) ?? '');
    this.isReady = isReady;
    this.app.showHistory();
  }
}

/** What stands after the # of an address, or null if that is not one of ours. */
function addressIn(hash) {
  try {
    return decodeURIComponent(hash.slice(1));
  } catch {
    return null;
  }
}
