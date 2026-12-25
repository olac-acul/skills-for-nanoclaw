import vm from 'node:vm';

import { describe, expect, it } from 'vitest';

import { APP_JS, APP_CSS, INDEX_HTML, UI_CSP } from './ui.js';

/**
 * The browser script is one big template string. A character that means something inside a template (a
 * backslash escape, a `${`) silently changes the script the browser receives, and nothing else in the suite
 * would notice. Compiling it (without running it) catches a broken script.
 */
describe('the served browser script', () => {
  it('is syntactically valid JavaScript', () => {
    expect(() => new vm.Script(APP_JS, { filename: 'app.js' })).not.toThrow();
  });

  it('has no inline script or style in the page, which the content security policy would block', () => {
    expect(INDEX_HTML).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    expect(INDEX_HTML).not.toMatch(/\sstyle=/i);
    expect(INDEX_HTML).not.toMatch(/\son[a-z]+=/i);
  });

  it('does not use the DOM sinks the review ruled out', () => {
    for (const sink of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function(']) {
      // The sentence in the header comment that mentions innerHTML as forbidden is not a use.
      const uses = APP_JS.split('\n').filter((line) => line.includes(sink) && !/^\s*(\/\/|\*)/.test(line));
      expect(uses, sink).toEqual([]);
    }
  });

  it('keeps the stylesheet free of remote references', () => {
    expect(APP_CSS).not.toMatch(/url\(\s*['"]?https?:/i);
    expect(APP_CSS).not.toMatch(/@import/i);
  });

  it('lays tables out as cards on a phone and labels each cell', () => {
    expect(APP_CSS).toMatch(/@media \(max-width: 640px\)/);
    expect(APP_CSS).toContain('attr(data-label)');
    expect(APP_JS.match(/class: 'stack'/g)?.length).toBeGreaterThanOrEqual(3);
    expect(APP_JS).toContain("'data-label': label");
  });

  it('offers the image choice for an endpoint and for ChatGPT, and sends it', () => {
    expect(APP_JS).toContain('imagesDetected');
    expect(APP_JS.match(/images: images\.checked/g)?.length).toBeGreaterThanOrEqual(2);
    expect(APP_JS).toContain('m.images === true');
  });

  it('has a phone app page with the token shown once in a dialog', () => {
    expect(APP_JS).toContain('viewPhone');
    expect(APP_JS).toContain('phone: viewPhone');
    expect(APP_JS).toContain("api('POST', '/phone/token'");
    expect(APP_JS).toContain("api('POST', '/phone/enabled'");
    expect(APP_JS).toContain('T.phone.tokenTitle');
    expect(APP_JS).toContain("api('POST', '/phone/pairing'");
    expect(APP_JS).toContain("api('DELETE', '/phone/pairing'");
  });

  it('keeps a key or token shown once open until it is marked as stored: no Esc, focus on the box, guide in a new tab', () => {
    expect(APP_JS).toContain('d.oncancel = secret ? function (e) { e.preventDefault(); } : null;');
    expect(APP_JS).toContain(
      'd.onclose = secret ? function () { if (!secret.done()) { d.showModal(); focusSecret(); } } : null;',
    );
    expect(APP_JS.match(/\{ focus: saved, done: function \(\) \{ return saved\.checked; \} \}/g)?.length).toBe(2);
    const keyDialog = APP_JS.slice(
      APP_JS.indexOf('function showKey('),
      APP_JS.indexOf('function load()', APP_JS.indexOf('function showKey(')),
    );
    expect(keyDialog).not.toMatch(/\bguide\(/);
  });

  it('draws the pairing QR code on a canvas from rows of 0 and 1, never from markup', () => {
    expect(APP_JS).toContain("getContext('2d')");
    expect(APP_JS).toContain('fillRect');
  });

  it("confirms what deletes, restarts or cuts off in one dialog of its own, never the browser's", () => {
    expect(APP_JS).not.toContain('window.confirm');
    expect(APP_JS).not.toContain('Click again');
    for (const kind of ['deleteTitle', 'restartTitle', 'offTitle', 'removeTitle', 'tokenTitle', 'applyTitle'])
      expect(APP_JS, kind).toContain('T.confirm.' + kind);
    // Every password confirmation says what it is for.
    expect(APP_JS).not.toMatch(/ensureReauth\(\)/);
  });

  it('shows the error code and request id, and offers Try again when NanoClaw does not answer', () => {
    expect(APP_JS).toContain('err.requestId = e.request_id');
    expect(APP_JS).toContain("guideTab('troubleshooting', T.errorMeaning)");
    expect(APP_JS).toContain("err.code = 'network'");
    expect(APP_JS).toContain('state.retry = setTimeout(start, 5000)');
    expect(APP_JS).toContain("res.headers.get('retry-after')");
  });

  it('keeps the guide inside a phone screen and its tables wrapping', () => {
    expect(APP_CSS).toContain('.guide-wrap { grid-template-columns: minmax(0, 1fr); }');
    expect(APP_CSS).toContain('.guide td, .guide th { white-space: normal; }');
  });

  it('lets a phone save the page to its home screen', () => {
    expect(INDEX_HTML).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(INDEX_HTML).toContain('rel="apple-touch-icon"');
    expect(INDEX_HTML).toContain('viewport-fit=cover');
    expect(UI_CSP).toContain("manifest-src 'self'");
  });
});
