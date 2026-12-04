'use strict';
// Test-only in-memory MongoDB stand-in (only the operators the outreach system uses).
// Named *.test.helper.js so growth-worker-service/prepare.cjs never bundles it.
const get = (o, path) => path.split('.').reduce((v, k) => (v == null ? undefined : v[k]), o);
function setPath(o, path, val) { const ks = path.split('.'); let t = o; for (const k of ks.slice(0, -1)) t = t[k] ??= {}; t[ks.at(-1)] = val; }
function matchVal(v, cond) {
  if (cond && typeof cond === 'object' && !Array.isArray(cond) && Object.keys(cond).some((k) => k.startsWith('$'))) {
    return Object.entries(cond).every(([op, c]) => {
      if (op === '$in') return c.some((x) => (x === null ? v == null : v === x));
      if (op === '$ne') return c === null ? v != null : v !== c;
      if (op === '$lt') return v != null && v < c; if (op === '$lte') return v != null && v <= c;
      if (op === '$gt') return v != null && v > c; if (op === '$gte') return v != null && v >= c;
      if (op === '$exists') return (v !== undefined) === c;
      throw Error('op ' + op);
    });
  }
  return cond === null ? v == null : v === cond;
}
const matches = (doc, f = {}) => Object.entries(f).every(([k, c]) => (k === '$or' ? c.some((s) => matches(doc, s)) : matchVal(get(doc, k), c)));
function collection(name) {
  const docs = []; const uniques = [];
  const dup = (d, skip) => uniques.some((k) => docs.some((x) => x !== skip && x[k] !== undefined && x[k] === d[k]));
  const apply = (d, u, inserting) => {
    for (const [k, v] of Object.entries(u.$set || {})) setPath(d, k, v);
    if (inserting) for (const [k, v] of Object.entries(u.$setOnInsert || {})) setPath(d, k, v);
    for (const [k, v] of Object.entries(u.$inc || {})) setPath(d, k, (get(d, k) || 0) + v);
  };
  const upsertDoc = (f, u) => { const d = {}; for (const [k, v] of Object.entries(f)) if (!k.startsWith('$') && (v === null || typeof v !== 'object')) setPath(d, k, v); apply(d, u, true); if (d._id === undefined) d._id = `${name}-${docs.length + 1}`; if (dup(d) || docs.some((x) => x._id === d._id)) { const e = Error('dup'); e.code = 11000; throw e; } docs.push(d); return d; };
  const cursor = (list) => ({ sort(s) { const [[k, dir]] = Object.entries(s); list.sort((a, b) => ((get(a, k) ?? '') > (get(b, k) ?? '') ? dir : (get(a, k) ?? '') < (get(b, k) ?? '') ? -dir : 0)); return this; }, limit(n) { list = list.slice(0, n); return this; }, async toArray() { return list.map((d) => structuredClone(d)); } });
  return {
    docs,
    async createIndex(key, opt) { if (opt?.unique) uniques.push(Object.keys(key)[0]); },
    async insertOne(d) { const c = structuredClone(d); if (c._id === undefined) c._id = `${name}-${docs.length + 1}`; if (dup(c)) { const e = Error('dup'); e.code = 11000; throw e; } docs.push(c); return { insertedId: c._id }; },
    async findOne(f) { const d = docs.find((x) => matches(x, f)); return d ? structuredClone(d) : null; },
    find(f) { return cursor(docs.filter((x) => matches(x, f))); },
    async countDocuments(f) { return docs.filter((x) => matches(x, f)).length; },
    async updateOne(f, u, o = {}) { const d = docs.find((x) => matches(x, f)); if (d) { apply(d, u, false); return { matchedCount: 1, modifiedCount: 1, upsertedCount: 0 }; } if (o.upsert) { upsertDoc(f, u); return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 }; } return { matchedCount: 0, modifiedCount: 0, upsertedCount: 0 }; },
    async updateMany(f, u) { const list = docs.filter((x) => matches(x, f)); list.forEach((d) => apply(d, u, false)); return { modifiedCount: list.length }; },
    async findOneAndUpdate(f, u, o = {}) { let d = docs.find((x) => matches(x, f)); if (d) apply(d, u, false); else if (o.upsert) d = upsertDoc(f, u); else return null; return structuredClone(d); },
  };
}
function memDb() { const cols = new Map(); return { cols, collection: (n) => { if (!cols.has(n)) cols.set(n, collection(n)); return cols.get(n); } }; }

module.exports = { memDb };
