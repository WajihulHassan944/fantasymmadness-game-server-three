/* FM INSTANT PLAY artwork. Decides which picture each fight card shows, and prepares new fighter photos by itself.
   The registry's own photos are never changed. A cutout made here is saved as a separate copy in the website's existing Cloudinary storage,
   with the same background removal the website already uses. Nobody's face, body, hands or gear is ever retouched, only cropped. */
const CLOUD = /^https:\/\/res\.cloudinary\.com\/[\w-]+\/image\/upload\/(?:v\d+\/)?([\w./-]+)\.(png|webp|jpe?g|avif)$/i;
const idOf = u => CLOUD.exec(String(u || '').trim())?.[1] || '';
const clear = u => /\.(png|webp)$/i.test(u);
const PHOTO_MIN = 400, POSTER_MIN = 640;

/* Bare knuckle: a picture may show gloves or wraps, so only pictures that were looked at are used on their own. Checked Dec 27, 2026.
   BARE shows bare hands or no hands at all. The rest of BK_OK have wrapped wrists and are cropped to head and shoulders. */
const BARE = new Set(['xvjyros0nmatd3d3kgpr', 'x2rubf056szzvgu2y3qy', 'lfbmwc1q4qkqvzfvfleg', 'z6tjtzicjw5q37hhac6q'].map(x => 'combat_fighters/' + x));
const BK_OK = new Set([...BARE, ...['jb0lef9gzrxejfvq7qxe', 'aey7s44smjll27jqt1nt', 'obol0nayjjo4jjbhg9x9', 'ohs9paimzb0b0ac2yhif'].map(x => 'combat_fighters/' + x), 'promotion_backgrounds/jwjgcircps9zmny652hz']);
const CHOICES = ['auto', 'cut', 'poster', 'drawn'];

/* d: { sport, ra, rb, rp } from the registry. known(url): what was found when that picture was checked, or undefined.
   Returns what the card shows: rp (a fight poster), or pa and pb (two cutouts), or nothing, which means the drawn artwork. */
function resolve(d, choice, known) {
  const none = { pa: '', pb: '', rp: '', wide: false, bk: false }; if (!d || choice === 'drawn') return { ...none, how: 'drawn', why: d ? 'You chose the drawn artwork.' : '' };
  const bk = d.sport === 'bareknuckle', photo = u => { const id = idOf(u); if (!id) return ''; const k = known(u); return k ? k.ok ? k.use || u : '' : clear(u) ? u : ''; };
  const pa = photo(d.ra), pb = photo(d.rb), k = idOf(d.rp) && known(d.rp), cuts = !!(pa && pb), seen = u => !bk || choice !== 'auto' || BK_OK.has(idOf(u));
  const poster = () => ({ ...none, rp: d.rp, wide: k.w > k.h, how: 'poster', why: '' }), pair = () => ({ ...none, pa, pb, bk: bk && !(BARE.has(idOf(d.ra)) && BARE.has(idOf(d.rb))), how: 'cut', why: '' });
  if (choice === 'poster') return k?.w ? poster() : { ...(cuts && !bk ? pair() : { ...none, how: 'drawn' }), why: d.rp ? 'The registry poster no longer loads.' : 'The registry has no poster for this fight.' };
  if (choice === 'cut') return cuts ? pair() : { ...none, how: 'drawn', why: 'The registry needs a clear photo of both fighters, at least 400 pixels each way.' };
  if (k?.ok && seen(d.rp)) return poster(); if (cuts && seen(d.ra) && seen(d.rb)) return pair();
  return { ...none, how: 'drawn', why: cuts ? 'New bare-knuckle photos. Look for gloves or wraps, then choose Fighter cutouts.' : 'A photo is missing or too small. Add clear photos of at least 400 pixels to the fighter library.' };
}

/* Share of see-through pixels in a small PNG, read without any extra library. */
function seeThrough(buf) {
  const zlib = require('zlib'); if (buf.slice(1, 4).toString() !== 'PNG') return 0; let p = 8, w, h, depth, type, pal = null; const data = [];
  while (p < buf.length) { const n = buf.readUInt32BE(p), t = buf.toString('ascii', p + 4, p + 8), b = buf.subarray(p + 8, p + 8 + n); if (t === 'IHDR') { w = b.readUInt32BE(0); h = b.readUInt32BE(4); depth = b[8]; type = b[9]; if (b[12]) return 0; } else if (t === 'tRNS') pal = Buffer.from(b); else if (t === 'IDAT') data.push(b); p += n + 12; }
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]; if (!ch || (type !== 3 && depth !== 8) || (type === 3 && !pal) || type === 0 || type === 2) return 0;
  const raw = zlib.inflateSync(Buffer.concat(data)), bpp = Math.max(1, ch * depth >> 3), row = Math.ceil(w * ch * depth / 8); let prev = Buffer.alloc(row), q = 0, clearN = 0;
  for (let y = 0; y < h; y++) {
    const f = raw[q++], cur = Buffer.from(raw.subarray(q, q + row)); q += row;
    for (let i = 0; i < row; i++) { const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0; let v = 0; if (f === 1) v = a; else if (f === 2) v = b; else if (f === 3) v = a + b >> 1; else if (f === 4) { const s = a + b - c, A = Math.abs(s - a), B = Math.abs(s - b), C = Math.abs(s - c); v = A <= B && A <= C ? a : B <= C ? b : c; } cur[i] = cur[i] + v & 255; }
    for (let x = 0; x < w; x++) { const al = type === 3 ? pal[cur[x * depth >> 3] >> 8 - depth - (x * depth & 7) & (1 << depth) - 1] ?? 255 : cur[x * ch + ch - 1]; if (al < 40) clearN++; } prev = cur;
  }
  return clearN / (w * h);
}

/* Looks at one picture. Free: its size, and for a photo whether the background is already clear. Only a photo that is large enough and still has
   a background is cut out, once, and the result is kept. Throws when the storage cannot be reached, so it is simply tried again later. */
async function prepare(url, kind, { fetch: get = fetch, upload, hash }) {
  const ask = async t => { const r = await get(t, { signal: AbortSignal.timeout(12000) }); if (r.status === 404 || r.status === 400) return null; if (!r.ok) throw new Error('storage answered ' + r.status); return r; };
  if (!idOf(url)) return { ok: false, why: 'gone' }; const r = await ask(url.replace('/upload/', '/upload/fl_getinfo/')), i = r && (await r.json()).input; if (!i?.width) return { ok: false, why: 'gone' };
  const out = { w: i.width, h: i.height }, small = Math.min(i.width, i.height) < (kind === 'poster' ? POSTER_MIN : PHOTO_MIN); if (small) return { ...out, ok: false, why: 'small' }; if (kind === 'poster') return { ...out, ok: true };
  const share = async u => { const s = await ask(u.replace('/upload/', '/upload/c_scale,w_48/f_png/').replace(/\.\w+$/, '.png')); return s ? seeThrough(Buffer.from(await s.arrayBuffer())) : 0; }, good = v => v > .04 && v < .93;
  if (clear(url) && good(await share(url))) return { ...out, ok: true }; if (!upload) return { ...out, ok: false, why: 'background' };
  const cut = url.replace('/upload/', '/upload/e_background_removal/f_png,q_auto:best,c_limit,w_900/').replace(/\.\w+$/, '.png'), use = await upload(cut, 'instant_play/cutouts/' + hash(url)); return good(await share(use)) ? { ...out, ok: true, use, cut: true } : { ...out, ok: false, why: 'cut' };
}
module.exports = { resolve, prepare, seeThrough, idOf, CHOICES, PHOTO_MIN, POSTER_MIN };
