// The library pages' search box script (/page-search.js). tools/seo/build-pages.mjs
// writes this function's source into that same-origin file (the pages' CSP
// allows no inline script but the Google tag's), so it is self-contained: no
// module-level references.
//
// The box is a plain GET form to /select/<slug> with one field, `find`
// (tools/seo/shelf-pages.mjs searchBox). With scripts on, this takes the
// typed text out of the request: on submit the reader goes to
// /select/<slug>#find=<text>. What follows "#" is never sent to a server, so
// the text reaches neither the request line nor the host's logs; the app
// reads it, runs the search and takes it out of the address
// (client/src/v2/pageSearch.ts). Without scripts the form sends ?find=<text>,
// and no Google tag runs either. The field is never called `q`: Google
// Analytics reads that name as a site search by default.
//
// Nothing is sent from this page and nothing is stored: no fetch, no event,
// no browser storage. An empty box (or only spaces) stays on the page with
// the form's hint.

/** @param {any} win @param {Document} doc */
export function installPageSearch(win, doc) {
  var MAX = 100;
  if (!doc || typeof doc.querySelectorAll !== 'function') return 0;
  var forms = doc.querySelectorAll('form[data-page-search]'), count = 0;
  for (var i = 0; i < forms.length; i += 1) if (setup(forms[i])) count += 1;
  return count;

  function setup(form) {
    var action = form.getAttribute('action') || '';
    var input = form.querySelector('input[name="find"]');
    var hint = form.querySelector('[data-page-search-hint]');
    // Only the address the page was built with; anything else is left to the plain form.
    if (!input || !/^\/select\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(action)) return false;
    // The hint below replaces the browser's own "fill in this field" bubble.
    form.noValidate = true;
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var text = String(input.value || '').replace(/\s+/g, ' ').replace(/^ | $/g, '');
      if (!text) {
        input.value = '';
        if (hint) hint.hidden = false;
        input.setAttribute('aria-invalid', 'true');
        input.focus();
        return;
      }
      if (hint) hint.hidden = true;
      input.removeAttribute('aria-invalid');
      // By character, never half of a pair.
      text = Array.from(text).slice(0, MAX).join('');
      win.location.assign(action + '#find=' + encodeURIComponent(text));
    });
    input.addEventListener('input', function () {
      if (hint && !hint.hidden && /\S/.test(input.value)) { hint.hidden = true; input.removeAttribute('aria-invalid'); }
    });
    return true;
  }
}

/** The pages' /page-search.js: the function above, run once the page is read. */
export function pageSearchScriptSource() {
  return '(function(){"use strict";\n' + installPageSearch.toString().replace(/^export /, '') + '\n'
    + 'if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { installPageSearch(window, document); });\n'
    + 'else installPageSearch(window, document);\n})();\n';
}
