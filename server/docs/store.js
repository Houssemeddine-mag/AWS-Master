import fs from 'node:fs';
import path from 'node:path';

const STOP = new Set('a an and are as at be by for from has have in is it its of on or that the this to was were will with you your how what when where why'.split(' '));

export function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, ' ')
    .split(/\s+/)
    .filter(word => word.length > 2 && !STOP.has(word));
}

export function chunkText(text, size = 1600, overlap = 200) {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  const chunks = [];
  let i = 0;
  while (i < words.length) {
    const part = words.slice(i, i + size).join(' ');
    if (part) chunks.push(part);
    if (i + size >= words.length) break;
    i += size - overlap;
  }
  return chunks;
}

export class DocStore {
  constructor(dir) {
    this.file = path.join(dir, 'index.json');
    this.docs = [];
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.file)) {
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (Array.isArray(parsed.docs)) this.docs = parsed.docs;
      }
    } catch {
      this.docs = [];
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify({ version: 1, docs: this.docs }, null, 2));
  }

  upsert(url, title, text, fetchedAt = new Date().toISOString()) {
    this.docs = this.docs.filter(doc => doc.url !== url);
    for (const [index, chunk] of chunkText(text).entries()) {
      this.docs.push({
        id: `${url}#${index}`,
        url,
        title: title || url,
        chunk: index,
        text: chunk
      });
    }
    this.docs.push({ id: `${url}#meta`, url, title: title || url, meta: true, fetchedAt });
  }

  search(query, topK = 5) {
    const terms = tokenize(query);
    if (!terms.length || !this.docs.length) return [];

    const chunks = this.docs.filter(doc => !doc.meta);
    const df = new Map();
    for (const term of new Set(terms)) {
      let count = 0;
      for (const doc of chunks) {
        if (tokenize(doc.text).includes(term)) count++;
      }
      df.set(term, count);
    }

    const scored = [];
    for (const doc of chunks) {
      const tokens = tokenize(doc.text);
      if (!tokens.length) continue;
      let score = 0;
      for (const term of new Set(terms)) {
        const tf = tokens.filter(t => t === term).length / tokens.length;
        const idf = Math.log(1 + chunks.length / (1 + (df.get(term) || 0)));
        score += tf * idf;
      }
      if (score > 0) scored.push({ doc, score });
    }

    scored.sort((a, b) => b.score - a.score);

    const seen = new Set();
    const results = [];
    for (const { doc, score } of scored) {
      if (seen.has(doc.url)) continue;
      seen.add(doc.url);
      results.push({
        url: doc.url,
        title: doc.title,
        score: Number(score.toFixed(4)),
        snippet: doc.text.slice(0, 260)
      });
      if (results.length >= topK) break;
    }
    return results;
  }

  stats() {
    return {
      chunks: this.docs.filter(d => !d.meta).length,
      urls: new Set(this.docs.map(d => d.url)).size
    };
  }
}
