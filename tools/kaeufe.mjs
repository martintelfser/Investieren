// Verschlüsselt neue Käufe für die App "Investieren" (buys.json).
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
const B = []; let partial = 0;
for (const t of seen.values()) {
  const s = t.security; if (t.kind !== "security" || !s || s.side !== "BUY" || t.currency !== "EUR") continue;
  if (day(t.lastEventAt) < min) continue;
  const q = Number(s.quantity), c = -Number(s.amount);
  if (t.status === "CANCELLED" && c > 0) { partial++; continue; }
  if (!["SETTLED", "FILLED"].includes(t.status) || t.isCancellation || t.id.startsWith("CANCEL-") || seen.has("CANCEL-" + t.id)) continue;
  if (!(q > 0) || !(c > 0) || !/^[A-Z]{2}[A-Z0-9]{10}$/.test(s.isin)) continue;
  const n = String(t.description).trim();
  B.push({i: t.id, s: s.isin, n, k: der(n) ? "d" : etf(n) ? "e" : "a", d: day(t.lastEventAt), q, c: Math.round(c * 100) / 100, h: held[s.isin] || 0});
}
B.sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : 0);
// Feste Größe, damit die Dateigröße nichts über die Zahl der Käufe verrät
let txt = JSON.stringify({t: Date.now(), b: B}); const n = enc.encode(txt).length, size = Math.ceil((n + 1) / 16384) * 16384; txt += " ".repeat(size - n);
const pub = await S.importKey("raw", Buffer.from(key.pub, "base64"), {name: "ECDH", namedCurve: "P-256"}, false, []);
const eph = await S.generateKey({name: "ECDH", namedCurve: "P-256"}, true, ["deriveBits"]);
const bits = await S.deriveBits({name: "ECDH", public: pub}, eph.privateKey, 256), iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
const aes = await S.deriveKey({name: "HKDF", hash: "SHA-256", salt: iv, info: enc.encode("investieren-kaeufe-1")}, await S.importKey("raw", bits, "HKDF", false, ["deriveKey"]), {name: "AES-GCM", length: 256}, false, ["encrypt"]);
const c = await S.encrypt({name: "AES-GCM", iv}, aes, enc.encode(txt));
writeFileSync(join(root, "buys.json"), JSON.stringify({v: 1, e: b64(await S.exportKey("raw", eph.publicKey)), n: b64(iv), c: b64(c)}) + "\n");
console.log("buys.json verschlüsselt geschrieben." + (partial ? " ACHTUNG: stornierte Order mit Teilausführung gefunden, bitte im Bericht nennen (ohne Mengen)." : ""));
