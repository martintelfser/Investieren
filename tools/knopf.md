# Abruf auf Knopfdruck

Anleitung für die Claude-Aufgabe hinter „Aktualisieren“ in der App. Es gelten immer die Regeln in der Aufgabe selbst.
Das Kennwort bestimmt den Teil: KURSE = Teil A, LAENDER = Teil B. Danach folgt der Abschluss.

Vorbereitung: `git fetch`, `main` auschecken, `git pull`. Fehlende Tools mit ToolSearch laden.

Große Ergebnisse als Datei verarbeiten: Bietet ein Tool den Parameter `_save_result_to_file` an, auf true setzen. Speichert die Umgebung ein großes Ergebnis selbst als Datei, diese verwenden. Kursreihen niemals aus dem Gespräch abtippen.

## Teil A: Kurse, Käufe und Verkäufe

Nur `prices.json`, `buys.json` und `charts/<ISIN>.json` dürfen sich ändern. Dividenden macht die tägliche Aufgabe.

1. `get_portfolio_holdings` aufrufen und unverändert als JSON unter `/tmp` ablegen. Je Wertpapier nur ISIN, Name und `currentQuote.midPrice` (Marktkurs, nicht `fifoPrice`) verwenden. Krypto weglassen.
2. Startdatum = das spätere von `since` aus `buykey.json` und heute minus 90 Tage, davon einen Tag abziehen. `list_portfolio_transactions` mit `fromTime` = Startdatum T00:00:00Z und `pageSize` 100 aufrufen, ohne Filter für Typ oder Status. Mit `cursor` weiterblättern, bis `nextCursor` null ist. Jede Seite vollständig und unverändert als JSON unter `/tmp` ablegen.
3. `node tools/kaeufe.mjs <Positionsdatei> <Transaktionsseite 1> <weitere Seiten in Reihenfolge>` ausführen. Das Skript filtert und verschlüsselt selbst. Immer ausführen, auch wenn es nichts Neues gibt. Bricht es ab: `git checkout buys.json`, nichts von Hand bauen, Fehler berichten. Meldet es eine Teilausführung, das berichten (ohne Mengen).
4. Handelstag prüfen: `get_security_chart` mit `seven_days` für IE00B4L5Y983 und zwei Aktien. Hat keines einen Datenpunkt (`timestampUtc`) vom heutigen Tag (Europe/Rome), ist die Börse geschlossen oder noch nicht offen: `prices.json` und `charts/` unverändert lassen, weiter mit 7.
5. `prices.json` schreiben, eingerückt mit 2 Leerzeichen, UTF-8: `{"asOf":"TT.MM.JJJJ","source":"Scalable Capital","prices":{"<ISIN>":{"name":"<Name>","price":<Zahl>}}}`. `asOf` = heute (Europe/Rome). Nur Kurse größer 0. Fehlt der Kurs eines weiterhin gehaltenen Wertpapiers, den alten Eintrag behalten.
6. Je ISIN aus 1 `get_security_chart` mit `seven_days`, `one_month`, `one_year` und `max` abrufen und per Skript `charts/<ISIN>.json` schreiben, kompakt in einer Zeile: `{"w":[...],"m":[...],"y":[...],"x":[...],"asOf":"TT.MM.JJJJ"}` mit w = seven_days, m = one_month, y = one_year, x = max. Jeder Punkt ist `[Unix-Zeit in ganzen Minuten, Kurs auf 5 signifikante Stellen]`, alle Punkte in zeitlicher Reihenfolge, ohne `closingReferencePoint`. Fehlt ein Zeitraum, dessen alte Daten behalten. Sind die Ergebnisse nicht als Datei verfügbar, die Verläufe ganz auslassen und das berichten; die tägliche Aufgabe holt sie nach.
7. Prüfen: gültiges JSON. Weicht ein Kurs um mehr als 25 % vom bisherigen ab, muss er zum letzten Punkt in `seven_days` passen (höchstens 3 % Unterschied), sonst den alten Kurs behalten und berichten. `buys.json` hat nur die Felder v, e, n, c und w (w mit e, n, c). Liefert Scalable keine Positionen, nichts ändern und als gescheitert melden.

Commit-Nachricht: `Kurse aktualisiert (TT.MM.JJJJ)`; ist `prices.json` unverändert, `Daten aktualisiert (TT.MM.JJJJ)`. Käufe und Verkäufe dort nie erwähnen.

## Teil B: Länder und Branchen

Nur `countries.json` darf sich ändern. Keine Scalable-Tools.

