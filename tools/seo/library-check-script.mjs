// The California library pages' check script (/library-check.js; owner
// decision, 23 November 2026: "Yes, live on tap"). tools/seo/build-pages.mjs
// writes this function's source into that same-origin file (the pages' CSP
// allows no inline script but the Google tag's), so it is self-contained: no
// module-level references.
//
// Nothing is checked when the page loads: crawlers that run scripts never
// start a catalog search. The script only shows the "Check" buttons (hidden
// in the HTML, so a reader without scripts sees the links to the app) and
// waits for a tap. Each tap is one POST /api/v2/holdings/check with the
// library ID and the book's key, the app's own check: one live search of the
// library's catalog, nothing stored (server/data/catalog-policies.json). No
// search text is sent or put in an address. "Check all" asks one book after
// another, never two at once, and a tap during it waits its turn. The
// answer is shown in the row with the app's words: found, with the catalog's
// matching entries and its link; not found; or couldn't check, with why.
//
// A catalog that does not let the app check (a wall, a refusal, a page the
// app cannot read) would answer every tap with "couldn't check". So the
// script asks once, when the page is read, whether this library can be
// checked (GET /api/v2/libraries/check-status: our own health record, never
// the catalog; the same cached answer for every reader, no book in it). If
// it cannot, or once a tap on the page is refused (`blocked`, or an entry the
// app cannot use), the "Check" buttons and "Check all" are hidden and each
// book shows its link to the library's own catalog instead, with the
// section's note (both in the HTML, hidden: tools/seo/check-pages.mjs). An
// answer the app could not read (`unrecognized`) gives only that book its
// link; two in a row, from a catalog that has answered nothing in this page
// view, switch the page. A status that cannot be read changes nothing: the
// buttons stay. The buttons are shown once the status is known, or after
// 0.8 s without it; until then they hold their room unseen (site.css), so
// nothing moves. "Check all" stops at a catalog that is not answering.
// Nothing moves: no animation, so reduced motion needs nothing more.

