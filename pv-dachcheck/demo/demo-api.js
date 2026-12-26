// Demo ohne Server: ersetzt die API-Aufrufe der App durch Berechnungen direkt im Browser.
// Rechenkern und Modulbelegung sind dieselben Dateien wie auf dem Server – die Zahlen stimmen also.
// Simuliert werden nur: Lead speichern, E-Mails und die KI-Fotoanalyse (Beispielwerte).

import { calculatePv, ROOF_TYPES } from './pv-calculator.js';

// Gleiche Standardwerte wie server/config.js
const PV = {
  moduleName: 'Solyco Glas-Glas-Modul',
  moduleWp: 450,
  moduleWidthM: 1.135,
  moduleHeightM: 1.8,
  mountingName: 'K2 Systems (Aufdach, Ziegel)',
  clampGapM: 0.02,
  hookSpacingM: 1.2,
  margins: { sideM: 0.3, ridgeM: 0.3, eaveM: 0.3 },
  tileWidthCm: 23,
  tileLengthCm: 32,
  specificYieldKwhPerKwp: 950,
  electricityPriceEur: 0.35,
  feedInTariffEur: 0.078,
  costPerKwpSmallEur: 1500,
  costPerKwpLargeEur: 1300,
  storageCostPerKwhEur: 650,
  co2KgPerKwh: 0.38,
  degradationPerYear: 0.005,
  lifetimeYears: 25,
};

const num = (v, min, max, fallback) => {
  const x = Number(v);
  return Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : fallback;
};

function parseRoof(b = {}) {
  return {
    roofType: ROOF_TYPES[b.roofType] ? b.roofType : 'satteldach',
    tiltDeg: num(b.tiltDeg, 0, 70, 35),
    azimuthDeg: num(b.azimuthDeg, 0, 360, 180),
    obstructionLevel: num(b.obstructionLevel, 0, 3, 0),
    tilesHorizontal: Math.round(num(b.tilesHorizontal, 0, 200, 0)),
    tilesVertical: Math.round(num(b.tilesVertical, 0, 80, 0)),
    tileWidthCm: num(b.tileWidthCm, 15, 40, PV.tileWidthCm),
    tileLengthCm: num(b.tileLengthCm, 20, 45, PV.tileLengthCm),
    persons: num(b.persons, 1, 10, 3),
    annualConsumptionKwh: num(b.annualConsumptionKwh, 0, 100000, 0),
    storage: Boolean(b.storage),
    wallbox: Boolean(b.wallbox),
    heatPump: Boolean(b.heatPump),
  };
}

// Beispielwerte statt KI – klar als Demo gekennzeichnet
const DEMO_AI = {
  side: {
    kind: 'side', isBuildingPhoto: true, roofType: 'satteldach', pitchDeg: 38, pitchConfidence: 'mittel',
    roofCovering: 'Tondachziegel', obstructions: [],
    customerMessage: 'Demo: Hier würde die KI die Neigung aus Ihrem Foto messen – Beispielwert 38°.', salesNotes: '',
  },
  front: {
    kind: 'front', isBuildingPhoto: true, roofType: 'satteldach', tilesHorizontal: 48, tilesVertical: 17,
    tileCountConfidence: 'mittel', tileType: 'Frankfurter Pfanne', obstructionLevel: 1, roofCovering: 'Betondachstein',
    obstructions: ['Dachfenster'],
    customerMessage: 'Demo: Hier würde die KI die Ziegel auf Ihrem Foto zählen – Beispielwerte 48 × 17.', salesNotes: '',
  },
};

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const realFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url, location.href);
  if (!url.pathname.includes('/api/')) return realFetch(input, init);
  const path = url.pathname.slice(url.pathname.indexOf('/api/'));
  const body = init.body ? JSON.parse(init.body) : {};

  if (path === '/api/config') {
    return json({
      mapsKey: '',
      aiEnabled: true,
      solarEnabled: false,
      company: { name: 'Solar Ludwigsburg', privacyUrl: '#' },
      roofTypes: Object.fromEntries(Object.entries(ROOF_TYPES).map(([k, v]) => [k, v.label])),
      tile: { widthCm: PV.tileWidthCm, lengthCm: PV.tileLengthCm },
      product: { module: PV.moduleName, mounting: PV.mountingName },
    });
  }
  if (path === '/api/calculate') return json(calculatePv(parseRoof(body), PV));
  if (path === '/api/analyze-photo') {
    await wait(1800); // fühlt sich an wie eine echte Analyse
    return json(DEMO_AI[body.kind]);
  }
  if (path === '/api/leads' && init.method === 'POST') {
    await wait(400);
    return json({ id: crypto.randomUUID(), token: 'demo' }, 201);
  }
  if (/^\/api\/leads\/[^/]+\/planning$/.test(path)) {
    await wait(600);
    return json({ result: calculatePv(parseRoof(body.roof), PV) });
  }
  return json({ error: 'In der Demo nicht verfügbar' }, 404);
};
