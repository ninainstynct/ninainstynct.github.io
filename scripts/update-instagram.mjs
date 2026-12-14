// Holt Ninas Instagram-Zahlen über die offizielle "Instagram API with Instagram Login"
// und schreibt sie in data.json. Der Token kommt aus dem GitHub-Secret IG_TOKEN
// und wird nirgends gespeichert oder ausgegeben.
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const T = process.env.IG_TOKEN;
if (!T) { console.error('IG_TOKEN fehlt'); process.exit(1); }
// Zwei mögliche Token-Arten: Systemnutzer-Token aus Metas Business-Portfolio
// (graph.facebook.com, braucht die Instagram-Konto-ID) oder Instagram-Login-Token (graph.instagram.com).
let API = 'https://graph.facebook.com/v23.0';
let ME = process.env.IG_USER_ID || '';

async function get(path, params = {}) {
  const u = new URL(API + path);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  u.searchParams.set('access_token', T);
  const r = await fetch(u);
  const j = await r.json();
  if (!r.ok || j.error) throw new Error(`${path}: ${j.error?.message || r.status}`);
  return j;
}
const safe = async (f) => { try { return await f(); } catch (e) { console.warn('Übersprungen:', e.message); return null; } };

if (!ME) {
  // Instagram-Konto-ID aus dem Token selbst herauslesen
  const dbg = await safe(() => get('/debug_token', { input_token: T }));
  const sc = dbg?.data?.granular_scopes || [];
  console.log('Token-Typ:', dbg?.data?.type, '| Rechte:', JSON.stringify(sc));
  ME = (sc.find(s => s.scope === 'instagram_manage_insights' && s.target_ids) || sc.find(s => s.scope === 'instagram_basic' && s.target_ids))?.target_ids?.[0] || '';
}
if (!ME) {
  for (const path of ['/me/assigned_instagram_accounts']) {
    const j = await safe(() => get(path, { fields: 'id,username' }));
    const hit = j?.data?.find?.(x => x.username) || j?.data?.[0];
    if (hit?.id && !ME) ME = hit.id;
  }
}
if (!ME) { API = 'https://graph.instagram.com/v23.0'; ME = 'me'; }
console.log('Verwende', API.includes('instagram') ? 'Instagram-Login' : 'Systemnutzer-Token');

const data = JSON.parse(await readFile('data.json', 'utf8'));
const prev = JSON.parse(JSON.stringify(data)); // letzter guter Stand, falls Meta heute Lücken liefert
const me = await get('/' + ME, { fields: 'username,name,biography,website,followers_count,media_count' });
data.instagram.username = me.username;
data.instagram.followers = me.followers_count;
data.instagram.name = me.name ?? null;
data.instagram.bio = me.biography ?? null;
data.instagram.website = me.website ?? null;
data.instagram.posts = me.media_count ?? null;

// Summen der letzten 30 Tage
const until = Math.floor(Date.now() / 1000), since = until - 29 * 86400;
const total = async (metric) => {
  const j = await get('/' + ME + '/insights', { metric, period: 'day', metric_type: 'total_value', since, until });
  return j.data?.[0]?.total_value?.value ?? null;
};
data.instagram.reach30 = await safe(() => total('reach'));
data.instagram.views30 = await safe(() => total('views'));
data.instagram.engaged30 = await safe(() => total('accounts_engaged'));

// Zielgruppe (Instagram liefert sie erst ab 100 Followern)
const demo = async (breakdown) => {
  const j = await get('/' + ME + '/insights', { metric: 'follower_demographics', period: 'lifetime', metric_type: 'total_value', breakdown });
  const res = j.data?.[0]?.total_value?.breakdowns?.[0]?.results || [];
  const rows = res.map(r => [r.dimension_values[0], r.value]);
  const sum = rows.reduce((a, r) => a + r[1], 0) || 1;
  return rows.map(([k, v]) => [k, Math.round(v / sum * 1000) / 10]).sort((a, b) => b[1] - a[1]);
};
const g = await safe(() => demo('gender')); if (g) data.gender = g;
const a = await safe(() => demo('age')); if (a) data.age = a.sort((x, y) => x[0].localeCompare(y[0]));
const c = await safe(() => demo('country')); if (c) data.countries = c.slice(0, 5);
const ci = await safe(() => demo('city')); if (ci) data.cities = ci.slice(0, 5);