1. `countries.json` und `prices.json` lesen. Aufbau genau beibehalten: source, checked, etfs.<ISIN>.{name, asOf, c (Länderanteile), s (Branchenanteile), sAsOf, h (größte Positionen: Firmenkürzel -> Prozent), hAsOf}, stocks.<ISIN> = Ländercode, stockSectors.<ISIN> = Branchenkürzel, sectorSource, sectorChecked, companies.<Firmenkürzel> = Anzeigename, stockKeys.<ISIN> = Firmenkürzel, holdingsChecked. Ländercodes ISO 3166 Alpha-2 in Großbuchstaben, Anteile in Prozent als Zahl mit Punkt, Datum TT.MM.JJJJ.
2. Länder: für jeden ETF per WebFetch `https://www.finanzfluss.de/informer/etf/<isin in Kleinbuchstaben>/` abrufen und alle Länder der Rubrik „Länder“ mit exaktem Prozentwert auslesen, nicht nur die größten.
3. Branchen (GICS): für jeden ETF die iShares-Seite per WebFetch abrufen und alle Zeilen der Tabelle „Sector“ mit Prozent und Stichtag auslesen:
   - IE00B4L5Y983: https://www.ishares.com/uk/professionals/en/products/251882/ishares-core-msci-world-ucits-etf
   - IE00B5BMR087: https://www.ishares.com/uk/professionals/en/products/253743/ishares-sp-500-b-ucits-etf-acc-fund
   - IE00B5L8K969: https://www.ishares.com/uk/professionals/en/products/253723/ishares-msci-em-asia-ucits-etf

   Kürzel: it=Information Technology, fin=Financials, ind=Industrials, hea=Health Care, cd=Consumer Discretionary, com=Communication, cs=Consumer Staples, en=Energy, mat=Materials, ut=Utilities, re=Real Estate. Meist sind nur zehn von elf Branchen zu sehen. Fehlt genau eine, ist ihr Anteil 100 minus Summe der anderen (nur wenn der Rest zwischen 0 und 5 liegt). Fehlt mehr als eine, die alten Branchendaten dieses ETFs behalten. sAsOf = Stichtag der Tabelle.
4. Größte Positionen (h): die 25 größten mit exaktem Gewicht und Stichtag, zusätzlich alle Firmen aus stockKeys, sofern im Fonds enthalten:
   - IE00B4L5Y983: https://www.frenzycap.com/quote/URTH/holdings
   - IE00B5BMR087: https://www.frenzycap.com/quote/IVV/holdings
   - IE00B5L8K969: https://www.wallstreet-online.de/etf/a1c1h5-ishares-msci-em-asia-ucits-etf (nur die 10 größten; „ISH MSCI CHINA A ETF“ weglassen)

   Aktiengattungen derselben Firma addieren (GOOGL + GOOG = GOOGL; Atlas Copco A + B = ATCO). Bestehende Kürzel aus companies verwenden, neue dort mit kurzem Anzeigenamen ergänzen. Eine US-Firma nur aufnehmen, wenn ihr Gewicht im MSCI World und im S&P 500 vorliegt. Ist das Gewicht einer Firma aus stockKeys nicht auffindbar, den alten Wert behalten. hAsOf = Stichtag der Quelle, sonst heute.
5. Neue Wertpapiere: jede ISIN aus `prices.json`, die weder unter etfs noch unter stocks steht, ergänzen. ETFs wie in 2 bis 4 (Anbieterseite per WebSearch suchen). Bei Aktien per WebSearch Land des operativen Hauptsitzes und GICS-Branche prüfen und in stocks, stockSectors, stockKeys und companies eintragen. Bestehende Einträge dort nicht ändern oder löschen.
6. Plausibilität je ETF: Länder-Summe 97 bis 101, Branchen-Summe 99 bis 101. Kein Land und keine Branche um mehr als 6 Prozentpunkte verändert, keine Einzelposition um mehr als 3. Bei größerer Abweichung mit zweiter Quelle gegenprüfen. Nicht bestätigt oder Abruf gescheitert: alte Daten dieses ETFs samt Datum behalten. asOf nur bei erfolgreichem Länderabruf auf heute (Europe/Rome).
7. checked, sectorChecked und holdingsChecked jeweils nur dann auf heute setzen, wenn die Prüfung für alle ETFs gelungen ist. Gültiges JSON prüfen; jedes Kürzel aus h und stockKeys muss in companies stehen.

Commit-Nachricht: `ETF-Daten aktualisiert (TT.MM.JJJJ)`.

## Abschluss

1. `git status` und `git diff` prüfen: nur die erlaubten Dateien. Nur diese hinzufügen, Commit mit Autor und Committer `Martin Telfser <martintelfser@users.noreply.github.com>`, direkt auf `main` pushen. Bei Konflikt `git pull --rebase`, dann erneut pushen. Prüfen, ob der Commit auf `origin/main` liegt.
2. Warten, bis die App-Seite neu veröffentlicht ist: `gh run list -R martintelfser/Investieren --workflow pages-build-deployment -L 1` alle 15 Sekunden, höchstens 5 Minuten. Geht das nicht, 90 Sekunden warten.
3. Genau eine Nachricht mit PushNotification senden:
   - Teil A mit neuen Kursen: „Investieren: Kurse, Käufe und Verkäufe sind aktualisiert.“
   - Teil A ohne Handel heute: „Investieren: Käufe und Verkäufe sind aktualisiert. Heute gibt es noch keine neuen Kurse.“
   - Teil B: „Investieren: Länder und Branchen sind aktualisiert.“ Bei nur teilweisem Erfolg: „Investieren: Länder und Branchen sind nur teilweise aktualisiert.“
   - Gescheitert: „Investieren: Die Aktualisierung ist fehlgeschlagen.“
4. Kurz auf Deutsch berichten, was geklappt hat und was nicht.
