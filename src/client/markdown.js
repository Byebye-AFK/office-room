// Safe, dependency-free Markdown -> DOM renderer for agent chat messages.
// Builds elements via createElement/createTextNode (never innerHTML) and only
// creates clickable links for http(s) URLs.

const safeHttpUrl = (raw) => {
  try {
    const u = new URL(String(raw).trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
};

const isRule = (line) => /^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line);
const isHeading = (line) => /^\s*(#{1,6})\s+(.+)$/.exec(line);
const isFence = (line) => /^\s*```(.*)$/.exec(line);
const isQuote = (line) => /^\s*>\s?(.*)$/.exec(line);
const isUl = (line) => /^\s*[-*+]\s+(.+)$/.exec(line);
const isOl = (line) => /^\s*\d+\.\s+(.+)$/.exec(line);

const splitCells = (line) => {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((c) => c.trim());
};

const isTableSep = (line) => {
  if (!line || !line.includes('|')) return false;
  const cells = splitCells(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
};

const isBlockStart = (lines, i) => {
  const line = lines[i];
  if (!line.trim()) return true;
  if (isFence(line) || isRule(line) || isHeading(line) || isQuote(line) || isUl(line) || isOl(line)) return true;
  return line.includes('|') && isTableSep(lines[i + 1]);
};

function makeEl(doc, tag, attrs = {}, ...children) {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === 'className') node.className = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) {
    if (c == null || c === false) continue;
    node.append(typeof c === 'string' ? doc.createTextNode(c) : c);
  }
  return node;
}

/** Parses inline Markdown tokens into DOM nodes without HTML injection. */
function renderInline(text, doc) {
  const out = [];
  let rest = String(text ?? '');
  const patterns = [
    { kind: 'code', re: /`([^`\n]+)`/ },
    { kind: 'link', re: /\[([^\]\n]+)\]\(([^)\s]+)\)/ },
    { kind: 'bold', re: /\*\*([^*\n]+)\*\*|__([^_\n]+)__/ },
    { kind: 'del', re: /~~([^~\n]+)~~/ },
    { kind: 'italic', re: /(?:^|[^\w*])\*([^*\n]+)\*/ },
    { kind: 'url', re: /https?:\/\/[^\s<>"')\]]+/ },
  ];

  while (rest) {
    let best = null;
    for (const p of patterns) {
      const m = p.re.exec(rest);
      if (!m) continue;
      // For italic match that consumed one leading boundary char, adjust index.
      const offset = p.kind === 'italic' && !m[0].startsWith('*') ? 1 : 0;
      const index = m.index + offset;
      if (!best || index < best.index) best = { kind: p.kind, match: m, index, len: m[0].length - offset };
    }
    if (!best) { out.push(doc.createTextNode(rest)); break; }
    if (best.index > 0) out.push(doc.createTextNode(rest.slice(0, best.index)));

    const m = best.match;
    if (best.kind === 'code') {
      out.push(makeEl(doc, 'code', {}, m[1]));
    } else if (best.kind === 'link') {
      const href = safeHttpUrl(m[2]);
      if (href) out.push(makeEl(doc, 'a', { href, target: '_blank', rel: 'noopener noreferrer' }, ...renderInline(m[1], doc)));
      else out.push(makeEl(doc, 'code', {}, m[1]));
    } else if (best.kind === 'url') {
      const href = safeHttpUrl(m[0]);
      if (href) out.push(makeEl(doc, 'a', { href, target: '_blank', rel: 'noopener noreferrer' }, m[0]));
      else out.push(doc.createTextNode(m[0]));
    } else if (best.kind === 'bold') {
      out.push(makeEl(doc, 'strong', {}, ...renderInline(m[1] ?? m[2], doc)));
    } else if (best.kind === 'del') {
      out.push(makeEl(doc, 'del', {}, ...renderInline(m[1], doc)));
    } else if (best.kind === 'italic') {
      out.push(makeEl(doc, 'em', {}, ...renderInline(m[1], doc)));
    }
    rest = rest.slice(best.index + best.len);
  }
  return out;
}

/** Renders Markdown text into a DocumentFragment of semantic, safe DOM nodes. */
export function renderMarkdown(text, doc = document) {
  const frag = doc.createDocumentFragment();
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const fence = isFence(line);
    if (fence) {
      i++;
      const code = [];
      while (i < lines.length && !isFence(lines[i])) code.push(lines[i++]);
      if (i < lines.length) i++;
      frag.append(makeEl(doc, 'pre', {}, makeEl(doc, 'code', {}, code.join('\n'))));
      continue;
    }

    if (isRule(line)) {
      frag.append(makeEl(doc, 'hr'));
      i++;
      continue;
    }

    const heading = isHeading(line);
    if (heading) {
      const level = Math.min(4, heading[1].length);
      frag.append(makeEl(doc, `h${level + 2}`, { className: 'md-h' }, ...renderInline(heading[2].trim(), doc)));
      i++;
      continue;
    }

    if (line.includes('|') && isTableSep(lines[i + 1])) {
      const headers = splitCells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitCells(lines[i++]));
      const thead = makeEl(doc, 'thead', {}, makeEl(doc, 'tr', {}, ...headers.map((h) => makeEl(doc, 'th', { scope: 'col' }, ...renderInline(h, doc)))));
      const tbody = makeEl(doc, 'tbody', {}, ...rows.map((r) => makeEl(doc, 'tr', {}, ...headers.map((_, idx) => makeEl(doc, idx === 0 ? 'th' : 'td', idx === 0 ? { scope: 'row' } : {}, ...renderInline(r[idx] ?? '', doc))))));
      frag.append(makeEl(doc, 'div', { className: 'md-table', tabindex: '0', role: 'region', 'aria-label': 'Table' }, makeEl(doc, 'table', {}, thead, tbody)));
      continue;
    }

    if (isQuote(line)) {
      const quoteLines = [];
      while (i < lines.length) {
        const q = isQuote(lines[i]);
        if (!q) break;
        quoteLines.push(q[1]);
        i++;
      }
      frag.append(makeEl(doc, 'blockquote', {}, renderMarkdown(quoteLines.join('\n'), doc)));
      continue;
    }

    if (isUl(line) || isOl(line)) {
      const ordered = Boolean(isOl(line));
      const list = makeEl(doc, ordered ? 'ol' : 'ul');
      while (i < lines.length) {
        const item = ordered ? isOl(lines[i]) : isUl(lines[i]);
        if (!item) break;
        list.append(makeEl(doc, 'li', {}, ...renderInline(item[1], doc)));
        i++;
      }
      frag.append(list);
      continue;
    }

    const para = [line];
    i++;
    while (i < lines.length && !isBlockStart(lines, i)) para.push(lines[i++]);
    const p = makeEl(doc, 'p');
    para.forEach((part, idx) => {
      if (idx > 0) p.append(makeEl(doc, 'br'));
      p.append(...renderInline(part, doc));
    });
    frag.append(p);
  }

  return frag;
}