// Ausgewählte Beispiel-Beiträge (Links in content.json) mit aktuellen Zahlen
const pick = JSON.parse(await readFile('content.json', 'utf8').catch(() => '{}'));
const code = u => String(u || '').match(/(?:\/(?:p|reel|reels|tv)\/)?([A-Za-z0-9_-]{5,})\/?(?:\?.*)?$/)?.[1];
const wanted = [...(pick.reels || []).map(u => ['reel', code(u)]), ...(pick.posts || []).map(u => ['post', code(u)])].filter(x => x[1]);
if (wanted.length) {
  const F = 'id,shortcode,permalink,media_type,media_product_type,thumbnail_url,media_url,like_count,comments_count,timestamp';
  const found = {};
  let next = null, pages = 0;
  do {
    const j = await safe(() => next ? fetch(next).then(r => r.json()) : get('/' + ME + '/media', { fields: F, limit: 50 }));
    for (const m of j?.data || []) if (m.shortcode) found[m.shortcode] = m;
    next = j?.paging?.next || null;
  } while (next && ++pages < 30 && wanted.some(w => !found[w[1]]));
  const { mkdir } = await import('node:fs/promises');
  await mkdir('img/content', { recursive: true });
  const out = [];
  for (const [type, sc] of wanted) {
    const m = found[sc];
    if (!m) { console.warn('Nicht gefunden:', sc); continue; }
    const isReel = m.media_product_type === 'REELS';
    const album = m.media_type === 'CAROUSEL_ALBUM';
    const st = { likes: m.like_count ?? null, comments: m.comments_count ?? null };
    {
      const metrics = isReel ? ['views', 'reach', 'likes', 'comments', 'shares', 'saved', 'reposts'] : ['views', 'reach', 'likes', 'comments', 'shares', 'saved', 'reposts'];
      let j = await safe(() => get('/' + m.id + '/insights', { metric: metrics.join(',') }));
      if (!j) { j = { data: [] }; for (const x of [...metrics, 'total_interactions']) { const r = await safe(() => get('/' + m.id + '/insights', { metric: x })); if (r?.data) j.data.push(...r.data); } }
      if (album) console.log('Karussell', sc, 'Insights:', (j.data || []).map(d => d.name).join(',') || 'keine');
      for (const d of j.data || []) st[d.name === 'saved' ? 'saves' : d.name] = d.values?.[0]?.value ?? d.total_value?.value ?? null;
    }
    let src = m.thumbnail_url || m.media_url;
    if (album && !src) { const ch = await safe(() => get('/' + m.id + '/children', { fields: 'media_url,thumbnail_url' })); src = ch?.data?.[0]?.thumbnail_url || ch?.data?.[0]?.media_url; }
    let thumb = null;
    if (src) { const r = await fetch(src).catch(() => null); if (r?.ok) { await writeFile(`img/content/${sc}.jpg`, Buffer.from(await r.arrayBuffer())); thumb = `img/content/${sc}.jpg`; } }
    // Ohne media_url (z. B. Musikrechte) ein vorhandenes, von Hand abgelegtes Vorschaubild behalten
    if (!thumb && existsSync(`img/content/${sc}.jpg`)) { thumb = `img/content/${sc}.jpg`; console.log('Vorschaubild von Hand:', sc); }
    if (!thumb) console.log('WARNUNG kein Vorschaubild:', sc, m.permalink);
    // Reel-Video einmalig herunterladen und verkleinern (media_url läuft ab, darum Kopie im Repo)
    let video = null;
    if (isReel && m.media_type === 'VIDEO') {
      const out_ = `video/${sc}.mp4`;
      if (existsSync(out_)) video = out_;
      else if (m.media_url) {
        const r = await fetch(m.media_url).catch(() => null);
        if (r?.ok) {
          await mkdir('video', { recursive: true });
          const raw = `/tmp/${sc}.raw.mp4`;
          await writeFile(raw, Buffer.from(await r.arrayBuffer()));
          try {
            execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', raw, '-vf', "scale='min(720,iw)':-2", '-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out_]);
          } catch (e) { console.log('ffmpeg fehlgeschlagen, nutze Original für', sc); await writeFile(out_, await readFile(raw)); }
          await rm(raw, { force: true });
          video = out_;
          console.log('Video gespeichert', sc);
        }
      }
    }
    out.push({ type: isReel ? 'reel' : 'post', mediaType: m.media_type, url: m.permalink, thumb, video, date: m.timestamp?.slice(0, 10), album, ...st });
  }
  data.content = out;
  console.log('Beispiel-Content:', out.length, 'von', wanted.length);
} else data.content = [];


