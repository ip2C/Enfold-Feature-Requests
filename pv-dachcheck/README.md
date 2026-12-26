# PV-Dachcheck – Solar-Lead-App

Mobile Web-App (sieht aus wie eine App, ist aber eine normale Unterseite), mit der Interessenten
in ca. 2 Minuten sehen, was ihr Dach für Photovoltaik hergibt – und dabei ihre Kontaktdaten als Lead hinterlassen.

```
Website (Button „Dach kostenlos prüfen“) / SEO / Werbung
        │
        ▼
 ┌──────────── Solar-Dachcheck (Browser-App, installierbar) ──────────┐
 │ Start      „Als App auf den Startbildschirm“ (Android: Installieren, │
 │            iPhone: Anleitung „Teilen → Zum Home-Bildschirm“)         │
 │ Schritt 1  Name, Telefon, E-Mail, Adresse                            │
 │            → Lead SOFORT gespeichert, erste E-Mail an Kunde + Vertrieb│
 │ Schritt 2  Foto seitlich – Kamera mit Giebel-Raster → Dachneigung     │
 │ Schritt 3  Foto frontal – Kamera mit Traufe/First-Raster → Ziegel     │
 │ Schritt 4  „Stimmt das so?“ – Live-Modulbelegung, Ziegel ±,           │
 │            Himmelsrichtung (von Google vorbelegt), Neigung, Dachform  │
 │            (weitere Angaben optional eingeklappt)                     │
 │ Ergebnis   Belegungsplan, kWp, Ertrag, Ersparnis, K2-Material → E-Mail│
 │ oder       „Das klappt nicht – bitte vor Ort beraten“ (Lead bleibt)   │
 └──────────────────────────────────────────────────────────────────────┘
        │
        ├─► Vertriebs-Dashboard /admin.html (Pipeline, Fotos, Stückliste)
        └─► optional Webhook → CRM / n8n / Zapier
```

## Schnellstart

```bash
cd pv-dachcheck
npm install
cp .env.example .env      # Schlüssel eintragen (alles optional für den Demo-Modus)
npm run dev               # http://localhost:3000
npm test                  # Tests für Rechenkern, Scoring und API
```

**Demo ohne Server:** `npm run build:demo` erzeugt in `demo/dist/` eine eigenständige Version (Berechnung echt, Lead/E-Mail/KI simuliert) – zum Zeigen auf dem Handy.

**Online stellen unter einer Subdomain:** Schritt-für-Schritt in [DEPLOY.md](DEPLOY.md).

**Demo-Modus:** Ohne Schlüssel läuft die App trotzdem – Adresse als Textfeld, Ziegel werden
manuell eingegeben, Fotos werden nur gespeichert (keine KI), E-Mails erscheinen nur in der Konsole.

## Dienste & Schlüssel

| Funktion | Dienst | Variable | Hinweis |
|---|---|---|---|
| Adresssuche, Satellitenkarte | Maps JavaScript API, **Places API (New)**, Geocoding API | `GOOGLE_MAPS_BROWSER_KEY` | Schlüssel ist im Browser sichtbar → **HTTP-Referrer-Beschränkung** setzen |
| Echte Dachflächen (Neigung, Ausrichtung, m²) | **Google Solar API** | `GOOGLE_SOLAR_SERVER_KEY` | Nur serverseitig. Abdeckung in DE vor allem in Städten; ohne Treffer greift die manuelle Eingabe |
| KI-Fotoanalyse (Neigung, Ziegel zählen) | Anthropic Claude (Vision) | `ANTHROPIC_API_KEY` | Max. 12 Analysen / 10 Min. pro IP |
| E-Mails | beliebiger SMTP-Server | `SMTP_*` | z. B. Microsoft 365, Strato, Mailjet, Brevo |
| Dashboard | – | `ADMIN_TOKEN` | Langes Zufallspasswort |

Die KI-Anfrage nutzt `fallbacks: "default"`: Lehnt das Modell eine Anfrage ab, beantwortet
automatisch ein anderes Claude-Modell dieselbe Anfrage.

## Einbindung in die Website (Enfold / WordPress)

Variante A – **eigene Unterseite** (empfohlen für Werbung): App unter z. B. `https://solar.example.de`
betreiben und aus Anzeigen / Buttons direkt dorthin verlinken.

Variante B – **iframe in einer Enfold-Seite**: Element „Text-Block“ oder „Code-Block“ einfügen:

```html
<iframe id="pv-dachcheck" src="https://solar.example.de/"
        style="width:100%;height:820px;border:0;border-radius:16px"
        allow="geolocation; camera; accelerometer; gyroscope; magnetometer"
        title="Solar-Dachcheck"></iframe>
<script>
  // UTM-Parameter der Seite (Google Ads, Facebook …) an die App weiterreichen
  (function () {
    var f = document.getElementById('pv-dachcheck');
    if (location.search) f.src = f.src + location.search;
    // Conversion-Tracking: die App meldet jeden Schritt per postMessage
    window.addEventListener('message', function (e) {
      if (e.data && e.data.type === 'pv-dachcheck') {
        window.dataLayer = window.dataLayer || [];
        window.dataLayer.push({ event: e.data.event, kwp: e.data.kwp });
      }
    });
  })();
</script>
```

