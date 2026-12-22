/* One dropdown for the whole site (the "Port of loading" design).
   Every <select> (choose from a list) and every <input list="..."> (type, or choose) gets the same field, chevron and panel.
   Fields added later by script are picked up automatically. A custom source can be attached with KabaniDropdown.combo(input, source). */
(function () {
  if (window.KabaniDropdown) return;
  var CHEVRON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  var count = 0, current = null;   // only one panel is open at a time

  function el(tag, cls, text) { var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function fire(node, type) { node.dispatchEvent(new Event(type, { bubbles: true })); }

  /* The shared part: a wrapper around the control, a panel with a list, open and close, arrow keys. */
  function shell(control) {
    var wrap = el('div', 'dd'), panel = el('div', 'dd-panel'), ul = el('ul');
    control.parentNode.insertBefore(wrap, control); wrap.appendChild(control);
    panel.hidden = true; ul.id = 'dd-list-' + (++count); ul.setAttribute('role', 'listbox');
    panel.appendChild(ul); wrap.appendChild(panel);
    var s = { wrap: wrap, panel: panel, ul: ul, owner: null };   // owner: what carries aria-expanded
    s.isOpen = function () { return !panel.hidden; };
    s.close = function () {
      if (panel.hidden) return;
      panel.hidden = true; wrap.classList.remove('is-open', 'dd-up'); s.owner.setAttribute('aria-expanded', 'false');
      if (current === s) current = null;
    };
    s.open = function () {
      if (current && current !== s) current.close();
      current = s;
      var was = !panel.hidden;
      panel.hidden = false; wrap.classList.add('is-open'); s.owner.setAttribute('aria-expanded', 'true');
      if (!was) {   // open downwards and fit the list to the room there; upwards only when fewer than four rows would show
        var r = wrap.getBoundingClientRect(), h = window.visualViewport ? window.visualViewport.height : window.innerHeight;
        var below = h - r.bottom - 32, above = r.top - 100, up = below < 190 && above > below;
        wrap.classList.toggle('dd-up', up);
        ul.style.maxHeight = Math.max(150, Math.min(300, up ? above : below)) + 'px';
      }
    };
    s.reveal = function (node) { if (node) ul.scrollTop = node.offsetTop - (ul.clientHeight - node.offsetHeight) / 2; };   // scrolls the list, never the page
    s.options = function () { return [].slice.call(ul.querySelectorAll('.dd-opt')); };
    s.focusOption = function () {
      var bs = s.options(), sel = ul.querySelector('[aria-selected="true"]') || bs[0];
      if (sel) { sel.focus({ preventScroll: true }); s.reveal(sel); }
    };
    s.add = function (label, selected, tag, pick) {
      var li = el('li'); li.setAttribute('role', 'presentation');
      var b = el('button', 'dd-opt', label); b.type = 'button'; b.tabIndex = -1; b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', selected ? 'true' : 'false');
      if (tag) b.appendChild(el('span', 'dd-tag', tag));
      b.addEventListener('click', function (e) { e.preventDefault(); pick(); });
      li.appendChild(b); ul.appendChild(li);
    };
    s.hint = function (text) { var li = el('li', 'dd-hint', text); li.setAttribute('role', 'presentation'); ul.appendChild(li); };
    panel.addEventListener('mousedown', function (e) { e.preventDefault(); });   // clicking or scrolling the list keeps focus on the field
    wrap.addEventListener('focusout', function (e) { if (e.relatedTarget && !wrap.contains(e.relatedTarget)) s.close(); });
    return s;
  }

  /* Choose from a list: the <select> stays in the form (value, validation, events) and a button shows it. */
  function select(sel) {
    if (sel.dataset.dd || sel.multiple) return;
    sel.dataset.dd = '1';
    var s = shell(sel), btn = el('button', 'dd-btn'), value = el('span', 'dd-value'), typed = '', timer;
    btn.type = 'button'; value.id = 'dd-value-' + count; btn.appendChild(value); btn.insertAdjacentHTML('beforeend', CHEVRON);
    btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-controls', s.ul.id);
    s.wrap.insertBefore(btn, s.panel); s.owner = btn; sel.tabIndex = -1;

    var label = sel.labels && sel.labels[0], name = sel.getAttribute('aria-label') || '';
    if (label && !name) name = [].filter.call(label.childNodes, function (n) { return n !== s.wrap && !(n.contains && n.contains(sel)); }).map(function (n) { return n.textContent; }).join(' ').trim();
    if (label) label.addEventListener('click', function (e) { if (s.wrap.contains(e.target)) return; e.preventDefault(); btn.focus(); });

    function sync() {
      var o = sel.options[sel.selectedIndex], text = o ? o.textContent : '';
      value.textContent = text; value.classList.toggle('is-placeholder', !sel.value);
      btn.disabled = sel.disabled;
      btn.setAttribute('aria-label', (name ? name + ': ' : '') + text);
      if (sel.value) s.wrap.classList.remove('is-invalid');
      if (s.isOpen()) render();
    }
    function pick(i) {
      var changed = i !== sel.selectedIndex;
      sel.selectedIndex = i; s.close(); btn.focus();
      if (changed) { fire(sel, 'input'); fire(sel, 'change'); }
    }
    function render() {
      s.ul.textContent = '';
      [].forEach.call(sel.options, function (o, i) {
        if (o.value === '') return;   // the "Choose" line is the placeholder, not a choice
        s.add(o.textContent, i === sel.selectedIndex, '', function () { pick(i); });
      });
      if (!s.ul.children.length) s.hint('Nothing to choose yet');
    }
    function open() { render(); s.open(); s.focusOption(); }
    function jump(ch) {   // type to jump, as in a native list
      clearTimeout(timer); typed += ch.toLowerCase(); timer = setTimeout(function () { typed = ''; }, 700);
      var hit = s.options().filter(function (b) { return b.textContent.toLowerCase().indexOf(typed) === 0; })[0];
      if (hit) { hit.focus({ preventScroll: true }); s.reveal(hit); }
    }

    btn.addEventListener('click', function (e) { e.preventDefault(); if (s.isOpen()) s.close(); else open(); });
    btn.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(); }
      else if (e.key === 'Escape' && s.isOpen()) { e.preventDefault(); e.stopPropagation(); s.close(); }
      else if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); if (!s.isOpen()) open(); jump(e.key); }
    });
    s.ul.addEventListener('keydown', function (e) {
      var bs = s.options(), i = bs.indexOf(document.activeElement), to = null;
      if (e.key === 'ArrowDown') to = bs[i + 1]; else if (e.key === 'ArrowUp') to = bs[i - 1];
      else if (e.key === 'Home') to = bs[0]; else if (e.key === 'End') to = bs[bs.length - 1];
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); s.close(); btn.focus(); return; }
      else if (e.key === 'Tab') { btn.focus(); s.close(); return; }
      else { if (e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); jump(e.key); } return; }
      e.preventDefault(); if (to) { to.focus({ preventScroll: true }); to.scrollIntoView({ block: 'nearest' }); }
    });

    // Keep the button in step when a script changes the value, the options or the form.
    ['value', 'selectedIndex'].forEach(function (prop) {
      var d = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
      Object.defineProperty(sel, prop, { configurable: true, get: function () { return d.get.call(this); }, set: function (v) { d.set.call(this, v); sync(); } });
    });
    sel.addEventListener('change', sync);
    sel.addEventListener('invalid', function () { s.wrap.classList.add('is-invalid'); });
    new MutationObserver(sync).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    if (sel.form) sel.form.addEventListener('reset', function () { setTimeout(sync, 0); });
    sync();
  }

  /* Type, or choose from a list. source(typed) returns { items: [{ value, tag }], hint, empty }. */
  function combo(input, source) {
    if (input.dataset.dd) return;
    input.dataset.dd = '1';
    var s = shell(input), btn = el('button', 'dd-toggle'), quiet = false;
    btn.type = 'button'; btn.tabIndex = -1; btn.innerHTML = CHEVRON; btn.setAttribute('aria-label', 'Show the list');
    s.wrap.insertBefore(btn, s.panel); s.owner = input;
    input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'false'); input.setAttribute('aria-controls', s.ul.id);
    input.setAttribute('autocomplete', 'off');

    function pick(v) {
      quiet = true; input.value = v; s.close(); fire(input, 'input'); fire(input, 'change'); input.focus(); quiet = false;
    }
    function render(typed) {
      var res = source(typed || '');
      s.ul.textContent = '';
      if (res.hint) s.hint(res.hint);
      res.items.forEach(function (it) { s.add(it.value, it.value === input.value, it.tag, function () { pick(it.value); }); });
      if (!res.items.length) s.hint(res.empty || 'No match: keep your own entry');
    }
    function open(typed) { if (input.disabled || input.readOnly) return; render(typed); s.open(); if (!typed) s.reveal(s.ul.querySelector('[aria-selected="true"]')); }

    btn.addEventListener('click', function (e) { e.preventDefault(); if (s.isOpen()) s.close(); else open(''); });
    input.addEventListener('focus', function () { if (!quiet) open(''); });
    input.addEventListener('click', function () { if (!s.isOpen()) open(''); });
    input.addEventListener('input', function () { if (!quiet) open(input.value); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (!s.isOpen()) open(''); s.focusOption(); }
      else if (e.key === 'Escape' && s.isOpen()) { e.preventDefault(); s.close(); }
      else if (e.key === 'Enter' && s.isOpen()) {   // Enter completes what was typed instead of sending the form
        e.preventDefault();
        var q = input.value.trim().toLowerCase(), first = s.options()[0];
        if (q && first && first.firstChild.textContent.toLowerCase().indexOf(q) === 0) pick(first.firstChild.textContent); else s.close();
      }
    });
    s.ul.addEventListener('keydown', function (e) {
      var bs = s.options(), i = bs.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') { e.preventDefault(); if (bs[i + 1]) { bs[i + 1].focus({ preventScroll: true }); bs[i + 1].scrollIntoView({ block: 'nearest' }); } }
      else if (e.key === 'ArrowUp') { e.preventDefault(); if (i > 0) { bs[i - 1].focus({ preventScroll: true }); bs[i - 1].scrollIntoView({ block: 'nearest' }); } else { quiet = true; input.focus(); quiet = false; } }
      else if (e.key === 'Escape' || e.key === 'Tab') { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); } quiet = true; input.focus(); quiet = false; s.close(); }
    });
  }

  /* <input list="..."> : read the same <datalist>, but show it in our panel. Words that start with what was typed come first. */
  function listInput(input) {
    if (input.dataset.dd) return;
    var id = input.getAttribute('list'); if (!id) return;
    input.removeAttribute('list');   // switches the browser's own popup off
    combo(input, function (typed) {
      var list = document.getElementById(id), q = typed.trim().toLowerCase(), starts = [], contains = [];
      [].forEach.call(list ? list.querySelectorAll('option') : [], function (o) {
        var at = o.value.toLowerCase().indexOf(q);
        if (at === 0) starts.push({ value: o.value }); else if (at > 0) contains.push({ value: o.value });
      });
      return { items: starts.concat(contains) };
    });
  }

  function enhance(root) {
    if (root.matches && root.matches('select')) select(root);
    if (root.matches && root.matches('input[list]')) listInput(root);
    if (!root.querySelectorAll) return;
    [].forEach.call(root.querySelectorAll('select'), select);
    [].forEach.call(root.querySelectorAll('input[list]'), listInput);
  }

  document.addEventListener('click', function (e) { if (current && !current.wrap.contains(e.target)) current.close(); });
  window.KabaniDropdown = { combo: combo, enhance: enhance };
  enhance(document.body);
  new MutationObserver(function (changes) {
    changes.forEach(function (c) { [].forEach.call(c.addedNodes, function (n) { if (n.nodeType === 1) enhance(n); }); });
  }).observe(document.body, { childList: true, subtree: true });
})();