/** @param {any} win @param {Document} doc */
export function installLibraryChecks(win, doc) {
  var TIMEOUT_MS = 65000;
  // The catalog's matching entries shown for a found book, best match first
  // (the app's own cap: server libraryBookSearch.js MAX_MATCHES).
  var MAX_MATCHES = 10;
  var NOT_MISSING = ' This does not mean the book is missing.';
  // Reasons a second try would not change (the app offers no Try again for them).
  var LASTING = { blocked: true, unsupported: true, unrecognized: true, configuration: true };
  // Of those, the ones that are about the library's whole catalog, never
  // this book alone: after one, every book on the page gets its link to the
  // library's own catalog in place of its button.
  var PAGE_OFF = { blocked: true, configuration: true };
  // How long the buttons wait for the page's one question about its library.
  var REVEAL_MS = 800;
  var REASONS = ['unconfirmed', 'timeout', 'unavailable', 'blocked', 'unrecognized', 'budget', 'unsupported', 'configuration', 'cancelled', 'busy', 'details'];
  if (!doc || typeof doc.querySelectorAll !== 'function' || typeof win.fetch !== 'function' || typeof win.Promise !== 'function') return 0;

  function unknownText(reason) {
    switch (reason) {
      case 'timeout': return 'The library’s catalog did not answer in time.' + NOT_MISSING;
      case 'blocked': return 'This library does not allow outside checks of its catalog.' + NOT_MISSING;
      case 'unsupported':
      case 'unrecognized':
      case 'configuration': return 'We can’t read this library’s catalog for this book yet.' + NOT_MISSING;
      case 'busy': return 'The library’s catalog is busy with other checks. Try again in a minute.' + NOT_MISSING;
      case 'details': return 'We couldn’t get this book’s details to search the library’s catalog. Try again in a minute.' + NOT_MISSING;
      case 'unavailable': return 'The library’s catalog is not answering right now.' + NOT_MISSING;
      default: return 'We couldn’t check the library’s catalog this time.' + NOT_MISSING;
    }
  }
  function linkText(answer, kind) {
    if (answer === 'unknown' || answer === 'unconfirmed') return 'Open catalog';
    if (answer === 'not_found') return kind === 'search' ? 'Search the library’s catalog yourself' : 'Open the library’s catalog';
    return kind === 'record' ? 'See this book in the library’s catalog' : kind === 'search' ? 'Search the library’s catalog for this book' : 'Open the library’s catalog';
  }
  function webLink(value) {
    if (typeof value !== 'string' || value.length > 2000) return null;
    try {
      var url = new win.URL(value);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
    } catch (error) { return null; }
  }
  function text(value, max) { return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : ''; }
  // The reply read as the app reads it: anything it does not know is "unknown".
  function readReply(data) {
    data = data && typeof data === 'object' ? data : {};
    var answer = data.answer === 'found' || data.answer === 'not_found' || data.answer === 'unconfirmed' ? data.answer : 'unknown';
    var view = { answer: answer, matches: [] };
    if ((answer === 'unknown' || answer === 'unconfirmed') && REASONS.indexOf(data.reason) >= 0) view.reason = data.reason;
    var catalogUrl = webLink(data.catalogUrl);
    if (catalogUrl) {
      view.catalogUrl = catalogUrl;
      if (['record', 'search', 'catalog'].indexOf(data.catalogLinkKind) >= 0) view.catalogLinkKind = data.catalogLinkKind;
    }
    if (answer === 'found' && Array.isArray(data.matches)) {
      for (var i = 0; i < data.matches.length && view.matches.length < MAX_MATCHES; i += 1) {
        var match = data.matches[i] || {}, title = text(match.title, 300);
        if (title) view.matches.push({ title: title, author: text(match.author, 300), url: webLink(match.url) });
      }
    }
    return view;
  }
  // An Indian library page spells it "catalogue" (set in setup, from the
  // section's country): the words this script shows follow the page.
  var catalogue = false;
  function spell(words) {
    return catalogue && typeof words === 'string' ? words.replace(/\b([Cc])atalog(s?)\b/g, '$1atalogue$2') : words;
  }
  function node(tag, className, content) {
    var item = doc.createElement(tag);
    if (className) item.className = className;
    if (content != null) item.textContent = spell(content);
    return item;
  }
  function link(href, content) {
    var item = node('a', null, content);
    item.setAttribute('href', href);
    return item;
  }
  function label(button, words, title) {
    button.textContent = spell(words);
    button.appendChild(node('span', 'sr-only', ': ' + title));
  }
  function render(row, view) {
    var box = row.querySelector('[data-check-answer]');
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    var answer = view.answer;
    if (answer === 'waiting') { box.appendChild(node('p', 'check-label', 'Waiting to check…')); return; }
    if (answer === 'checking') {
      box.appendChild(node('p', 'check-label', 'Checking the library’s catalog…'));
      box.appendChild(node('p', 'note', 'The catalog can take up to a minute to answer.'));
      return;
    }
    var tone = answer === 'found' ? 'found' : answer === 'not_found' ? 'not-found' : 'grey';
    box.appendChild(node('p', 'check-label check-' + tone, answer === 'found' ? 'Found in the catalog' : answer === 'not_found' ? 'Not found in the catalog' : 'Couldn’t check right now'));
    var words = answer === 'found' ? 'The library’s catalog has an entry with this title, searched just now. It may be another edition.'
      : answer === 'not_found' ? 'We looked for this book in the library’s catalog and did not find it. The library may still have another edition.'
        : answer === 'unconfirmed' ? 'The library’s catalog answered, but we could not tell whether it has this book.' : unknownText(view.reason);
    box.appendChild(node('p', null, words));
    if (answer === 'found' && view.matches.length) {
      box.appendChild(node('p', null, 'In the library’s catalog:'));
      var list = node('ul', 'check-matches');
      for (var i = 0; i < view.matches.length; i += 1) {
        var match = view.matches[i], item = node('li');
        var href = match.url || view.catalogUrl;
        item.appendChild(href ? link(href, match.title) : node('span', null, match.title));
        if (match.author) item.appendChild(node('span', 'check-match-author', ' · ' + match.author));
        list.appendChild(item);
      }
      box.appendChild(list);
    }
    // Not "Open catalog" twice: a row that shows its own link to the catalog has it there.
    var own = row.querySelector('[data-own-search]');
    if (view.catalogUrl && !(own && !own.hidden && (answer === 'unknown' || answer === 'unconfirmed'))) {
      box.appendChild(link(view.catalogUrl, linkText(answer, view.catalogLinkKind) + ' ↗')).className = 'check-catalog';
    }
  }
  // One check: the app's book-page check, a POST with no cookies.
  function ask(libraryId, bookKey) {
    var controller = typeof win.AbortController === 'function' ? new win.AbortController() : null;
    var timedOut = false;
    var timer = win.setTimeout(function () { timedOut = true; if (controller) controller.abort(); }, TIMEOUT_MS);
    var options = { method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ libraryId: libraryId, bookKey: bookKey }) };
    if (controller) options.signal = controller.signal;
    return win.Promise.resolve().then(function () { return win.fetch('/api/v2/holdings/check', options); })
      .then(function (response) { return response && response.ok ? response.json() : {}; })
      .then(readReply, function () { return { answer: 'unknown', reason: timedOut ? 'timeout' : undefined, matches: [] }; })
      .then(function (view) { win.clearTimeout(timer); return view; });
  }
  function setup(section) {
    var libraryId = section.getAttribute('data-library-id');
    if (!libraryId) return false;
    if (section.getAttribute('data-library-country') === 'IN') catalogue = true;
    var rows = Array.prototype.slice.call(section.querySelectorAll('[data-book-key]'));
    var all = section.querySelector('[data-check-all]'), progress = section.querySelector('[data-check-progress]');
    // Key events for the Google tag: the library, never the book; only on the live site in a non-automated browser.
    function count(name, params) {
      if (typeof win.gtag !== 'function') return;
      if (win.navigator && win.navigator.webdriver) return;
      if (win.location && win.location.hostname !== 'mybookshelf.cloud') return;
      params.library_id = libraryId;
      params.library_country = section.getAttribute('data-library-country');
      params.event_source = 'library_page';
      win.gtag('event', name, params);
    }
    section.addEventListener('click', function (event) {
      if (event.target.closest('.check-matches a, .check-catalog, [data-own-search]')) count('catalog_open', {});
    });
    // A row's link to the library's own catalog. In the HTML it is hidden
    // and opens the catalog's front page. Shown to a reader, it is worded as
    // the search for this book where the page has one, and becomes that
    // search only when the reader goes to use it (a press, a tap, the
    // keyboard's focus, a click): until then its address is the front page,
    // so nothing that only reads the page follows a search. `data-own-search`
    // is that search's path and query without the leading slash, read only
    // on the origin of the link's own address, so it can never lead anywhere
    // but this library's catalog. The row's button goes, and the answer
    // box's "Open catalog" link, which would say the same twice. False for a
    // row without such a link.
    function ownSearch(own) {
      var home = webLink(own.href), path = own.getAttribute('data-own-search');
      if (!home || typeof path !== 'string' || !path || path.length > 2000 || /^[\/\\]|^[a-z][a-z0-9+.\-]*:/i.test(path)) return null;
      try {
        var origin = new win.URL(home).origin, search = new win.URL('/' + path, origin);
        return search.origin === origin ? search.href : null;
      } catch (error) { return null; }
    }
    function showOwn(row) {
      var own = row.querySelector('[data-own-search]');
      if (!own) return false;
      if (own.hidden) {
        var search = ownSearch(own);
        if (search) {
          label(own, 'Search for this book in the library’s catalog ↗', row.getAttribute('data-title') || 'this book');
          var armed = false, arm = function () { if (!armed) { armed = true; own.setAttribute('href', search); } };
          ['pointerdown', 'touchstart', 'focus', 'click'].forEach(function (name) { own.addEventListener(name, arm); });
        }
        own.hidden = false;
      }
      var button = row.querySelector('[data-check]');
      if (button) button.hidden = true;
      var answer = row.getAttribute('data-answer'), twice = row.querySelector('[data-check-answer] .check-catalog');
      if (twice && (answer === 'unknown' || answer === 'unconfirmed')) twice.parentNode.removeChild(twice);
      return true;
    }
    function ownShown(row) {
      var own = row.querySelector('[data-own-search]');
      return Boolean(own && !own.hidden);
    }
    // The catalog does not let the app check: no button that cannot work.
    // Every row shows its link to the library's own catalog, with the note;
    // its link to the app no longer promises a check; and, when every row
    // has its link, the page's words about tapping "Check" are changed in
    // place (each `data-check-intro` to its `data-off` words, the heading's
    // "check" to "search": nothing is hidden above the list, so no book
    // moves). A row without a link keeps its working button.
    var off = false, allOff = false;
    function switchOff() {
      if (off) return;
      off = true;
      section.setAttribute('data-check-ready', '');
      var links = 0;
      rows.forEach(function (row) {
        if (!showOwn(row)) return;
        links += 1;
        var app = row.querySelector('.check-actions a:not([data-own-search])');
        if (app) {
          label(app, 'Save to your shelf', row.getAttribute('data-title') || 'this book');
          app.appendChild(doc.createTextNode(' →'));
        }
      });
      if (!links) return;
      allOff = links === rows.length;
      var note = section.querySelector('[data-check-off]');
      if (note) note.hidden = false;
      if (!allOff) return;
      if (all) all.hidden = true;
      if (progress) progress.textContent = '';
      // The whole page's words (one library to a page), not this section's alone.
      var intro = doc.querySelectorAll('[data-check-intro]');
      for (var i = 0; i < intro.length; i += 1) intro[i].textContent = spell(intro[i].getAttribute('data-off') || '');
      var heading = section.querySelector('h2'), plain = section.getAttribute('data-check-heading');
      if (heading && plain) heading.textContent = spell(plain + ': search this library’s catalog');
    }
    // One check at a time on this page: taps and "Check all" share one queue.
    var queue = win.Promise.resolve();
    // Each row's entries, in this page only: "Check again" can be answered
    // from a stored find, which has none, and the entries stay shown.
    var entries = [];
    // In this page view: whether the catalog has answered any check (found
    // or not found), and how many answers in a row it gave that the app
    // could not read.
    var answered = false, unread = 0;
    function enqueue(row, run) {
      var state = row.getAttribute('data-state');
      if (state === 'waiting' || state === 'checking') return queue;
      row.setAttribute('data-state', 'waiting');
      var button = row.querySelector('[data-check]');
      if (button) button.disabled = true;
      render(row, { answer: 'waiting' });
      queue = queue.then(function () {
        // The page was switched off while this book waited its turn: the
        // catalog is not asked again, and the row shows its link.
        // Or "Check all" stopped at a catalog that is not answering: the
        // rest of its books are not sent, and stay there to tap.
        var gone = off && row.querySelector('[data-own-search]');
        if (gone || (run && run.stopped)) {
          row.removeAttribute('data-state');
          var box = row.querySelector('[data-check-answer]');
          while (box && box.firstChild) box.removeChild(box.firstChild);
          if (button && !gone) button.disabled = false;
          if (run) run.skipped += 1;
          return;
        }
        row.setAttribute('data-state', 'checking');
        render(row, { answer: 'checking' });
        return ask(libraryId, row.getAttribute('data-book-key')).then(function (view) {
          row.setAttribute('data-state', 'answered');
          row.setAttribute('data-answer', view.answer);
          var at = rows.indexOf(row);
          if (view.matches.length) entries[at] = view.matches;
          else if (view.answer === 'found' && entries[at]) view.matches = entries[at];
          render(row, view);
          count('library_check', { outcome: view.answer === 'found' || view.answer === 'not_found' ? view.answer : 'unknown', reason: view.reason });
          if (button) {
            label(button, 'Check again', row.getAttribute('data-title') || 'this book');
            button.disabled = false;
            // The page gave way while this check was on its way: the row keeps its link, not "Check again".
            button.hidden = ownShown(row) || Boolean(view.answer === 'unknown' && LASTING[view.reason]);
          }
          // "Check all" is polite to a catalog in trouble: one answer that it
          // is not answering or was too slow, or two checks in a row without
          // an answer, and the rest of the run is not sent.
          if (run) {
            var answer = view.answer === 'found' || view.answer === 'not_found' || view.answer === 'unconfirmed';
            run.misses = answer ? 0 : run.misses + 1;
            if (!answer && (view.reason === 'unavailable' || view.reason === 'timeout' || run.misses >= 2)) run.stopped = true;
          }
          var unreadable = view.answer === 'unknown' && view.reason === 'unrecognized';
          if (view.answer === 'found' || view.answer === 'not_found') answered = true;
          unread = unreadable ? unread + 1 : 0;
          // A refusal, or an entry the app cannot use, is the library's
          // whole catalog: the page gives way to its links at once. An
          // answer the app could not read may be this book's alone, or a
          // passing fault of a shared catalog: this book gets its link, and
          // the page gives way only after two such answers in a row from a
          // catalog that has answered nothing in this page view.
          if (view.answer === 'unknown' && (PAGE_OFF[view.reason] || (unreadable && unread >= 2 && !answered))) switchOff();
          else if (unreadable) showOwn(row);
        });
      });
      return queue;
    }
    // The buttons are shown once the page knows whether the library can be
    // checked (so they do not flash on a page that will show links instead),
    // or after a short wait when that answer is slow or never comes.
    var revealed = false;
    function reveal() {
      if (revealed) return;
      revealed = true;
      rows.forEach(function (row) {
        var button = row.querySelector('[data-check]'), own = row.querySelector('[data-own-search]');
        if (button && !(own && !own.hidden)) button.hidden = false;
      });
      if (all && !allOff) all.hidden = false;
      // The buttons' room was held, unseen, from the first paint (site.css): nothing moves now.
      section.setAttribute('data-check-ready', '');
    }
    rows.forEach(function (row) {
      var button = row.querySelector('[data-check]');
      if (button) button.addEventListener('click', function () { if (!button.hidden) enqueue(row); });
    });
    if (all) {
      all.addEventListener('click', function () {
        if (all.hidden) return;
        var todo = rows.filter(function (row) {
          var state = row.getAttribute('data-state'), button = row.querySelector('[data-check]');
          return state !== 'waiting' && state !== 'checking' && !(button && button.hidden);
        });
        if (!todo.length) return;
        all.disabled = true;
        var done = 0, run = { stopped: false, misses: 0, skipped: 0 };
        if (progress) progress.textContent = 'Checking 1 of ' + todo.length + '…';
        todo.forEach(function (row) {
          enqueue(row, run).then(function () {
            done += 1;
            if (done === todo.length) all.disabled = false;
            if (!progress) return;
            // Every book gave way to its link meanwhile: no count of checks that were not made.
            if (allOff) { progress.textContent = ''; return; }
            var checked = done - run.skipped;
            if (done < todo.length) { if (!run.stopped) progress.textContent = 'Checking ' + (done + 1) + ' of ' + todo.length + '…'; return; }
            progress.textContent = (run.skipped ? 'Stopped after ' + checked + ' of ' + todo.length + ': the library’s catalog is not answering. Tap a book to check it later.'
              : 'Checked ' + todo.length + (todo.length === 1 ? ' book.' : ' books.'));
          });
        });
      });
    }
    // Asked once, with no cookie and no book. Anything but a plain "not
    // checkable" leaves the page as it is.
    win.Promise.resolve().then(function () {
      return win.fetch('/api/v2/libraries/check-status?libraryId=' + encodeURIComponent(libraryId), { method: 'GET', credentials: 'omit' });
    }).then(function (response) { return response && response.ok ? response.json() : null; })
      .then(function (status) { if (status && status.checkable === false) switchOff(); }, function () {})
      .then(reveal);
    win.setTimeout(reveal, REVEAL_MS);
    return true;
  }
  var sections = doc.querySelectorAll('[data-library-check]'), count = 0;
  for (var s = 0; s < sections.length; s += 1) if (setup(sections[s])) count += 1;
  return count;
}

/** The pages' /library-check.js: the function above, run once the page is read. */
export function libraryCheckScriptSource() {
  return '(function(){"use strict";\n' + installLibraryChecks.toString().replace(/^export /, '') + '\n'
    + 'if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { installLibraryChecks(window, document); });\n'
    + 'else installLibraryChecks(window, document);\n})();\n';
}