In `.env` dann `ALLOWED_FRAME_ANCESTORS=https://www.eure-domain.de` setzen.
Das Event `pv_lead_submitted` im Google Tag Manager als Conversion für Google Ads / Meta verwenden.

## Lead-Scoring (A/B/C)

`server/lead-scoring.js` vergibt bis zu 100 Punkte:

* **Dach (max. 50):** mögliche kWp, Ausrichtungsfaktor
* **Kunde (max. 50):** Kontaktdaten, Planung abgeschlossen, Fotos, Interesse an Speicher/Wallbox/Wärmepumpe

Leads, die nur Kontakt + Adresse hinterlassen haben, erscheinen im Dashboard als „Planung offen“ –
diese Interessenten anrufen oder vorbeifahren.

A ≥ 70 (sofort anrufen) · B ≥ 45 · C darunter. Die Gewichte sind Startwerte – nach einigen Wochen
mit den echten Abschlüssen abgleichen und anpassen.

## Wie gerechnet wird

`server/pv-calculator.js` und `server/roof-layout.js` (reine Funktionen, siehe Tests):

1. **Dachmaße aus den Ziegeln:** Breite = Ziegel nebeneinander × 23 cm, Länge = Ziegelreihen × 29–34 cm
   (einstellbar). Die Neigung kommt aus dem seitlichen Foto. Beim Sattel-/Walmdach wird die Rückseite
   gleich groß angenommen und mit belegt, wenn sie gut ausgerichtet ist (z. B. Ost/West).
   Ohne Ziegelzählung: Dachflächen aus der Google Solar API.
2. **Belegung:** Module 113,5 × 180 cm, 2 cm Abstand durch die K2-Klemmen, 30 cm Randabstand.
   Hochkant und quer werden verglichen, die Variante mit mehr Modulen gewinnt. Walmdach: obere Reihen
   werden schmaler (Trapez). Hindernisse (Gauben, Fenster) ziehen je Stufe ~8 % der Module ab.
   Flächen mit Ertragsfaktor < 0,7 (z. B. Nordseite) werden nicht belegt.
3. **K2-Stückliste (vorläufig):** je Modulreihe 2 Schienen, Dachhaken alle 1,2 m, Mittel- und Endklemmen.
   Statik (Schnee-/Windlast, Sparrenabstand) prüft die Fachplanung.
4. **Ertrag:** kWp × 950 kWh/kWp × Ausrichtungsfaktor (Tabelle Neigung × Himmelsrichtung).
5. **Wirtschaftlichkeit:** Eigenverbrauch ~30 % (mit Speicher ~65 %) des Verbrauchs, Rest Einspeisung.
   Preise in `.env` anpassbar.

Das ist bewusst eine **Schätzung** für die Erstberatung, keine Anlagenplanung.

## Projektstruktur

```
pv-dachcheck/
├── server/
│   ├── index.js          HTTP-Server, API-Routen, Eingabeprüfung
│   ├── config.js         alle Einstellungen aus .env
│   ├── pv-calculator.js  Rechenkern (Ertrag, Wirtschaftlichkeit)
│   ├── roof-layout.js    Modulbelegung + K2-Stückliste
│   ├── lead-scoring.js   A/B/C-Bewertung
│   ├── lead-store.js     Speicherung (JSON-Datei, data/leads.json)
│   ├── mailer.js         Kunden- und Vertriebs-E-Mail
│   ├── google-solar.js   Google Solar API
│   ├── roof-ai.js        KI-Fotoanalyse (Neigung, Ziegel zählen)
│   └── rate-limit.js     Schutz vor Missbrauch
├── public/
│   ├── index.html / app.js / styles.css   die App
│   └── admin.html        Vertriebs-Dashboard
└── test/                 node --test
```

## Datenschutz & Recht – vor dem Livegang klären

* Datenschutzerklärung ergänzen: Google Maps/Places/Solar, Anthropic (KI-Fotoanalyse), E-Mail-Versand,
  Speicherdauer der Leads und der Hausfotos (liegen in `data/photos/`). Einwilligungstext steht in `public/index.html` und wird mit jedem Lead gespeichert.
* Google Maps lädt erst im Adress-Schritt – ggf. trotzdem in das Cookie-Banner aufnehmen.
* AV-Verträge mit Hosting, SMTP-Anbieter und Anthropic abschließen.
* Optional Double-Opt-In für die E-Mail, falls später Newsletter verschickt werden sollen.

## Nächste Ausbaustufen

* **Angebots-PDF (geparkt):** `server/offer.js` + `config/prices.example.json` sind vorbereitet, aber noch nicht in die App eingebunden (Dachseite: Material nach Stück, Arbeitszeit nach tatsächlichen Stunden; Elektrik & Netzanmeldung durch IBS Solar als Pauschale nach kWp).

* Solar API `dataLayers` (Sonneneinstrahlung als Heatmap auf dem Dach) anzeigen
* PDF-Angebot automatisch an die E-Mail anhängen
* Lead-Speicher durch CRM (HubSpot, Pipedrive …) oder Datenbank ersetzen
* Native App für iOS/Android mit Capacitor (siehe DEPLOY.md)
* Terminbuchung (z. B. Calendly) direkt auf der Ergebnisseite
