import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderMarkdown } from '../src/client/markdown.js';

function fakeDom() {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  class Node {
    constructor(tag) { this.tag = tag; this.attrs = {}; this.children = []; }
    set className(v) { this.attrs.class = v; }
    setAttribute(k, v) { this.attrs[k] = v; }
    append(...items) { this.children.push(...items); }
    html() {
      const inner = this.children.map((c) => (typeof c === 'string' ? c : c.html())).join('');
      if (!this.tag) return inner;
      const attrs = Object.entries(this.attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
      if (this.tag === 'hr' || this.tag === 'br') return `<${this.tag}${attrs}>`;
      return `<${this.tag}${attrs}>${inner}</${this.tag}>`;
    }
  }
  return {
    createDocumentFragment: () => new Node(null),
    createElement: (tag) => new Node(tag),
    createTextNode: (text) => esc(text),
  };
}

const toHtml = (md) => renderMarkdown(md, fakeDom()).html();

test('renders headings, bold, italic, code, lists, quotes, rules, and tables', () => {
  const md = [
    '### Blood vs. Rust',
    '',
    '**Blood** is a *new* language (`blood check`), while `snake_case_name` stays literal.',
    '',
    '| Area | Rust | Blood |',
    '| --- | --- | --- |',
    '| **Maturity** | Production | Pre-alpha ([site](https://example.com/a)) |',
    '',
    '- Item one',
    '- Item two',
    '',
    '> Quote line',
    '',
    '---',
    '',
    '```js',
    'const x = 1 < 2;',
    '```',
  ].join('\n');

  const html = toHtml(md);
  assert.match(html, /<h5 class="md-h">Blood vs\. Rust<\/h5>/);
  assert.match(html, /<strong>Blood<\/strong>/);
  assert.match(html, /<em>new<\/em>/);
  assert.match(html, /<code>blood check<\/code>/);
  assert.match(html, /snake_case_name/);
  assert.doesNotMatch(html, /<em>case<\/em>/);
  assert.match(html, /<div class="md-table" tabindex="0" role="region" aria-label="Table"><table><thead><tr><th scope="col">Area<\/th>/);
  assert.match(html, /<tbody><tr><th scope="row"><strong>Maturity<\/strong><\/th><td>Production<\/td>/);
  assert.match(html, /<a href="https:\/\/example\.com\/a" target="_blank" rel="noopener noreferrer">site<\/a>/);
  assert.match(html, /<ul><li>Item one<\/li><li>Item two<\/li><\/ul>/);
  assert.match(html, /<blockquote><p>Quote line<\/p><\/blockquote>/);
  assert.match(html, /<hr>/);
  assert.match(html, /<pre><code>const x = 1 &lt; 2;<\/code><\/pre>/);
});

test('neutralizes unsafe HTML and non-http links', () => {
  const html = toHtml('<script>alert(1)</script> [bad](javascript:alert(1)) [local](file:///etc/passwd)');
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /javascript:/);
  assert.doesNotMatch(html, /href="file:/);
  assert.match(html, /<code>bad<\/code>/);
  assert.match(html, /<code>local<\/code>/);
});
