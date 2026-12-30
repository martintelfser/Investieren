// Verschlüsselt neue Käufe und Verkäufe für die App "Investieren" (buys.json).
// Aufruf: node tools/kaeufe.mjs <holdings.json> <transactions.json> [weitere Transaktionsdateien]
// Nur der Besitzer des privaten Schlüssels (liegt in der App) kann buys.json lesen. Das Skript gibt keine Bestände oder Beträge aus.
import {readFileSync, writeFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), ".."), S = globalThis.crypto.subtle, enc = new TextEncoder();
const b64 = b => Buffer.from(b).toString("base64"), rd = f => JSON.parse(readFileSync(f, "utf8"));
const [hf, ...tf] = process.argv.slice(2);
if (!hf || !tf.length) throw new Error("Aufruf: node tools/kaeufe.mjs <holdings.json> <transactions.json> ...");
const key = rd(join(root, "buykey.json")); // {pub, since}
const H = rd(hf).holdings; if (!Array.isArray(H) || !H.length) throw new Error("Keine Positionen, Abbruch");
const held = {}; for (const h of H) held[h.isin] = Number(h.position?.filled) || 0;
const day = iso => new Intl.DateTimeFormat("sv-SE", {timeZone: "Europe/Rome"}).format(new Date(iso));
const seen = new Map(); let last = null;
for (const f of tf) { const d = rd(f); if (!Array.isArray(d.transactions)) throw new Error("Keine Transaktionsliste in Datei"); d.transactions.forEach(t => seen.set(t.id, t)); last = d; }
if (last.page?.nextCursor) throw new Error("Es fehlen weitere Seiten (nextCursor)");
const min = [key.since, day(Date.now() - 90 * 864e5)].sort()[1];
const der = n => /turbo|mini-?\s?future|knock|optionsschein|faktor/i.test(n);
const etf = n => /\((acc|dist)\)|ucits|\betfs?\b|^(ishares|xtrackers|amundi|lyxor|vanguard|spdr|invesco|wisdomtree|vaneck)\b/i.test(n);
const B = [], V = []; let partial = 0;
const dist = {}, swap = new Set(), cash = (t, f) => t.status === "SETTLED" && !t.isCancellation && f;
for (const t of seen.values()) {
  if (cash(t, t.cash?.transactionType === "DISTRIBUTION" && t.cash.relatedIsin)) dist[t.cash.relatedIsin] = (dist[t.cash.relatedIsin] || 0) + Number(t.cash.amount);
  if (t.nonTradeSecurity?.transactionType === "SWAP_OUT") swap.add(t.nonTradeSecurity.isin);
}
// Stornos: per Kennung oder, wenn die Kennung fehlt, die letzte gleiche Buchung davor
const gone = new Set(), X = [];
for (const t of [...seen.values()].filter(t => t.id.startsWith("CANCEL-") && t.security)) {
  const id = t.id.slice(7), m = seen.get(id) ?? [...seen.values()].filter(u => !u.isCancellation && !gone.has(u.id) && u.status === "SETTLED" && u.security && u.security.isin === t.security.isin && u.security.side === t.security.side && Number(u.security.quantity) === Number(t.security.quantity) && Number(u.security.amount) === -Number(t.security.amount) && u.lastEventAt < t.lastEventAt).sort((a, b) => a.lastEventAt < b.lastEventAt ? 1 : -1)[0];
  if (m) { gone.add(m.id); X.push({i: m.id, s: m.security.isin, n: String(m.description).trim(), q: Number(m.security.quantity), d: day(t.lastEventAt)}); }
}
const kind = n => der(n) ? "d" : etf(n) ? "e" : "a";
for (const t of seen.values()) {
  // Knock-out: Derivat wird gegen einen Restwert ausgebucht
  const x = t.nonTradeSecurity, dn = String(t.description).trim();
  if (x && x.transactionType === "SWAP_OUT" && der(dn) && t.status === "SETTLED" && !t.isCancellation && !t.id.startsWith("CANCEL-") && !seen.has("CANCEL-" + t.id) && day(t.lastEventAt) >= min) {
    const d = day(t.lastEventAt), a = dist[x.isin] ?? Math.abs(Number(x.amount));
    if (Number(x.quantity) > 0) V.push({i: "KO-" + x.isin, s: x.isin, n: dn, k: "d", d, z: Math.max(Date.parse(t.lastEventAt), Date.parse(d + "T21:00:00Z")) / 6e4 | 0, q: Number(x.quantity), c: Math.round(a * 100) / 100, o: 1});
    continue;
  }
  // Knock-out, bei dem Scalable nur den Restwert bucht: q 0 = ganze Position
  if (cash(t, t.cash?.transactionType === "DISTRIBUTION" && t.cash.relatedIsin && der(dn)) && !swap.has(t.cash.relatedIsin) && !held[t.cash.relatedIsin] && day(t.lastEventAt) >= min) {
    const d = day(t.lastEventAt); V.push({i: "KO-" + t.cash.relatedIsin, s: t.cash.relatedIsin, n: dn, k: "d", d, z: Math.max(Date.parse(t.lastEventAt), Date.parse(d + "T21:00:00Z")) / 6e4 | 0, q: 0, c: Math.round(dist[t.cash.relatedIsin] * 100) / 100, o: 1}); continue;
  }
  const s = t.security; if (t.kind !== "security" || !s || !["BUY", "SELL"].includes(s.side) || t.currency !== "EUR") continue;
  if (day(t.lastEventAt) < min) continue;
  const q = Number(s.quantity), c = Number(s.amount) * (s.side === "BUY" ? -1 : 1);
  if (t.status === "CANCELLED" && c > 0) { partial++; continue; }
  if (!["SETTLED", "FILLED"].includes(t.status) || t.isCancellation || t.id.startsWith("CANCEL-") || gone.has(t.id)) continue;
  if (!(q > 0) || !(c > 0) || !/^[A-Z]{2}[A-Z0-9]{10}$/.test(s.isin)) continue;
  const o = {i: t.id, s: s.isin, n: dn, k: kind(dn), d: day(t.lastEventAt), z: Date.parse(t.lastEventAt) / 6e4 | 0, q, c: Math.round(c * 100) / 100};
  if (s.side === "BUY") B.push({...o, h: held[s.isin] || 0}); else V.push(o);
}
B.sort((a, b) => a.z - b.z); V.sort((a, b) => a.z - b.z);
// Feste Größe, damit die Dateigröße nichts über die Zahl der Buchungen verrät
async function geheim(pubB64, daten, block, info) {
  let txt = JSON.stringify(daten); const n = enc.encode(txt).length; txt += " ".repeat(Math.ceil((n + 1) / block) * block - n);
  const pub = await S.importKey("raw", Buffer.from(pubB64, "base64"), {name: "ECDH", namedCurve: "P-256"}, false, []);
  const eph = await S.generateKey({name: "ECDH", namedCurve: "P-256"}, true, ["deriveBits"]);
  const bits = await S.deriveBits({name: "ECDH", public: pub}, eph.privateKey, 256), iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const aes = await S.deriveKey({name: "HKDF", hash: "SHA-256", salt: iv, info: enc.encode(info)}, await S.importKey("raw", bits, "HKDF", false, ["deriveKey"]), {name: "AES-GCM", length: 256}, false, ["encrypt"]);
  return {e: b64(await S.exportKey("raw", eph.publicKey)), n: b64(iv), c: b64(await S.encrypt({name: "AES-GCM", iv}, aes, enc.encode(txt)))};
}
const out = {v: 1, ...await geheim(key.pub, {t: Date.now(), b: B, v: V, x: X}, 16384, "investieren-kaeufe-1")};
// Für den Benachrichtigungsdienst: nur Kennung (gehasht), Art und Name der letzten 14 Tage, keine Mengen oder Preise
if (key.melden) {
  const ab = [key.since, day(Date.now() - 14 * 864e5)].sort()[1], h = async t => b64(await S.digest("SHA-256", enc.encode(t))).slice(0, 16), L = [];
  for (const x of B) if (x.d >= ab) L.push({h: await h(x.i), a: "k", n: x.n});
  for (const x of V) if (x.d >= ab) L.push({h: await h(x.i), a: x.o ? "o" : "v", n: x.n});
  for (const x of X) if (x.d >= ab) L.push({h: await h("X" + x.i), a: "s", n: x.n});
  out.w = await geheim(key.melden, L, 8192, "investieren-melden-1");
}
writeFileSync(join(root, "buys.json"), JSON.stringify(out) + "\n");
console.log("buys.json verschlüsselt geschrieben." + (partial ? " ACHTUNG: stornierte Order mit Teilausführung gefunden, bitte im Bericht nennen (ohne Mengen)." : ""));
