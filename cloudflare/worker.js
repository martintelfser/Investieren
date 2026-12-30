// Investieren: prüft alle 5 Minuten, ob es neue Kurse, Käufe oder Verkäufe gibt, und verschickt Benachrichtigungen (Web Push).
// Läuft als Cloudflare Worker. Dieser Code enthält kein Geheimnis, die Schlüssel liegen als Secrets bei Cloudflare.
// Gespeichert werden nur Kursziele, gerundete Anteile und die Adresse des Handys, keine Stückzahlen und keine Beträge des Depots.
import { DurableObject } from "cloudflare:workers";
const APP = "https://martintelfser.github.io", BASE = APP + "/Investieren/", PROJEKT = "reisekasse-d6ce8";
const CORS = { "Access-Control-Allow-Origin": APP, "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Max-Age": "86400" };
const PUSHDIENSTE = /^(fcm\.googleapis\.com|([\w-]+\.)*push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*notify\.windows\.com)$/;
const antwort = (daten, status = 200) => new Response(JSON.stringify(daten), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const enc = new TextEncoder(), dec = new TextDecoder(), EC = { name: "ECDH", namedCurve: "P-256" };
const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const roh = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
const kette = (...t) => { const r = new Uint8Array(t.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of t) { r.set(x, i); i += x.length } return r };
const hash = async t => b64(await crypto.subtle.digest("SHA-256", enc.encode(t))).slice(0, 22);

async function hkdf(salt, ikm, info, laenge) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, laenge * 8));
}
// Verschlüsselung nach RFC 8291: Nur das Handy selbst kann den Text lesen
async function verschluesseln(text, p256dh, auth) {
  const fremd = roh(p256dh), eigen = await crypto.subtle.generateKey(EC, true, ["deriveBits"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", eigen.publicKey));
  const geteilt = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", fremd, EC, false, []) }, eigen.privateKey, 256));
  const ikm = await hkdf(roh(auth), geteilt, kette(enc.encode("WebPush: info\0"), fremd, pub), 32), salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16), "AES-GCM", false, ["encrypt"]);
  const iv = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  return kette(salt, new Uint8Array([0, 0, 16, 0, 65]), pub, new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, kette(enc.encode(text), new Uint8Array([2])))));
}
async function ausweis(endpunkt, env) {
  const jwk = JSON.parse(env.VAPID), key = await crypto.subtle.importKey("jwk", { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y, d: jwk.d }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const teil = b64(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" }))) + "." + b64(enc.encode(JSON.stringify({ aud: new URL(endpunkt).origin, exp: Math.floor(Date.now() / 1000) + 43200, sub: BASE })));
  return `vapid t=${teil}.${b64(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(teil)))}, k=${b64(kette(new Uint8Array([4]), roh(jwk.x), roh(jwk.y)))}`;
}
// An alle angemeldeten Geräte senden. true = mindestens eines hat die Nachricht angenommen
async function senden(env, n) {
  const subs = await env.KV.get("subs") || {}, weg = []; let ok = 0;
  await Promise.all(Object.entries(subs).map(async ([id, s]) => {
    try {
      const r = await fetch(s.endpoint, { method: "POST", body: await verschluesseln(JSON.stringify(n), s.keys.p256dh, s.keys.auth), headers: { Authorization: await ausweis(s.endpoint, env), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "172800", Urgency: "high" } });
      if (r.ok) ok++; else { console.warn(JSON.stringify({ msg: "Zustellung abgelehnt", status: r.status })); if (r.status === 404 || r.status === 410) weg.push(id) }
    } catch (e) { console.error(JSON.stringify({ msg: "Zustellung gescheitert", fehler: String(e) })) }
  }));
  if (weg.length) { weg.forEach(id => delete subs[id]); await env.KV.put("subs", subs) }
  return ok > 0;
}

// Speicher des Dienstes: ein einziges Objekt mit wenigen Einträgen
export class Speicher extends DurableObject {
  async get(k) { return (await this.ctx.storage.get(k)) ?? null }
  async put(k, v) { await this.ctx.storage.put(k, v) }
}
const mitSpeicher = env => { const s = env.SPEICHER.get(env.SPEICHER.idFromName("investieren")); return { VAPID: env.VAPID, LESEN: env.LESEN, KV: { get: k => s.get(k), put: (k, v) => s.put(k, v) } } };

// Anmeldung prüfen: Firestore gibt den eigenen Datensatz nur mit gültiger, freigeschalteter Anmeldung heraus (abgefragt wird nur ein Zeitstempel).
// Das erste gültige Konto wird Besitzer, alle anderen werden abgewiesen.
async function besitzer(req, env) {
  const t = (req.headers.get("Authorization") || "").match(/^Bearer [\w-]+\.([\w-]+)\.[\w-]+$/); if (!t) return false;
  let uid; try { uid = JSON.parse(dec.decode(roh(t[1]))).user_id } catch { return false }
  if (!/^[A-Za-z0-9]{10,128}$/.test(uid || "")) return false;
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJEKT}/databases/(default)/documents/investieren/${uid}/docs/state?mask.fieldPaths=mod`, { headers: { Authorization: t[0] } });
  await r.body?.cancel(); if (!r.ok) return false;
  const h = await hash(uid), wer = await env.KV.get("wer");
  if (!wer) { await env.KV.put("wer", h); return true }
  return wer === h;
}

const zahl = x => typeof x === "number" && isFinite(x), text = (x, n) => String(x ?? "").slice(0, n);
// Nur bekannte Felder übernehmen
function sauber(c) {
  const on = { tg: !!c?.on?.tg, tr: !!c?.on?.tr, ms: !!c?.on?.ms };
  const tg = (Array.isArray(c?.tg) ? c.tg : []).slice(0, 2000).filter(x => /^(cg:[a-z0-9-]{1,60}|[A-Z]{2}[A-Z0-9]{10})$/.test(x?.i) && zahl(x.z) && x.z > 0).map(x => ({ id: text(x.id, 40), i: x.i, n: text(x.n, 60), r: x.r === "d" ? "d" : "u", z: x.z }));
  let ms = null;
  if (Array.isArray(c?.ms?.m)) { ms = { m: c.ms.m.slice(0, 50).filter(x => zahl(x?.[1]) && x[1] > 0).map(x => [text(x[0], 40), x[1]]), a: {} }; for (const [k, v] of Object.entries(c.ms.a || {}).slice(0, 200)) if (/^(cg:[a-z0-9-]{1,60}|[A-Z]{2}[A-Z0-9]{10})$/.test(k) && zahl(v?.[0]) && zahl(v?.[1]) && v[1] > 0) ms.a[k] = [v[0], v[1]] }
  return { on, tg, ms };
}

// Neue Käufe und Verkäufe: Das Skript im Repo legt für diesen Dienst nur Art und Name verschlüsselt ab
async function handel(env, w) {
  const pr = await crypto.subtle.importKey("jwk", JSON.parse(env.LESEN), EC, false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "ECDH", public: await crypto.subtle.importKey("raw", roh(w.e), EC, false, []) }, pr, 256);
  const key = await crypto.subtle.importKey("raw", await hkdf(roh(w.n), new Uint8Array(bits), enc.encode("investieren-melden-1"), 32), "AES-GCM", false, ["decrypt"]);
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: roh(w.n) }, key, roh(w.c))));
}
const kurz = n => { const d = n.match(/^(.*?\b(?:Long|Short)\b)/); return (d ? d[1] : n.replace(/^iShares (Core )?/, "").replace(/ \((Acc|Dist)\)$/, "")).slice(0, 60) };
const euro = z => z.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: z < 1 ? 4 : 2 }) + " €";
const liste = l => l.slice(0, 4).join(", ") + (l.length > 4 ? " und " + (l.length - 4) + " weitere" : "");

// Was ist zu melden? Gibt Nachrichten samt Merkposten zurück
function pruefen(cfg, run, preise, trades, krypto) {
  const aus = [], P = i => i.startsWith("cg:") ? krypto?.[i.slice(3)]?.eur : preise[i]?.price;
  if (cfg.on.tg) {
    const hit = cfg.tg.filter(x => zahl(P(x.i)) && P(x.i) > 0 && (x.r === "u" ? P(x.i) >= x.z : P(x.i) <= x.z)).map(x => ({ ...x, k: `tg:${x.id}:${x.r}:${x.z}` })).filter(x => !run.done[x.k]);
    if (hit.length > 3) aus.push({ m: { titel: hit.length + " Kursziele erreicht", text: liste(hit.map(x => x.n)), go: "tg", id: "tg" + Date.now() }, k: hit.map(x => x.k) });
    else hit.forEach(x => aus.push({ m: { titel: "Kursziel erreicht: " + x.n, text: `Der Kurs ist auf ${euro(P(x.i))} ${x.r === "u" ? "gestiegen" : "gefallen"}. Dein Ziel: ${euro(x.z)}`, go: "tg", id: x.k }, k: [x.k] }));
  }
  if (cfg.on.ms && cfg.ms) {
    let s = 0, r = 0; for (const [k, [a, b]] of Object.entries(cfg.ms.a)) { const p = P(k); s += a; r += a * (zahl(p) && p > 0 ? p / b : 1) }
    const hit = cfg.ms.m.filter(x => (r + 100 - s) / 100 >= x[1] && !run.done["ms:" + x[0]]);
    if (hit.length) aus.push({ m: { titel: "Meilenstein erreicht", text: "Tippen und ansehen, welcher es ist.", go: "ms", id: "ms" }, k: hit.map(x => "ms:" + x[0]) });
  }
  if (trades) {
    const neu = run.seen ? trades.filter(t => !run.seen.includes(t.h)) : [], A = { k: ["Neuer Kauf", "Tippen für Stücke und neuen Anteil.", "depot"], v: ["Neuer Verkauf", "Tippen, um Gewinn oder Verlust zu sehen.", "sales"], o: ["Knock-out", "Tippen, um den Verlust zu sehen.", "sales"], s: ["Storno bei Scalable", "Bitte in der App prüfen.", "depot"] };
    if (cfg.on.tr && neu.length > 3) aus.push({ m: { titel: neu.length + " neue Käufe und Verkäufe", text: liste([...new Set(neu.map(t => kurz(t.n)))]), go: neu.some(t => t.a === "v" || t.a === "o") ? "sales" : "depot", id: "tr" + Date.now() }, s: neu.map(t => t.h) });
    else if (cfg.on.tr) neu.forEach(t => { const a = A[t.a] || A.s; aus.push({ m: { titel: a[0] + ": " + kurz(t.n), text: a[1], go: a[2], id: "tr:" + t.h }, s: [t.h] }) });
  }
  return aus;
}

// Kryptokurse in Euro: CoinGecko, ersatzweise Binance (nur für die Coins mit Kursziel)
async function kryptokurse(ids, ziele) {
  try { const r = await fetch("https://api.coingecko.com/api/v3/simple/price?vs_currencies=eur&ids=" + ids.join(","), { headers: { "User-Agent": "Investieren" } }); if (r.ok) return await r.json() } catch { }
  try {
    const m = {}; for (const x of ziele) if (/^[A-Z0-9]{2,10}$/.test(x.n)) m[x.n + "USDT"] = x.i.slice(3);
    const r = await fetch("https://data-api.binance.vision/api/v3/ticker/price?symbols=" + encodeURIComponent(JSON.stringify([...Object.keys(m), "EURUSDT"]))); if (!r.ok) return null;
    const l = await r.json(), eu = +l.find(x => x.symbol === "EURUSDT").price, o = {}; for (const x of l) if (m[x.symbol]) o[m[x.symbol]] = { eur: +x.price / eu };
    return o;
  } catch { return null }
}

async function lauf(env, ev) {
  const [cfg, run0, subs] = await Promise.all([env.KV.get("cfg"), env.KV.get("run"), env.KV.get("subs")]);
  if (!cfg || !subs || !Object.keys(subs).length || !(cfg.on.tg || cfg.on.tr || cfg.on.ms)) return "nichts eingeschaltet";
  const run = { done: {}, ...run0 }, lade = async f => { const r = await fetch(BASE + f + "?t=" + Date.now(), { cf: { cacheTtl: 0 } }); if (!r.ok) throw new Error(f + " " + r.status); return r.text() };
  const [pt, bt] = await Promise.all([lade("prices.json"), lade("buys.json")]), h = await hash(pt + bt);
  // Krypto-Ziele einmal am Tag: zusammen mit neuen Kursen, sonst (z. B. am Wochenende) einmal ab 17 Uhr
  const [tag, std] = new Date(ev).toLocaleString("sv-SE", { timeZone: "Europe/Rome" }).split(/[ :]/);
  const offen = cfg.on.tg ? cfg.tg.filter(x => x.i.startsWith("cg:") && !run.done[`tg:${x.id}:${x.r}:${x.z}`]) : [];
  if (run.h === h) {
    if (!offen.length || run.kd === tag || +std < 17) return "keine neuen Daten";
    const kr = await kryptokurse(offen.map(x => x.i.slice(3)), offen); let n = 0, alle = true;
    for (const x of pruefen({ on: { tg: true }, tg: offen }, run, {}, null, kr)) if (await senden(env, x.m)) { n++; x.k.forEach(k => { run.done[k] = Date.now() }) } else alle = false;
    if (kr && alle) run.kd = tag;
    if (n || kr) await env.KV.put("run", run);
    return n + " Krypto-Nachrichten gesendet" + (kr ? "" : ", keine Kurse");
  }
  const preise = JSON.parse(pt).prices || {}, w = JSON.parse(bt).w;
  let trades = null, krypto = null;
  if (w) try { trades = await handel(env, w) } catch (e) { console.error(JSON.stringify({ msg: "Käufe nicht lesbar", fehler: String(e) })) }
  const cg = [...new Set([...offen.map(x => x.i.slice(3)), ...(cfg.on.ms ? Object.keys(cfg.ms?.a || {}).filter(k => k.startsWith("cg:")).map(k => k.slice(3)) : [])])];
  if (cg.length) krypto = await kryptokurse(cg, offen);
  if (krypto) run.kd = tag;
  let alles = true, n = 0; const seen = new Set(run.seen || []);
  for (const x of pruefen(cfg, run, preise, trades, krypto)) {
    if (await senden(env, x.m)) { n++; (x.k || []).forEach(k => { run.done[k] = Date.now() }); (x.s || []).forEach(k => seen.add(k)) } else alles = false;
  }
  // Erster Lauf oder ausgeschaltet: Vorhandenes gilt als bekannt
  if (trades && (!run.seen || !cfg.on.tr)) trades.forEach(t => seen.add(t.h));
  if (trades) { const da = new Set(trades.map(t => t.h)); run.seen = [...seen].filter(k => da.has(k)) }
  const gueltig = new Set([...cfg.tg.map(x => `tg:${x.id}:${x.r}:${x.z}`)]);
  for (const k of Object.keys(run.done)) if (k.startsWith("tg:") && !gueltig.has(k)) delete run.done[k];
  if (alles) run.h = h;
  await env.KV.put("run", run);
  return n + " Nachrichten gesendet";
}

export default {
  async scheduled(ev, env0) { const env = mitSpeicher(env0); console.log(JSON.stringify({ msg: await lauf(env, ev.scheduledTime) })) },
  async fetch(req, env0) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (req.method !== "POST") return new Response("Investieren-Benachrichtigung läuft.", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    const env = mitSpeicher(env0);
    try {
      if (!await besitzer(req, env)) return antwort({ fehler: "Kein Zugriff" }, 403);
      if (Number(req.headers.get("Content-Length")) > 400000) return antwort({ fehler: "Zu groß" }, 413);
      const d = await req.json(), subs = await env.KV.get("subs") || {}; let neu = false;
      if (d.sub) {
        const u = new URL(d.sub.endpoint); if (u.protocol !== "https:" || !PUSHDIENSTE.test(u.hostname) || !d.sub.keys?.p256dh || !d.sub.keys?.auth) return antwort({ fehler: "Unbekannter Push-Dienst" }, 400);
        const id = await hash(d.sub.endpoint); if (!subs[id]) { subs[id] = { endpoint: d.sub.endpoint, keys: { p256dh: d.sub.keys.p256dh, auth: d.sub.keys.auth } }; neu = true }
      }
      if (d.weg) { const id = await hash(String(d.weg)); if (subs[id]) { delete subs[id]; neu = true } }
      if (neu) await env.KV.put("subs", subs);
      if (d.cfg) await env.KV.put("cfg", sauber(d.cfg));
      let probe;
      if (d.probe && d.sub) { const env1 = { ...env, KV: { get: async () => ({ x: d.sub }), put: async () => { } } }; probe = await senden(env1, { titel: "Benachrichtigungen sind eingeschaltet", text: "So sehen deine Meldungen aus.", go: "", id: "probe" }) }
      return antwort({ ok: true, probe });
    } catch (e) { console.error(JSON.stringify({ msg: "Anfrage gescheitert", fehler: String(e) })); return antwort({ fehler: "Interner Fehler" }, 500) }
  }
};
