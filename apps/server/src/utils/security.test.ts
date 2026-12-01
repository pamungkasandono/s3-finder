import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTrustProxy,
  isSafeInlineContentType,
  buildContentDisposition,
  getProxyResponseHeaders,
} from './security.js';

describe('parseTrustProxy', () => {
  it('defaults to false for empty or falsy values', () => {
    assert.equal(parseTrustProxy(undefined), false);
    assert.equal(parseTrustProxy(''), false);
    assert.equal(parseTrustProxy('   '), false);
    assert.equal(parseTrustProxy('false'), false);
    assert.equal(parseTrustProxy('FALSE'), false);
    assert.equal(parseTrustProxy('0'), false);
  });

  it('parses true, hop counts, and named/CIDR values', () => {
    assert.equal(parseTrustProxy('true'), true);
    assert.equal(parseTrustProxy('TRUE'), true);
    assert.equal(parseTrustProxy('1'), 1);
    assert.equal(parseTrustProxy('2'), 2);
    assert.equal(parseTrustProxy('loopback'), 'loopback');
    assert.equal(parseTrustProxy('10.0.0.0/8'), '10.0.0.0/8');
  });
});

describe('isSafeInlineContentType', () => {
  it('allows safe raster images, audio, video, pdf, and plain text', () => {
    for (const mime of [
      'image/png',
      'image/jpeg',
      'image/gif',
      'image/webp',
      'image/avif',
      'application/pdf',
      'text/plain',
      'text/plain; charset=utf-8',
      'video/mp4',
      'audio/mpeg',
    ]) {
      assert.equal(isSafeInlineContentType(mime), true, `expected ${mime} to be allowed inline`);
    }
  });

  it('blocks active or unknown MIME types from inline rendering', () => {
    for (const mime of [
      undefined,
      '',
      'application/octet-stream',
      'text/html',
      'text/html; charset=utf-8',
      'application/xhtml+xml',
      'image/svg+xml',
      'text/xml',
      'application/xml',
      'application/javascript',
      'text/javascript',
    ]) {
      assert.equal(isSafeInlineContentType(mime), false, `expected ${mime} to be blocked from inline`);
    }
  });
});

describe('getProxyResponseHeaders', () => {
  it('forces attachment and sandbox CSP for HTML and SVG', () => {
    const htmlHeaders = getProxyResponseHeaders('docs/report.html', 'text/html; charset=utf-8');
    assert.match(htmlHeaders['Content-Disposition'], /^attachment;/);
    assert.equal(htmlHeaders['X-Content-Type-Options'], 'nosniff');
    assert.equal(htmlHeaders['Cache-Control'], 'private, no-store');
    assert.equal(htmlHeaders['Content-Security-Policy'], "default-src 'none'; sandbox");

    const svgHeaders = getProxyResponseHeaders('icons/logo.svg', 'image/svg+xml');
    assert.match(svgHeaders['Content-Disposition'], /^attachment;/);
    assert.equal(svgHeaders['Content-Security-Policy'], "default-src 'none'; sandbox");
  });

  it('serves PDF inline with PDF-compatible CSP unless download is forced', () => {
    const inlinePdf = getProxyResponseHeaders('docs/manual.pdf', 'application/pdf', false);
    assert.match(inlinePdf['Content-Disposition'], /^inline;/);
    assert.equal(
      inlinePdf['Content-Security-Policy'],
      "default-src 'none'; object-src 'self'; frame-ancestors 'self'"
    );

    const downloadPdf = getProxyResponseHeaders('docs/manual.pdf', 'application/pdf', true);
    assert.match(downloadPdf['Content-Disposition'], /^attachment;/);
    assert.equal(downloadPdf['Content-Security-Policy'], "default-src 'none'; sandbox");
  });

  it('sanitizes special characters and unicode in filenames', () => {
    const cd = buildContentDisposition('attachment', 'folder/bad"name\n;test café.txt');
    assert.match(cd, /^attachment; filename="bad_name__test caf_\.txt"; filename\*=UTF-8''/);
  });
});
