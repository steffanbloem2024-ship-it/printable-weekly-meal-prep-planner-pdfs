/*
 * planner.js — the PrepSheet free Week Builder (browser only).
 *
 * No framework, no network calls, no analytics. The chosen week is kept in
 * localStorage so a reload does not lose it; that is the only place it ever
 * goes. planner-core.js holds the data and all the arithmetic.
 */
(function () {
  'use strict';

  var core = window.PrepSheetCore;
  if (!core) return;

  var KEY = 'prepsheet.week.v2';
  var OLD_KEY = 'prepsheet.week.v1';   // migrated on first load, then removed
  var BANK_KEY = 'prepsheet.bank.v1';
  var AISLE_KEY = 'prepsheet.aisles.v1';   // aisles the family corrected by hand
  var PEOPLE_KEY = 'prepsheet.people.v1';  // how many the week feeds, 4 if unset
  var DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
  var MAX = core.MAX;
  var MAX_BANK = 40;     // saved own dinners: a cap so a bad paste cannot fill localStorage

  var $ = function (id) { return document.getElementById(id); };
  var sel = [];          // chosen dinner objects, in day order
  var filter = 'all';
  var people = core.BASE_PEOPLE;
  var bank = [];         // "your dinners": typed in by the family, saved locally
  var ownSeq = 0;
  var undoStash = null;
  var editingId = null;   // the own dinner currently open in the form, if any

  /* ----------------------------------------------------------- persistence
   * Two things are stored, both in this browser only:
   *   prepsheet.week.v2   — the five dinners chosen, in day order
   *   prepsheet.bank.v1   — "your dinners": the ones the family typed in
   *   prepsheet.aisles.v1 — every aisle they have corrected, by item name
   *   prepsheet.people.v1 — how many people the grocery list feeds
   * Nothing is uploaded; there is no account and no server to upload to.
   */

  var PEOPLE_WORD = { 2: 'two', 3: 'three', 4: 'four', 5: 'five', 6: 'six', 7: 'seven', 8: 'eight' };

  function setPeople(n) {
    people = core.cleanPeople(n);
    try {
      if (people === core.BASE_PEOPLE) localStorage.removeItem(PEOPLE_KEY);
      else localStorage.setItem(PEOPLE_KEY, String(people));
    } catch (e) {}
  }

  function loadPeople() {
    try { people = core.cleanPeople(localStorage.getItem(PEOPLE_KEY)); } catch (e) {}
  }

  // The size picker, and the sentence about quantities on the printed sheet.
  function renderPeople() {
    $('people').value = String(people);
    $('feeds').textContent = people === core.BASE_PEOPLE
      ? 'Quantities feed roughly four people'
      : 'Our dinners are scaled to feed roughly ' + PEOPLE_WORD[people] +
        ' people and rounded up; any you typed in keep your own amounts';
  }

  function save() {
    try {
      if (!sel.length) { localStorage.removeItem(KEY); return; }
      var data = sel.map(function (d) { return d.own ? { own: d.id } : { id: d.id }; });
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch (e) { /* private mode, full quota — not worth bothering the user */ }
  }

  function saveBank() {
    try {
      if (!bank.length) { localStorage.removeItem(BANK_KEY); return; }
      localStorage.setItem(BANK_KEY, JSON.stringify(bank.map(function (d) {
        return {
          id: d.id, name: d.name, prep: d.prep, prepCooked: !!d.prepCooked,
          prep2: d.prep2, prep2Cooked: !!d.prep2Cooked, items: d.items
        };
      })));
    } catch (e) {}
  }

  /* The aisle memory. Correcting "tahini" to Pantry once is a fact about this
     family's supermarket, so the next dinner that mentions tahini should not
     ask again. Kept in this browser like everything else here. */
  function saveAisles() {
    try {
      var map = core.learnedSections();
      if (!Object.keys(map).length) { localStorage.removeItem(AISLE_KEY); return; }
      localStorage.setItem(AISLE_KEY, JSON.stringify(map));
    } catch (e) {}
  }

  function loadAisles() {
    var raw = null, data = null;
    try { raw = localStorage.getItem(AISLE_KEY); } catch (e) {}
    if (raw) { try { data = JSON.parse(raw); } catch (e) { data = null; } }
    if (!data || typeof data !== 'object' || Array.isArray(data)) data = null;
    // Always set it, even to nothing: whatever is in this browser's store is
    // the whole truth, so a cleared or corrupt store must leave no memory.
    core.setLearnedSections(data);
  }

  function aisleCount() { return Object.keys(core.learnedSections()).length; }

  /* A dinner the family typed in. `items` may be empty: a name alone still
     earns a place on the plan, it just leaves blank lines on the list. */
  function cleanPrep(t) {
    return String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, core.MAX_PREP_LEN);
  }

  /* `pp` = {prep, prepCooked, prep2, prep2Cooked}. Up to two prep-ahead steps,
     each with its own "cooks food" tick, because a real dinner often has two
     (marinate the chicken AND cook the rice) and only one of them cooks. */
  function makeOwn(name, items, id, pp) {
    pp = pp || {};
    var prep = cleanPrep(pp.prep), prepCooked = !!pp.prepCooked && !!prep;
    var prep2 = cleanPrep(pp.prep2), prep2Cooked = !!pp.prep2Cooked && !!prep2;
    // A second step with no first one is just a first step.
    if (!prep && prep2) { prep = prep2; prepCooked = prep2Cooked; prep2 = ''; prep2Cooked = false; }
    var clean = [];
    (items || []).slice(0, core.MAX_OWN_ITEMS).forEach(function (it) {
      if (!it || typeof it.name !== 'string' || !it.name.trim()) return;
      var nm = it.name.slice(0, 44);
      clean.push({
        name: nm,
        qty: typeof it.qty === 'string' ? it.qty.slice(0, 20) : '',
        section: core.SECTIONS.indexOf(it.section) !== -1 ? it.section : core.guessSection(nm)
      });
    });
    if (id && /^own-\d+$/.test(id)) {
      var n = parseInt(id.slice(4), 10);
      if (n > ownSeq) ownSeq = n;
    } else {
      ownSeq++;
      id = 'own-' + ownSeq;
    }
    return {
      id: id, own: true, name: String(name == null ? '' : name).trim().slice(0, core.MAX_NAME_LEN),
      time: '', hands: 'Your own', night: '',
      // An own dinner's prep note goes through buildPrep exactly like ours, so
      // "soak the beans overnight" lands in the printed Sunday prep block.
      prep: prep,
      // Marked by the family as a step that COOKS food, so buildPrep works out
      // how old it would be by the night that needs it, exactly as for ours.
      prepCooked: prepCooked,
      prep2: prep2,
      prep2Cooked: prep2Cooked,
      items: clean
    };
  }

  function bankById(id) {
    for (var k = 0; k < bank.length; k++) if (bank[k].id === id) return bank[k];
    return null;
  }

  function loadBank() {
    var raw = null, data;
    try { raw = localStorage.getItem(BANK_KEY); } catch (e) { return; }
    if (!raw) return;
    try { data = JSON.parse(raw); } catch (e) { return; }
    if (!Array.isArray(data)) return;
    data.slice(0, MAX_BANK).forEach(function (e) {
      if (!e || typeof e.name !== 'string' || !e.name.trim()) return;
      bank.push(makeOwn(e.name, Array.isArray(e.items) ? e.items : [], e.id, e));
    });
  }

  function load() {
    var raw = null;
    try { raw = localStorage.getItem(KEY); } catch (e) { return; }
    if (raw === null) { migrateV1(); return; }
    var data;
    try { data = JSON.parse(raw); } catch (e) { return; }
    if (!Array.isArray(data)) return;
    data.slice(0, MAX).forEach(function (entry) {
      if (!entry) return;
      if (entry.id) {
        var d = core.byId(entry.id);
        if (d && sel.indexOf(d) === -1) sel.push(d);
      } else if (entry.own) {
        var o = bankById(String(entry.own));
        if (o && sel.indexOf(o) === -1) sel.push(o);
      }
    });
  }

  /* Anyone who used the first version of this page has a v1 week saved, in
     which an own dinner was only a name. Move those names into the dinner bank
     rather than letting a saved week vanish under them. */
  function migrateV1() {
    var raw = null;
    try { raw = localStorage.getItem(OLD_KEY); } catch (e) { return; }
    if (!raw) return;
    var data;
    try { data = JSON.parse(raw); } catch (e) { data = null; }
    if (Array.isArray(data)) {
      data.slice(0, MAX).forEach(function (entry) {
        if (!entry) return;
        if (entry.id) {
          var d = core.byId(entry.id);
          if (d && sel.indexOf(d) === -1) sel.push(d);
        } else if (entry.custom) {
          var o = makeOwn(String(entry.custom), []);
          bank.push(o);
          sel.push(o);
        }
      });
    }
    try { localStorage.removeItem(OLD_KEY); } catch (e) {}
    saveBank();
    save();
  }

  /* A shared link such as planner.html?week=taco-night,pizza-night opens that
     exact week. It only reads dinner ids from our own list; anything else in
     the query is ignored. Returns true if it set the week. */
  function loadFromQuery() {
    var q;
    try { q = (typeof location !== 'undefined' && location.search) || ''; } catch (e) { return false; }
    var m = /[?&]week=([^&#]*)/.exec(q);
    if (!m) return false;
    var picked = [];
    decodeURIComponent(m[1]).split(',').forEach(function (id) {
      var d = core.byId(id.trim());
      if (d && picked.indexOf(d) === -1 && picked.length < MAX) picked.push(d);
    });
    if (!picked.length) return false;
    sel = picked;
    // Drop the query so a later reload keeps the user's edits instead of
    // re-applying the preset over them.
    try { history.replaceState(null, '', location.pathname + (location.hash || '')); } catch (e) {}
    return true;
  }

  /* A link someone sent: planner.html#w=taco-night,*0&d=…  The week rides in
   * the fragment, which no browser sends to a server (and there is no server
   * here anyway). Dinners the sender typed in travel inside the link, so they
   * are added to this browser's dinner bank — by name, so opening the same
   * link twice does not make a second copy, and an existing dinner of the
   * same name is never overwritten by the one in the link.
   * Returns true if it set the week.
   */
  var fromLink = null;   // {added:[names], kept:[names], dropped:n} for the banner

  function loadFromShare() {
    var h;
    try { h = (typeof location !== 'undefined' && location.hash) || ''; } catch (e) { return false; }
    if (!/(^|[#&])w=/.test(h)) return false;
    var got = core.shareToWeek(h);
    if (!got) return false;
    var made = [], added = [], kept = [];
    got.own.forEach(function (pd) {
      var exists = null;
      bank.forEach(function (b) {
        if (!exists && b.name.toLowerCase() === String(pd.name || '').toLowerCase()) exists = b;
      });
      if (exists) { made.push(exists); kept.push(exists.name); return; }
      if (bank.length >= MAX_BANK) { made.push(null); return; }
      var d = makeOwn(pd.name, pd.items, null, pd);
      bank.push(d);
      made.push(d);
      added.push(d.name);
    });
    var picked = [];
    got.order.forEach(function (t) {
      var d = t.id ? core.byId(t.id) : made[t.own];
      if (d && picked.indexOf(d) === -1 && picked.length < MAX) picked.push(d);
    });
    if (!picked.length) return false;
    sel = picked;
    setPeople(got.people);   // the sender's list, so the sender's amounts
    if (added.length) saveBank();
    fromLink = { added: added, kept: kept, dropped: got.dropped };
    // Drop the fragment: a reload should keep whatever they have changed since,
    // not re-apply the link over it.
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    return true;
  }

  function renderLinkBanner() {
    var box = $('link-banner');
    if (!box) return;
    if (!fromLink) { box.hidden = true; return; }
    var bits = ['This week came from a link someone sent you. Change anything you like — it is yours now, saved in this browser.'];
    if (people !== core.BASE_PEOPLE) bits.push('The list is set for ' + PEOPLE_WORD[people] + ' people.');
    if (fromLink.added.length) {
      bits.push('Added to your dinners: ' + fromLink.added.join(', ') + '.');
    }
    if (fromLink.kept.length) {
      bits.push('You already had ' + fromLink.kept.join(', ') +
        ', so your own version was kept.');
    }
    if (fromLink.dropped) {
      bits.push(fromLink.dropped + (fromLink.dropped === 1 ? ' dinner' : ' dinners') +
        ' in the link could not be read, so the week is short — ask for the link again.');
    }
    box.textContent = bits.join(' ');
    box.hidden = false;
  }

  /* The link for the week on screen now. */
  function shareUrl() {
    var frag = core.weekToShare(sel, people);
    if (!frag) return '';
    var base = '';
    try { base = location.origin + location.pathname; } catch (e) { base = ''; }
    return base + '#' + frag;
  }

  /* --------------------------------------------------------------- filters */

  function isMeatFree(d) {
    var hasMeat = d.items.some(function (it) { return it.section === 'Meat & Fish'; });
    return !hasMeat && !/shrimp|fish|salmon|cod|prawn/i.test(d.name);
  }

  function minutes(d) {
    var m = /(\d+)/.exec(d.time || '');
    return m ? parseInt(m[1], 10) : 999;
  }

  function matches(d) {
    if (filter === 'all') return true;
    if (filter === 'fast') return minutes(d) <= 20;
    if (filter === 'oven') return /oven/i.test(d.hands || '');
    if (filter === 'onepot') return /one pot/i.test(d.hands || '');
    if (filter === 'meatfree') return isMeatFree(d);
    return true;
  }

  /* ------------------------------------------------------------- selection */

  function isSelected(d) { return sel.indexOf(d) !== -1; }

  function toggle(d) {
    var at = sel.indexOf(d);
    if (at !== -1) { sel.splice(at, 1); }
    else if (sel.length >= MAX) { flashFull(); return; }
    else { sel.push(d); }
    update();
  }

  var flashTimer = null;
  function flashFull() {
    var c = $('counter');
    c.textContent = 'Five is the number — remove one first.';
    c.classList.add('is-full');
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { c.classList.remove('is-full'); renderCounter(); }, 2200);
  }

  function move(idx, dir) {
    var to = idx + dir;
    if (to < 0 || to >= sel.length) return;
    var tmp = sel[idx]; sel[idx] = sel[to]; sel[to] = tmp;
    update();
  }

  /* ------------------------------------------------------------ rendering */

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function renderCounter() {
    var c = $('counter');
    if (c.classList.contains('is-full')) return;
    var n = sel.length;
    c.textContent = n === MAX ? 'Five chosen — your week is below.' : n + ' of ' + MAX + ' chosen';
  }

  function renderGrid() {
    var grid = $('grid');
    grid.textContent = '';
    core.DINNERS.filter(matches).forEach(function (d) {
      var card = el('button', 'dcard');
      card.type = 'button';
      card.setAttribute('aria-pressed', isSelected(d) ? 'true' : 'false');
      if (isSelected(d)) card.classList.add('is-on');
      else if (sel.length >= MAX) card.classList.add('is-dim');

      var top = el('div', 'dcard-top');
      top.appendChild(el('span', 'tick', isSelected(d) ? '✓' : '+'));
      top.appendChild(el('span', 'dname', d.name));
      card.appendChild(top);

      var meta = el('div', 'dmeta');
      meta.appendChild(el('span', 'time', d.time));
      meta.appendChild(el('span', 'hands', d.hands));
      card.appendChild(meta);

      card.appendChild(el('p', 'dprep', core.prepText(d)));
      card.addEventListener('click', function () { toggle(d); });
      grid.appendChild(card);
    });
    if (!grid.children.length) {
      grid.appendChild(el('p', 'fine-note', 'No dinners match that filter.'));
    }
  }

  function renderChosen() {
    var list = $('chosen');
    list.textContent = '';
    sel.forEach(function (d, idx) {
      var li = el('li', 'crow');
      li.appendChild(el('span', 'cday', DAYS[idx] || ''));
      var mid = el('div', 'cmid');
      mid.appendChild(el('b', null, d.name));
      mid.appendChild(el('span', 'ctime', d.own
        ? (d.items.length ? 'yours · ' + d.items.length + ' ingredients' : 'yours · no ingredients')
        : d.time + ' · ' + d.hands));
      li.appendChild(mid);

      var ctl = el('div', 'cctl');
      ctl.appendChild(btn('↑', 'Move ' + d.name + ' earlier', function () { move(idx, -1); }, idx === 0));
      ctl.appendChild(btn('↓', 'Move ' + d.name + ' later', function () { move(idx, 1); }, idx === sel.length - 1));
      ctl.appendChild(btn('×', 'Remove ' + d.name, function () { sel.splice(idx, 1); update(); }, false, 'rm'));
      li.appendChild(ctl);
      list.appendChild(li);
    });
    for (var k = sel.length; k < MAX; k++) {
      var blank = el('li', 'crow is-blank');
      blank.appendChild(el('span', 'cday', DAYS[k]));
      blank.appendChild(el('div', 'cmid', 'not chosen yet'));
      list.appendChild(blank);
    }
  }

  function btn(label, aria, fn, disabled, cls) {
    var b = el('button', 'mini' + (cls ? ' ' + cls : ''), label);
    b.type = 'button';
    b.setAttribute('aria-label', aria);
    if (disabled) b.disabled = true;
    b.addEventListener('click', fn);
    return b;
  }

  function renderSheet() {
    var body = $('plan-body');
    body.textContent = '';
    sel.forEach(function (d, idx) {
      var tr = document.createElement('tr');
      tr.appendChild(el('th', 'd', DAYS[idx]));
      tr.appendChild(el('td', 'm', d.name));
      tr.appendChild(el('td', 't', d.time || '—'));
      body.appendChild(tr);
    });
    ['Saturday', 'Sunday'].forEach(function (day) {
      var tr = document.createElement('tr');
      tr.className = 'open-night';
      tr.appendChild(el('th', 'd', day));
      tr.appendChild(el('td', 'm', 'Open on purpose — leftovers, kids’ pick, or takeout'));
      tr.appendChild(el('td', 't', '—'));
      body.appendChild(tr);
    });

    // Tonight's instructions, for the dinners that have them.
    var tn = $('tonight');
    tn.textContent = '';
    var withNight = sel.filter(function (d) { return d.night; });
    if (withNight.length) {
      tn.appendChild(el('h3', null, people === core.BASE_PEOPLE ? 'On the night'
        : 'On the night — steps are written for four, so scale any amounts in them'));
      var dl = el('dl', 'nights');
      sel.forEach(function (d, idx) {
        if (!d.night) return;
        dl.appendChild(el('dt', null, DAYS[idx] + ' — ' + d.name));
        dl.appendChild(el('dd', null, d.night));
      });
      tn.appendChild(dl);
    }

    // Sunday prep block.
    var pb = $('prep-block');
    pb.textContent = '';
    var prep = core.buildPrep(sel);
    pb.appendChild(el('h3', null, 'The prep block — do these once, before the week starts'));
    if (prep.length) {
      var ul = el('ul', 'checklist');
      prep.forEach(function (p) {
        var li = el('li', null);
        li.appendChild(el('span', 'box', ''));
        var t = el('span', 'txt', p.text);
        if (p.note) t.appendChild(el('span', 'prep-safe', p.note));
        if (p.rice) t.appendChild(el('span', 'prep-safe prep-rice', p.rice));
        li.appendChild(t);
        ul.appendChild(li);
      });
      pb.appendChild(ul);
    } else {
      pb.appendChild(el('p', 'fine-note', 'Nothing needs prepping ahead this week — enjoy it.'));
    }
    pb.appendChild(el('p', 'prep-rule', 'Prep components, not finished meals: one protein, one grain, one vegetable survives a week that changes.'));

    // Grocery list.
    var gl = $('glist');
    gl.textContent = '';
    renderPeople();
    var groups = core.buildList(sel, people);
    groups.forEach(function (g) {
      var box = el('div', 'gsec');
      box.appendChild(el('h3', null, g.section));
      var ul = el('ul', 'checklist');
      g.items.forEach(function (it) {
        var li = el('li', null);
        li.appendChild(el('span', 'box', ''));
        var txt = el('span', 'txt', null);
        txt.appendChild(el('b', null, it.name));
        if (it.qty) txt.appendChild(el('span', 'qty', ' — ' + it.qty));
        if (it.forDinners.length) {
          txt.appendChild(el('span', 'forwhat', 'for ' + it.forDinners.map(shortName).join(', ')));
        }
        li.appendChild(txt);
        ul.appendChild(li);
      });
      box.appendChild(ul);
      gl.appendChild(box);
    });

    // Own dinners with ingredients are already merged into the list above;
    // only the ones with nothing typed in still need write-in room.
    var needWrite = sel.filter(function (d) { return d.own && !d.items.length; });
    var blanks = el('div', 'gsec');
    blanks.appendChild(el('h3', null, needWrite.length ? 'For your own dinners' : 'Anything else'));
    if (needWrite.length) {
      blanks.appendChild(el('p', 'fine-note', 'Write in what you need for: ' +
        needWrite.map(function (d) { return d.name; }).join(', ') + '.'));
    }
    var bl = el('ul', 'checklist blank-lines');
    for (var b = 0; b < (needWrite.length ? 8 : 5); b++) {
      var li = el('li', null);
      li.appendChild(el('span', 'box', ''));
      li.appendChild(el('span', 'txt rule', ''));
      bl.appendChild(li);
    }
    blanks.appendChild(bl);
    gl.appendChild(blanks);
  }

  // "Sheet-Pan Chicken Thighs, Potatoes & Green Beans" -> "Sheet-Pan Chicken Thighs"
  function shortName(n) {
    var cut = n.split(/,| with | \+ /)[0];
    return cut.length > 34 ? cut.slice(0, 32).replace(/\s+\S*$/, '') + '…' : cut;
  }

  function groceryText() {
    var out = ['Grocery list — ' + sel.length + ' dinners, for ' + people + ' people (PrepSheet)', ''];
    core.buildList(sel, people).forEach(function (g) {
      out.push(g.section.toUpperCase());
      g.items.forEach(function (it) {
        out.push('- ' + it.name + (it.qty ? ' — ' + it.qty : ''));
      });
      out.push('');
    });
    out.push('DINNERS');
    sel.forEach(function (d, idx) { out.push('- ' + DAYS[idx] + ': ' + d.name); });
    return out.join('\n');
  }

  /* ------------------------------------------------------- your own dinners */

  function renderBank() {
    var box = $('bank'), grid = $('bank-grid'), note = $('bank-note');
    grid.textContent = '';
    box.hidden = bank.length === 0;
    note.textContent = bank.length
      ? 'Saved in this browser only, ready for next week. Tap one to put it on the plan, ' +
        '✎ to change it, × to delete it.'
      : '';
    bank.forEach(function (d) {
      var card = el('div', 'dcard is-own');
      if (isSelected(d)) card.classList.add('is-on');
      else if (sel.length >= MAX) card.classList.add('is-dim');

      var pick = el('button', 'dcard-pick');
      pick.type = 'button';
      pick.setAttribute('aria-pressed', isSelected(d) ? 'true' : 'false');
      var top = el('div', 'dcard-top');
      top.appendChild(el('span', 'tick', isSelected(d) ? '✓' : '+'));
      top.appendChild(el('span', 'dname', d.name));
      pick.appendChild(top);
      var meta = el('div', 'dmeta');
      meta.appendChild(el('span', 'time', 'yours'));
      meta.appendChild(el('span', 'hands', d.items.length
        ? d.items.length + (d.items.length === 1 ? ' ingredient' : ' ingredients')
        : 'no ingredients yet'));
      pick.appendChild(meta);
      pick.appendChild(el('p', 'dprep', d.items.length
        ? d.items.map(function (it) { return it.name; }).join(', ')
        : 'Goes on the plan; the grocery list leaves blank lines for it.'));
      if (d.prep) {
        pick.appendChild(el('p', 'dprep own-prepnote', 'Prep ahead: ' + d.prep +
          (d.prepCooked ? ' (cooks food)' : '') +
          (d.prep2 ? ' Then: ' + d.prep2 + (d.prep2Cooked ? ' (cooks food)' : '') : '')));
      }
      pick.addEventListener('click', function () { toggle(d); });
      card.appendChild(pick);

      if (editingId === d.id) card.classList.add('is-editing');
      var ctl = el('div', 'own-ctl');
      ctl.appendChild(btn('✎', 'Edit ' + d.name, function () { startEdit(d); }, false, 'ed'));
      ctl.appendChild(btn('×', 'Delete ' + d.name + ' from your dinners',
                          function () { removeFromBank(d); }, false, 'rm'));
      card.appendChild(ctl);
      grid.appendChild(card);
    });
  }

  /* Deleting loses typed work, so it is always undoable for one step. */
  function removeFromBank(d) {
    var at = bank.indexOf(d);
    if (at === -1) return;
    if (editingId === d.id) { endEdit(); clearForm(); }
    if (fixFor === d) renderFix(null);
    var selAt = sel.indexOf(d);
    bank.splice(at, 1);
    if (selAt !== -1) sel.splice(selAt, 1);
    undoStash = { dinner: d, at: at, selAt: selAt };
    saveBank();
    update();
    var note = $('bank-note');
    note.textContent = 'Deleted “' + d.name + '”. ';
    var u = el('button', 'linkish', 'Undo');
    u.type = 'button';
    u.addEventListener('click', undoDelete);
    note.appendChild(u);
  }

  function undoDelete() {
    if (!undoStash) return;
    var st = undoStash;
    undoStash = null;
    bank.splice(Math.min(st.at, bank.length), 0, st.dinner);
    if (st.selAt !== -1 && sel.length < MAX) sel.splice(Math.min(st.selAt, sel.length), 0, st.dinner);
    saveBank();
    update();
    $('bank-note').textContent = 'Put back.';
  }

  /* Say out loud how the typed ingredients were read, including which aisle
     each went to. A silent guess the user cannot see is a guess they cannot
     correct. */
  function describeOwn(d, where, skipMemo) {
    var tail = d.prep2
      ? ' Prep-ahead steps saved: “' + d.prep + '” and “' + d.prep2 +
        '” — both join the prep block on the printed sheet.'
      : d.prep
      ? ' Prep-ahead step saved: “' + d.prep + '” — it joins the prep block on the printed sheet.'
      : '';
    if (d.prepCooked || d.prep2Cooked) {
      tail += ' You marked it as cooking food, so the prep block says what to do if the night ' +
              'that needs it falls more than three days after prep day.';
    }
    if (!d.items.length) {
      return '“' + d.name + '” ' + where + '. No ingredients read, so the printed list ' +
             'leaves blank lines for it.' + tail;
    }
    var byAisle = {};
    d.items.forEach(function (it) {
      (byAisle[it.section] = byAisle[it.section] || [])
        .push(it.qty ? it.name + ' (' + it.qty + ')' : it.name);
    });
    var parts = core.SECTIONS.filter(function (s) { return byAisle[s]; }).map(function (s) {
      return s + ' — ' + byAisle[s].join(', ');
    });
    var hint = byAisle['Other / Household']
      ? ' Anything in Other / Household was a guess: pick its aisle in the list below.'
      : '';
    // Items whose aisle came from a correction made earlier: say so, because a
    // remembered answer the user cannot see is one they cannot unlearn.
    var recalled = skipMemo ? [] : d.items.filter(function (it) {
      return core.learnedSection(it.name) === it.section;
    }).map(function (it) { return it.name; });
    var memo = recalled.length
      ? ' ' + recalled.slice(0, 4).join(', ') + (recalled.length > 4 ? ' and others' : '') +
        ' went to the aisle you picked for ' + (recalled.length === 1 ? 'it' : 'them') + ' before.'
      : '';
    return '“' + d.name + '” ' + where + '. Read ' + d.items.length +
           (d.items.length === 1 ? ' ingredient: ' : ' ingredients: ') + parts.join(' · ') +
           '.' + hint + memo + tail;
  }


  /* ----------------------------------------------- the own-dinner form
   * One form does both jobs: adding a dinner and editing one already saved.
   * In edit mode the dinner's fields are written back into the inputs as text
   * the parser reads the same way (core.itemsToText), including the aisle in
   * front of each group — so an edit cannot quietly lose an aisle the family
   * corrected by hand.
   */

  function formNote(text) { $('own-read').textContent = text; }

  /* Per-item aisle correction. After a dinner is added or saved, every
     ingredient it read is listed with a picker for its aisle, so a wrong
     guess is fixed by choosing the right aisle — not by retyping the line
     with a prefix. A change rewrites that one item, saves, and redraws the
     printed list straight away. */
  var fixFor = null;

  function renderFix(d) {
    var box = $('own-fix');
    box.textContent = '';
    fixFor = d && d.items && d.items.length && bank.indexOf(d) !== -1 ? d : null;
    if (!fixFor) { box.hidden = true; return; }
    box.hidden = false;
    box.appendChild(el('p', 'fix-head', 'Wrong aisle? Change any item of “' + d.name +
      '” here — it moves on the printed grocery list straight away.'));
    var list = el('ul', 'fix-list');
    d.items.forEach(function (it, i) {
      var li = el('li', 'fix-item' + (it.section === 'Other / Household' ? ' fix-guess' : ''));
      var id = 'fix-' + i;
      var lab = el('label', null, it.qty ? it.name + ' (' + it.qty + ')' : it.name);
      lab.setAttribute('for', id);
      var pick = el('select');
      pick.id = id;
      core.SECTIONS.forEach(function (s) {
        var o = el('option', null, s);
        o.value = s;
        if (s === it.section) o.selected = true;
        pick.appendChild(o);
      });
      pick.value = it.section;
      pick.addEventListener('change', function () { setAisle(d, i, pick.value); });
      li.appendChild(lab);
      li.appendChild(pick);
      list.appendChild(li);
    });
    box.appendChild(list);
  }

  function setAisle(d, i, section) {
    if (bank.indexOf(d) === -1 || !d.items[i] || core.SECTIONS.indexOf(section) === -1) return;
    var it = d.items[i];
    if (it.section === section) return;
    it.section = section;
    // Remember it by name, so the next dinner that mentions the same thing
    // starts in the right aisle instead of asking again.
    var learned = core.learnSection(it.name, section);
    saveBank();
    if (learned) saveAisles();
    update();
    formNote('Moved ' + it.name + ' to ' + section + '.' +
      (learned ? ' Remembered, so ' + it.name.toLowerCase() + ' goes there in your next dinner too.' : '') +
      ' ' + describeOwn(d, sel.indexOf(d) !== -1 ? 'is on this week' : 'is in your dinners', true));
    renderFix(d);
    renderAisleMem();
  }

  /* What the aisle memory holds, and a way to drop it. Anything a page
     remembers about you has to be visible and removable in one click. */
  function renderAisleMem() {
    var box = $('aisle-mem');
    if (!box) return;
    box.textContent = '';
    var n = aisleCount();
    if (!n) { box.hidden = true; return; }
    box.hidden = false;
    box.appendChild(el('span', null, 'Aisles you have corrected: ' + n +
      (n === 1 ? ' ingredient' : ' ingredients') + '. New dinners reuse them, in this browser only. '));
    var forget = el('button', 'linkish', 'Forget them');
    forget.type = 'button';
    forget.addEventListener('click', function () {
      core.forgetSections();
      try { localStorage.removeItem(AISLE_KEY); } catch (e) {}
      renderAisleMem();
      formNote('Forgotten — aisles are guessed from the name again. The dinners you have already ' +
        'saved keep the aisles they have; only new ones are affected.');
    });
    box.appendChild(forget);
  }

  function clearForm() {
    $('own-input').value = '';
    $('own-items').value = '';
    $('own-prep').value = '';
    $('own-prep-cooked').checked = false;
    $('own-prep2').value = '';
    $('own-prep2-cooked').checked = false;
  }

  function endEdit() {
    editingId = null;
    $('own-add').textContent = 'Add this dinner';
    $('own-cancel').hidden = true;
  }

  function startEdit(d) {
    editingId = d.id;
    $('own-input').value = d.name;
    $('own-items').value = core.itemsToText(d.items);
    $('own-prep').value = d.prep || '';
    $('own-prep-cooked').checked = !!d.prepCooked;
    $('own-prep2').value = d.prep2 || '';
    $('own-prep2-cooked').checked = !!d.prep2Cooked;
    $('own-add').textContent = 'Save changes';
    $('own-cancel').hidden = false;
    renderFix(null);
    renderBank();
    formNote('Editing “' + d.name + '”. The word before each group is the aisle it goes to — ' +
             'change it to move those items. Saving keeps this dinner in your week if it is in it.');
    var input = $('own-input');
    if (typeof input.scrollIntoView === 'function') {
      try { input.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
    }
    if (typeof input.focus === 'function') { try { input.focus(); } catch (e) {} }
  }

  function cancelEdit() {
    endEdit();
    clearForm();
    renderBank();
    renderFix(null);
    formNote('Edit cancelled — nothing changed.');
  }

  function submitOwn() {
    var name = ($('own-input').value || '').trim();
    var itemsText = $('own-items').value || '';
    var prep = ($('own-prep').value || '').trim();
    var prepCooked = !!$('own-prep-cooked').checked && !!prep;
    var pp = {
      prep: prep, prepCooked: prepCooked,
      prep2: ($('own-prep2').value || '').trim(), prep2Cooked: !!$('own-prep2-cooked').checked
    };
    if (!name) {
      formNote('Give the dinner a name first — then its ingredients underneath, ' +
        'if you want them on the grocery list.');
      return;
    }
    var items = core.parseIngredients(itemsText);

    if (editingId) {
      var old = bankById(editingId);
      if (old) {
        // Rewrite the SAME object, so a week that already contains this dinner
        // keeps it (and its printed list updates) instead of losing the night.
        var fresh = makeOwn(name, items, old.id, pp);
        old.name = fresh.name;
        old.prep = fresh.prep;
        old.prepCooked = fresh.prepCooked;
        old.prep2 = fresh.prep2;
        old.prep2Cooked = fresh.prep2Cooked;
        old.items = fresh.items;
        endEdit();
        clearForm();
        saveBank();
        update();
        formNote(describeOwn(old, sel.indexOf(old) !== -1
          ? 'updated — it is on this week'
          : 'updated and kept in your dinners'));
        renderFix(old);
        return;
      }
      endEdit();   // it was deleted mid-edit: fall through and add it as new
    }

    var d = makeOwn(name, items, null, pp);
    bank.push(d);
    saveBank();
    var added = sel.length < MAX;
    if (added) sel.push(d);
    clearForm();
    update();
    formNote(describeOwn(d, added
      ? 'added to this week'
      : 'saved to your dinners — this week is already full'));
    renderFix(d);
  }

  /* --------------------------------------- the dinner bank, as plain text
   * The bank lives in one browser. That is the privacy promise and also a
   * trap: a new laptop, or clearing site data, loses typed work. So the whole
   * bank can be copied out as text and pasted back in anywhere — no account,
   * no upload, no file. The format is the one the page already teaches.
   */

  function bankExportText() {
    var where = '';
    try { where = location.origin + location.pathname; } catch (e) { where = ''; }
    var head = 'PrepSheet — my dinners (' + bank.length + ')';
    var how = 'Paste this whole block into the “paste a list in” box' +
      (where ? ' at ' + where : ' in the PrepSheet Week Builder') +
      ' in any browser to get these dinners back.';
    return head + '\n' + how + '\n\n' + core.bankToText(bank);
  }

  function importBankText() {
    var ta = $('bank-paste');
    var parsed = core.textToDinners(ta.value || '');
    if (!parsed.length) {
      bankNote('Nothing read. Each dinner needs a line that starts with # and its name, ' +
        'like “# Grandma’s chicken soup”, with its ingredients on the lines underneath.');
      return;
    }
    var added = 0, dupes = [], full = 0;
    parsed.forEach(function (pd) {
      if (bank.length >= MAX_BANK) { full++; return; }
      var clash = false;
      bank.forEach(function (b) {
        if (b.name.toLowerCase() === pd.name.toLowerCase()) clash = true;
      });
      if (clash) { dupes.push(pd.name); return; }
      bank.push(makeOwn(pd.name, pd.items, null, pd));
      added++;
    });
    saveBank();
    ta.value = '';
    update();
    var msg = added
      ? 'Added ' + added + (added === 1 ? ' dinner' : ' dinners') + ' to your dinners.'
      : 'Nothing added.';
    if (dupes.length) {
      msg += ' Skipped ' + dupes.length + ' already here: ' + dupes.slice(0, 4).join(', ') +
        (dupes.length > 4 ? '…' : '') + '.';
    }
    if (full) msg += ' ' + full + ' left out — ' + MAX_BANK + ' saved dinners is the limit.';
    bankNote(msg);
  }

  function bankNote(text) { $('bank-io-note').textContent = text; }

  function showPaste(on) {
    $('bank-paste-wrap').hidden = !on;
    $('bank-paste-toggle').textContent = on ? 'hide the paste box' : 'or paste a list in';
  }

  /* One clipboard path for both copy buttons: the async API where it exists,
     a hidden textarea where it does not. */
  function copyText(text, done, failed) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, failed);
      return;
    }
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy') ? done() : failed(); } catch (e) { failed(); }
    document.body.removeChild(ta);
  }

  /* --------------------------------------------------------------- plumbing */

  /* ------------------------------------------------------------- calendar */

  function todayYmd() {
    var n = new Date();
    function two(v) { return (v < 10 ? '0' : '') + v; }
    return n.getFullYear() + '-' + two(n.getMonth() + 1) + '-' + two(n.getDate());
  }

  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
                'September', 'October', 'November', 'December'];
  function sayDate(ymd) {
    var p = ymd.split('-');
    return 'Monday, ' + MONTHS[+p[1] - 1] + ' ' + (+p[2]);
  }

  // Rebuilt on every change, so a tab left open overnight never offers a past week.
  function renderWeeks() {
    var pick = $('cal-week');
    var keep = pick.value;
    var weeks = core.nextMondays(todayYmd());
    pick.textContent = '';
    weeks.forEach(function (ymd) {
      var o = el('option', null, sayDate(ymd));
      o.value = ymd;
      pick.appendChild(o);
    });
    pick.value = weeks.indexOf(keep) < 0 ? weeks[0] : keep;
  }

  function saveCalendar() {
    var note = $('cal-note');
    if (!sel.length) { note.textContent = 'Choose a dinner first.'; return; }
    var picked = $('cal-week').value;
    renderWeeks();
    var monday = $('cal-week').value;
    if (monday !== picked) {
      note.textContent = 'That week has already started, so the list now begins at ' + sayDate(monday) +
        '. Check it and press the button again.';
      return;
    }
    var ics = core.weekToIcs(sel, {
      monday: monday,
      today: todayYmd(),
      time: $('cal-time').value || '17:30',
      people: people,
      list: groceryText(),
      stamp: new Date().toISOString().replace(/[-:]|\.\d+/g, '')
    });
    var url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
    var a = document.createElement('a');
    a.href = url;
    a.download = 'dinners-' + monday + '.ics';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    note.textContent = 'Calendar file made for the week of ' + sayDate(monday) +
      '. Open it to add the dinners. If you change the week later, delete the old events before adding a new file.';
  }

  function update() {
    // Any real action clears the "five is the number" warning rather than
    // leaving it on screen for the rest of its timer.
    if (flashTimer) { clearTimeout(flashTimer); flashTimer = null; }
    $('counter').classList.remove('is-full');
    renderCounter();
    renderLinkBanner();
    renderGrid();
    renderBank();
    renderChosen();
    var any = sel.length > 0;
    var full = sel.length === MAX;
    $('step2').hidden = !any;
    $('step3').hidden = !any;
    $('sheet').hidden = !any;
    $('upsell').hidden = !full;
    renderSheet();
    renderWeeks();
    save();
  }

  function init() {
    $('build').hidden = false;

    Array.prototype.forEach.call(document.querySelectorAll('.chip'), function (chip) {
      chip.addEventListener('click', function () {
        filter = chip.getAttribute('data-filter');
        Array.prototype.forEach.call(document.querySelectorAll('.chip'), function (c) {
          c.classList.toggle('is-on', c === chip);
        });
        renderGrid();
      });
    });

    $('own-add').addEventListener('click', submitOwn);
    $('own-cancel').addEventListener('click', cancelEdit);
    $('own-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submitOwn(); }
    });
    $('own-prep').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submitOwn(); }
    });

    $('bank-copy').addEventListener('click', function () {
      copyText(bankExportText(),
        function () {
          bankNote('All ' + bank.length + (bank.length === 1 ? ' dinner' : ' dinners') +
            ' copied as text. Paste it somewhere you keep notes — that copy works in any browser.');
        },
        function () {
          bankNote('Could not reach the clipboard, so the box above now holds the same text — ' +
            'select it and copy it by hand.');
          showPaste(true);
          $('bank-paste').value = bankExportText();
        });
    });

    $('bank-paste-toggle').addEventListener('click', function () {
      showPaste($('bank-paste-wrap').hidden);
    });
    $('bank-paste-add').addEventListener('click', importBankText);
    // The paste box starts closed from the script, not from the HTML attribute,
    // so the page and the tests agree on the state it opens in.
    showPaste(false);

    $('people').addEventListener('change', function () {
      setPeople($('people').value);
      update();
    });

    $('print').addEventListener('click', function () { window.print(); });

    $('reset').addEventListener('click', function () {
      // Start over clears the week, never the dinners the family typed in.
      sel = [];
      fromLink = null;
      try { localStorage.removeItem(KEY); } catch (e) {}
      endEdit();
      clearForm();
      update();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });

    $('copy').addEventListener('click', function () {
      var note = $('copy-note');
      copyText(groceryText(),
        function () { note.textContent = 'Grocery list copied — paste it into your notes app.'; },
        function () { note.textContent = 'Could not copy automatically — use the print button instead.'; });
    });

    $('cal-save').addEventListener('click', saveCalendar);

    $('share').addEventListener('click', function () {
      var note = $('share-note');
      var url = shareUrl();
      if (!url) { note.textContent = 'Choose a dinner first.'; return; }
      copyText(url,
        function () {
          var own = sel.filter(function (d) { return d.own; }).length;
          note.textContent = 'Link copied. Send it to whoever is shopping — it opens this exact week' +
            (own ? ', including the ' + own + (own === 1 ? ' dinner' : ' dinners') + ' you typed in' : '') +
            '. The week travels inside the link itself, so anyone who has the link can read it.' +
            (url.length > 1500 ? ' It is ' + url.length + ' characters long, and some chat apps cut long links — if it arrives broken, send the plan with “Copy my dinners as text” instead.' : '');
        },
        function () {
          note.textContent = 'Could not reach the clipboard. The link is in the box below — ' +
            'select it and copy it by hand.';
          var ta = $('share-box');
          ta.hidden = false;
          ta.value = url;
          ta.select();
        });
    });

    loadPeople();
    loadAisles();      // before the bank, so a reparse never undoes a correction
    loadBank();
    renderAisleMem();
    if (!loadFromShare() && !loadFromQuery()) load();
    update();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
