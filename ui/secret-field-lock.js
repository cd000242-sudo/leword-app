/*
 * Secret field lock for the LEWORD API-key settings screen.
 *
 * A saved key is shown masked (input.type = 'password') and read-only. [보기] reveals it and makes it
 * editable; [가리기] masks and locks it again. An empty field stays open for typing, exactly as before.
 * Masking uses input.type only: the value is never replaced with bullet text, so the save path
 * always reads the real value.
 *
 * Browser: exposes window.LewordSecretLock and attaches the default fields once the DOM is ready.
 * Node (tests): module.exports with an explicit { document } option.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) {
    root.LewordSecretLock = api;
    api.start(root.document);
  }
})(typeof window !== 'undefined' ? window : undefined, function () {
  'use strict';

  var SHOW_LABEL = '보기';
  var HIDE_LABEL = '가리기';
  /** Key inputs of the API-key section (the extra HUB account rows attach themselves). */
  var FIELD_IDS = [
    'keywordNaverClientId',
    'keywordNaverClientSecret',
    'keywordNaverApiHubKeyId',
    'keywordNaverApiHubKey',
    'keywordYoutubeApiKey',
    'keywordNaverSearchAdAccessLicense',
    'keywordNaverSearchAdSecretKey',
    'keywordNaverSearchAdCustomerId',
  ];
  var BUTTON_STYLE = 'flex: 0 0 auto; padding: 6px 12px; background: rgba(255, 255, 255, 0.08); ' +
    'border: 1px solid rgba(255, 255, 255, 0.3); border-radius: 6px; color: rgba(255, 255, 255, 0.9); ' +
    'font-size: 12px; white-space: nowrap; cursor: pointer;';

  /** One entry per attached input: { input, button, wrapper, idleType }. */
  var entries = [];

  function hasValue(input) {
    return input.value != null && String(input.value).trim() !== '';
  }

  function findEntry(input) {
    for (var i = 0; i < entries.length; i += 1) {
      if (entries[i].input === input) return entries[i];
    }
    return null;
  }

  function showButton(entry, label, visible) {
    entry.button.textContent = label;
    entry.button.style.display = visible ? '' : 'none';
  }

  /** Saved value: masked, read-only, [보기] offered. */
  function lock(entry) {
    entry.input.type = 'password';
    entry.input.readOnly = true;
    showButton(entry, SHOW_LABEL, true);
  }

  /** [보기] pressed: visible and editable, [가리기] offered. */
  function reveal(entry) {
    entry.input.type = 'text';
    entry.input.readOnly = false;
    showButton(entry, HIDE_LABEL, true);
  }

  /** Nothing to protect yet: behaves like a plain input (its original type), no button. */
  function open(entry) {
    entry.input.type = entry.idleType;
    entry.input.readOnly = false;
    showButton(entry, SHOW_LABEL, false);
  }

  /** Lock when there is a value, stay open when empty. */
  function sync(entry) {
    if (hasValue(entry.input)) lock(entry);
    else open(entry);
  }

  function toggle(entry) {
    if (entry.input.readOnly) reveal(entry);
    else sync(entry);
  }

  /**
   * Wrap an input with its [보기] button. options.wrapperStyle adds sizing for the wrapper;
   * options.document is only needed outside a browser.
   */
  function attach(input, options) {
    if (!input) return null;
    var existing = findEntry(input);
    if (existing) return existing;
    var opts = options || {};
    var doc = opts.document || (typeof document !== 'undefined' ? document : null);
    if (!doc) return null;

    var wrapper = doc.createElement('div');
    wrapper.style.cssText = 'display: flex; align-items: stretch; gap: 6px; ' + (opts.wrapperStyle || 'width: 100%;');
    var button = doc.createElement('button');
    button.type = 'button';
    button.style.cssText = BUTTON_STYLE;
    if (input.parentNode) input.parentNode.insertBefore(wrapper, input);
    wrapper.appendChild(input);
    wrapper.appendChild(button);
    input.style.flex = '1 1 0%';
    input.style.minWidth = '0';

    var entry = { input: input, button: button, wrapper: wrapper, idleType: input.type || 'text' };
    button.addEventListener('click', function () { toggle(entry); });
    entries.push(entry);
    sync(entry);
    return entry;
  }

  /** Attach every default key field that exists in the document. Returns how many were attached. */
  function attachDefaults(doc) {
    var d = doc || (typeof document !== 'undefined' ? document : null);
    if (!d) return 0;
    var count = 0;
    FIELD_IDS.forEach(function (id) {
      var el = d.getElementById(id);
      if (el && attach(el, { document: d })) count += 1;
    });
    return count;
  }

  /** Re-evaluate every attached input after code filled values; forget inputs that left the page. */
  function syncAll() {
    entries = entries.filter(function (entry) { return entry.input.isConnected !== false; });
    entries.forEach(sync);
  }

  /** Lock the given inputs again (values stay); inputs without a value stay open. */
  function lockFilled(inputs) {
    (inputs || []).forEach(function (input) {
      var entry = input ? findEntry(input) : null;
      if (entry) sync(entry);
    });
  }

  function isLocked(input) {
    return !!findEntry(input) && input.readOnly === true;
  }

  /** Attach the default fields as soon as the DOM exists. */
  function start(doc) {
    if (!doc) return;
    var run = function () { attachDefaults(doc); };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', run);
    else run();
  }

  return {
    SHOW_LABEL: SHOW_LABEL,
    HIDE_LABEL: HIDE_LABEL,
    FIELD_IDS: FIELD_IDS,
    attach: attach,
    attachDefaults: attachDefaults,
    syncAll: syncAll,
    lockFilled: lockFilled,
    isLocked: isLocked,
    start: start,
  };
});