// Durchschnittswerte der letzten 30 Tage (echte Instagram-Daten)
{
  const since90 = Date.now() - 30 * 86400e3;
  const recent = [];
  let next = null, pages = 0;
  do {
    const j = await safe(() => next ? fetch(next).then(r => r.json()) : get('/' + ME + '/media', { fields: 'id,media_type,media_product_type,timestamp,like_count,comments_count', limit: 50 }));
    const list = j?.data || [];
    for (const m of list) if (Date.parse(m.timestamp) >= since90) recent.push(m);
    next = (list.length && Date.parse(list[list.length - 1].timestamp) >= since90) ? j?.paging?.next : null;
  } while (next && ++pages < 6);
  const rows = [];
  for (const m of recent.slice(0, 120)) {
    const j = await safe(() => get('/' + m.id + '/insights', { metric: 'views,total_interactions' }));
    const v = n => j?.data?.find(d => d.name === n)?.values?.[0]?.value ?? null;
    rows.push({ reel: m.media_product_type === 'REELS', views: v('views'), inter: v('total_interactions'), likes: m.like_count ?? null });
  }
  const avg = a => { const b = a.filter(x => x != null); return b.length ? Math.round(b.reduce((s, x) => s + x, 0) / b.length) : null; };
  const reels = rows.filter(r => r.reel), posts = rows.filter(r => !r.reel);
  const ai = avg(rows.map(r => r.inter));
  data.avg = { days: 30, count: rows.length, reels: reels.length, posts: posts.length,
    reelViews: avg(reels.map(r => r.views)), postViews: avg(posts.map(r => r.views)), views: avg(rows.map(r => r.views)),
    likes: avg(rows.map(r => r.likes)), interactions: ai,
    er: ai != null && data.instagram.followers ? Math.round(ai / data.instagram.followers * 1000) / 10 : null };
  console.log('Durchschnitt 30 Tage:', JSON.stringify(data.avg));
}

// Alter nach Geschlecht (Follower) und Zielgruppe, die interagiert
{
  const j = await safe(() => get('/' + ME + '/insights', { metric: 'follower_demographics', period: 'lifetime', metric_type: 'total_value', breakdown: 'age,gender' }));
  const res = j?.data?.[0]?.total_value?.breakdowns?.[0]?.results || [];
  if (res.length) {
    const sum = res.reduce((a, r) => a + r.value, 0) || 1, by = {};
    for (const r of res) { const [age, g] = r.dimension_values; by[age] ??= { F: 0, M: 0, U: 0 }; by[age][g] = (by[age][g] || 0) + r.value / sum * 100; }
    data.ageGender = Object.keys(by).sort().map(a => [a, Math.round(by[a].F * 10) / 10, Math.round(by[a].M * 10) / 10]);
  }
  const eng = async (breakdown) => {
    const r = await get('/' + ME + '/insights', { metric: 'engaged_audience_demographics', period: 'lifetime', timeframe: 'this_month', metric_type: 'total_value', breakdown });
    const x = r.data?.[0]?.total_value?.breakdowns?.[0]?.results || [];
    const s = x.reduce((a, q) => a + q.value, 0) || 1;
    return x.map(q => [q.dimension_values[0], Math.round(q.value / s * 1000) / 10]).sort((a, b) => b[1] - a[1]);
  };
  const ea = await safe(() => eng('age')), eg = await safe(() => eng('gender')), ec = await safe(() => eng('country'));
  if (ea?.length || eg?.length) data.engaged = { age: ea || [], gender: eg || [], countries: (ec || []).slice(0, 5) };
}

// Schutz vor Aussetzern der Meta-API: fehlende oder eingebrochene Werte durch den letzten guten Stand ersetzen
{
  const bad = (n, o) => o != null && o > 0 && (n == null || n < o * 0.7);
  for (const k of ['reach30', 'views30', 'engaged30']) if (data.instagram?.[k] == null && prev.instagram?.[k] != null) { data.instagram[k] = prev.instagram[k]; console.log('Behalte alten Wert', k); }
  const old = new Map((prev.content || []).map(c => [c.url, c]));
  for (const c of data.content || []) {
    const o = old.get(c.url); if (!o) continue;
    for (const k of ['views', 'reach', 'likes', 'comments', 'shares', 'saves', 'reposts']) if (bad(c[k], o[k])) { console.log('Behalte alten Wert', c.url, k, c[k], '->', o[k]); c[k] = o[k]; }
  }
  if (prev.avg && (data.avg?.reelViews == null || bad(data.avg.reelViews, prev.avg.reelViews * 0.6))) { console.log('Behalte alten Durchschnitt'); data.avg = prev.avg; }
  for (const k of ['gender', 'age', 'countries', 'ageGender', 'engaged']) if (prev[k] && (!data[k] || (Array.isArray(data[k]) && !data[k].length))) data[k] = prev[k];
}

data.updated = new Date().toISOString().slice(0, 10);
data.generated = new Date().toISOString();
data.source = 'instagram';
await writeFile('data.json', JSON.stringify(data, null, 2) + '\n');
console.log('Aktualisiert:', data.instagram.followers, 'Follower');
