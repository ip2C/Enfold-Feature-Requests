// Solar-Dachcheck – Frontend-Logik (ohne Framework, ohne Build-Schritt).
// Aufbau: ein zentrales `state`-Objekt + ein Schritt-Assistent (STEPS).
// Jeder Schritt hat optional enter() (beim Anzeigen), canNext() (darf weiter?) und next() (Aktion).
//
// Ablauf: Kontakt + Adresse (Lead wird sofort gespeichert) → Ausrichtung → Foto seitlich (Neigung)
//         → Foto frontal (Ziegel zählen) → Dach prüfen mit Live-Modulbelegung → Verbrauch → Ergebnis

const $ = (sel, root = document) => root.querySelector(sel);
const fmt = (v, digits = 0) => new Intl.NumberFormat('de-DE', { maximumFractionDigits: digits }).format(v);
const eur = (v) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(v);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Adresse des Servers. Leer = derselbe Server, von dem die Seite kommt (Website).
// In einer späteren App (Capacitor) wird hier die volle Adresse eingetragen,
// z. B. <meta name="pv-api-base" content="https://solar.example.de">.
const API_BASE = document.querySelector('meta[name="pv-api-base"]')?.content.replace(/\/$/, '') ?? '';
const api = (path, options) => fetch(API_BASE + path, options);
const postJson = (path, body, headers = {}, method = 'POST') =>
  api(path, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

const state = {
  config: null,
  lead: null, // { id, token } – nach Schritt „Kontakt“
  address: null, // { formatted, lat, lng }
  solar: null,
  roofType: 'satteldach',
  tiltDeg: 35,
  azimuthDeg: 180,
  tilesHorizontal: 0,
  tilesVertical: 0,
  tileWidthCm: 23,
  tileLengthCm: 32,
  obstructionLevel: 0,
  photos: {}, // { side: dataUrl, front: dataUrl }
  ai: {}, // { side: {...}, front: {...} }
  aiPending: {}, // laufende Analysen
  touched: {}, // vom Kunden geänderte Felder – die KI überschreibt sie nicht mehr
  persons: 3,
  annualConsumptionKwh: 0,
  storage: false,
  wallbox: false,
  heatPump: false,
  preview: null,
  result: null,
};

// ---------------------------------------------------------------------------
// Schritt-Assistent
// ---------------------------------------------------------------------------

const STEPS = [
  { id: 'start', nextLabel: 'Jetzt kostenlos planen' },
  { id: 'contact', nextLabel: 'Weiter', canNext: contactComplete, next: submitContact, enter: enterContact },
  { id: 'orientation', enter: enterOrientation },
  { id: 'photo-side', enter: () => startCamera('side'), leave: stopCamera, skippable: true },
  { id: 'photo-front', enter: () => startCamera('front'), leave: stopCamera, skippable: true },
  { id: 'roof', enter: enterRoof, canNext: () => roofComplete() },
  { id: 'usage', nextLabel: 'Planung abschließen', next: submitPlanning },
  { id: 'result', enter: renderFullResult, hideActions: true },
  { id: 'visit', hideActions: true },
];

let current = 0;

function goTo(index, { push = true } = {}) {
  STEPS[current].leave?.();
  current = Math.max(0, Math.min(STEPS.length - 1, index));
  const step = STEPS[current];
  document.querySelectorAll('.step').forEach((el) => el.classList.toggle('active', el.dataset.step === step.id));
  const lastPlanStep = STEPS.findIndex((s) => s.id === 'result');
  $('#progress').style.width = `${Math.min(1, current / lastPlanStep) * 100}%`;
  $('#back').hidden = current === 0 || step.hideActions;
  $('.actionbar').hidden = Boolean(step.hideActions);
  $('#next').textContent = step.nextLabel ?? 'Weiter';
  $('#skip').hidden = !step.skippable;
  step.enter?.();
  updateNextButton();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (push) history.pushState({ step: current }, '', `#${step.id}`);
  track('pv_step', { step: step.id });
}

const goToId = (id) => goTo(STEPS.findIndex((s) => s.id === id));

function updateNextButton() {
  const step = STEPS[current];
  $('#next').disabled = step.canNext ? !step.canNext() : false;
}

async function onNext() {
  const step = STEPS[current];
  if (step.canNext && !step.canNext()) return;
  const btn = $('#next');
  btn.disabled = true;
  try {
    if (step.next && (await step.next()) === false) return;
    goTo(current + 1);
  } finally {
    updateNextButton();
  }
}

// Android-Zurück-Taste / Browser-Zurück soll einen Schritt zurück gehen, nicht die Seite verlassen.
window.addEventListener('popstate', (e) => {
  if (STEPS[current].hideActions) return history.pushState({ step: current }, '', `#${STEPS[current].id}`);
  goTo(e.state?.step ?? 0, { push: false });
});

// ---------------------------------------------------------------------------
// Schritt 1: Kontakt + Adresse → Lead sofort speichern
// ---------------------------------------------------------------------------

let mapsReady = null; // Promise, die auflöst, wenn Google Maps geladen ist

function loadGoogleMaps(key) {
  return new Promise((resolve, reject) => {
    window.__onGoogleMapsLoaded = resolve;
    const params = new URLSearchParams({
      key,
      v: 'weekly',
      loading: 'async',
      libraries: 'places,geometry',
      language: 'de',
      region: 'DE',
      callback: '__onGoogleMapsLoaded',
    });
    const script = document.createElement('script');
    script.src = `https://maps.googleapis.com/maps/api/js?${params}`;
    script.async = true;
    script.onerror = () => reject(new Error('Google Maps konnte nicht geladen werden'));
    document.head.append(script);
  });
}

let autocompleteMounted = false;

async function enterContact() {
  if (autocompleteMounted) return;
  autocompleteMounted = true;
  if (!mapsReady) return showAddressFallback();
  try {
    await mapsReady;
    const { PlaceAutocompleteElement } = await google.maps.importLibrary('places');
    const autocomplete = new PlaceAutocompleteElement({ includedRegionCodes: ['de'] });
    autocomplete.setAttribute('placeholder', 'Straße Hausnummer, Ort');
    $('#place-autocomplete').append(autocomplete);
    autocomplete.addEventListener('gmp-select', async ({ placePrediction }) => {
      const place = placePrediction.toPlace();
      await place.fetchFields({ fields: ['formattedAddress', 'location'] });
      setAddress(place.formattedAddress, place.location.lat(), place.location.lng());
    });
  } catch (err) {
    console.error(err);
    mapsReady = null;
    showAddressFallback();
  }
}

// Ohne Google Maps: einfaches Textfeld für die Adresse.
function showAddressFallback() {
  const input = $('#address-input');
  input.hidden = false;
  input.addEventListener('input', () => {
    state.address = { formatted: input.value.trim() };
    updateNextButton();
  });
}

function setAddress(formatted, lat, lng) {
  state.address = { formatted, lat, lng };
  state.solar = null;
  const el = $('#selected-address');
  el.textContent = `✓ ${formatted}`;
  el.hidden = false;
  updateNextButton();
  loadSolarData(lat, lng); // im Hintergrund – liefert Ausrichtung und Neigung, wo Google Daten hat
}

$('#lead-form').addEventListener('input', updateNextButton);

function contactComplete() {
  const f = new FormData($('#lead-form'));
  return Boolean(f.get('name')?.trim() && f.get('phone')?.trim() && f.get('email')?.trim() && state.address?.formatted?.length >= 5 && f.get('consent'));
}

async function submitContact() {
  if (state.lead) return; // schon gespeichert (Kunde ist zurück- und wieder vorgegangen)
  const form = $('#lead-form');
  const data = new FormData(form);
  const errorBox = $('#form-error');
  errorBox.hidden = true;
  if (!form.reportValidity()) return false;

  const res = await postJson('/api/leads', {
    contact: { name: data.get('name'), phone: data.get('phone'), email: data.get('email') },
    address: state.address,
    consent: data.get('consent') === 'on',
    consentText: $('#consent-text').textContent.trim(),
    website: data.get('website'),
    utm: utmParams(),
    referrer: document.referrer,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    errorBox.textContent = body.error || 'Senden fehlgeschlagen. Bitte versuchen Sie es erneut.';
    errorBox.hidden = false;
    return false;
  }
  state.lead = { id: body.id, token: body.token };
  // Conversion für Google Ads / Analytics: der Lead ist ab hier gesichert.
  track('pv_lead_submitted');
}

function utmParams() {
  const p = new URLSearchParams(location.search);
  return Object.fromEntries(['source', 'medium', 'campaign', 'term', 'content'].map((k) => [k, p.get(`utm_${k}`) || '']));
}

async function loadSolarData(lat, lng) {
  if (!state.config.solarEnabled || lat === undefined) return;
  try {
    const data = await (await api(`/api/solar?lat=${lat}&lng=${lng}`)).json();
    if (!data.found || state.address?.lat !== lat) return;
    state.solar = data;
    // Größte Dachfläche als Vorschlag für Ausrichtung und Neigung
    const main = [...data.segments].sort((a, b) => b.areaM2 - a.areaM2)[0];
    if (!state.touched.azimuth) state.azimuthDeg = (Math.round(main.azimuthDeg / 45) * 45) % 360;
    if (!state.touched.tilt && !state.ai.side) state.tiltDeg = Math.round(Math.max(5, Math.min(60, main.tiltDeg)));
    if (STEPS[current].id === 'orientation') enterOrientation();
  } catch {
    /* Solar-Daten sind optional */
  }
}

// ---------------------------------------------------------------------------
// Schritt 2: Ausrichtung (Google-Satellitenbild + Kompass)
// ---------------------------------------------------------------------------

let map;

async function enterOrientation() {
  const notice = $('#solar-found');
  if (state.solar) {
    notice.innerHTML = `<b>Google hat Ihr Dach erkannt.</b> Die größte Dachfläche zeigt nach <b>${esc(directionName(state.azimuthDeg))}</b> – bitte prüfen.`;
    notice.hidden = false;
  }
  renderCompass();
  if (!mapsReady || state.address?.lat === undefined) return;
  try {
    await mapsReady;
    const center = { lat: state.address.lat, lng: state.address.lng };
    $('#map').hidden = false;
    if (!map) {
      map = new google.maps.Map($('#map'), {
        center,
        zoom: 20,
        mapTypeId: 'satellite',
        tilt: 0, // senkrechte Draufsicht, Norden ist oben
        disableDefaultUI: true,
        zoomControl: true,
        gestureHandling: 'greedy',
        clickableIcons: false,
      });
    } else {
      map.setCenter(center);
    }
  } catch {
    $('#map').hidden = true;
  }
}

const DIRECTIONS = [
  ['N', 0], ['NO', 45], ['O', 90], ['SO', 135], ['S', 180], ['SW', 225], ['W', 270], ['NW', 315],
];

function renderCompass() {
  $('#compass').innerHTML = DIRECTIONS.map(([label, az]) => {
    const rad = (az * Math.PI) / 180;
    const x = 50 + 38 * Math.sin(rad);
    const y = 50 - 38 * Math.cos(rad);
    return `<button type="button" class="choice" data-az="${az}" style="left:${x}%;top:${y}%" aria-pressed="${az === state.azimuthDeg}" aria-label="${directionName(az)}">${label}</button>`;
  }).join('');
}

$('#compass').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-az]');
  if (!btn) return;
  state.azimuthDeg = Number(btn.dataset.az);
  state.touched.azimuth = true;
  renderCompass();
});

function directionName(az) {
  const names = ['Nord', 'Nordost', 'Ost', 'Südost', 'Süd', 'Südwest', 'West', 'Nordwest'];
  return names[Math.round((((az % 360) + 360) % 360) / 45) % 8];
}

// Handy-Kompass: iOS liefert webkitCompassHeading, Android das Ereignis "deviceorientationabsolute".
let compassHandler = null;
$('#use-compass').addEventListener('click', async () => {
  if (compassHandler) return stopCompass();
  try {
    if (typeof DeviceOrientationEvent?.requestPermission === 'function') {
      if ((await DeviceOrientationEvent.requestPermission()) !== 'granted') return;
    }
  } catch {
    return;
  }
  compassHandler = (e) => {
    const heading = e.webkitCompassHeading ?? (e.absolute && e.alpha != null ? 360 - e.alpha : null);
    if (heading == null) return;
    state.azimuthDeg = (Math.round(heading / 45) * 45) % 360;
    state.touched.azimuth = true;
    renderCompass();
  };
  window.addEventListener('deviceorientationabsolute', compassHandler);
  window.addEventListener('deviceorientation', compassHandler);
  $('#compass-help').hidden = false;
  $('#use-compass').textContent = '✓ Richtung übernehmen';
});

function stopCompass() {
  window.removeEventListener('deviceorientationabsolute', compassHandler);
  window.removeEventListener('deviceorientation', compassHandler);
  compassHandler = null;
  $('#compass-help').hidden = true;
  $('#use-compass').textContent = '🧭 Mit Handy-Kompass bestimmen';
}

// ---------------------------------------------------------------------------
// Schritte 3 + 4: Kamera mit Drahtgitter
// ---------------------------------------------------------------------------

// Hilfslinien im Kamerabild (Koordinaten 300 × 400, Hochformat)
const OVERLAYS = {
  side: `
    <line x1="10" y1="335" x2="290" y2="335" class="guide-dash"/>
    <polygon points="45,225 150,110 255,225" class="guide"/>
    <rect x="65" y="225" width="170" height="110" class="guide-thin"/>
    <line x1="150" y1="110" x2="150" y2="225" class="guide-thin"/>
    <line x1="45" y1="225" x2="255" y2="225" class="guide-thin"/>
    <text x="150" y="95" class="guide-text">Giebel ins Dreieck</text>
    <text x="150" y="358" class="guide-text">Boden auf diese Linie</text>`,
  front: `
    <polygon points="30,130 270,130 285,290 15,290" class="guide"/>
    ${[1, 2, 3, 4, 5, 6, 7].map((i) => `<line x1="${30 + i * 30}" y1="130" x2="${15 + i * 33.75}" y2="290" class="guide-thin"/>`).join('')}
    ${[1, 2, 3].map((i) => `<line x1="${30 - i * 3.75}" y1="${130 + i * 40}" x2="${270 + i * 3.75}" y2="${130 + i * 40}" class="guide-thin"/>`).join('')}
    <text x="150" y="118" class="guide-text">First</text>
    <text x="150" y="312" class="guide-text">Dachrinne / Traufe</text>`,
};

let activeStream = null;
const cameraUi = {};

function mountCamera(kind) {
  if (cameraUi[kind]) return cameraUi[kind];
  const container = document.querySelector(`.camera[data-kind="${kind}"]`);
  container.append($('#camera-template').content.cloneNode(true));
  const ui = {
    video: $('video', container),
    photo: $('.cam-photo', container),
    placeholder: $('.cam-placeholder', container),
    shoot: $('[data-action="shoot"]', container),
    retake: $('[data-action="retake"]', container),
    upload: $('input[type=file]', container),
    status: $('.cam-status', container),
  };
  $('.cam-overlay', container).innerHTML = OVERLAYS[kind];
  ui.shoot.addEventListener('click', () => captureFromVideo(kind));
  ui.retake.addEventListener('click', () => {
    delete state.photos[kind];
    showLive(kind);
    startCamera(kind);
    updateNextButton();
  });
  ui.upload.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (file) usePhoto(kind, await resizeImage(file, 1568));
    e.target.value = '';
  });
  cameraUi[kind] = ui;
  return ui;
}

async function startCamera(kind) {
  const ui = mountCamera(kind);
  if (state.photos[kind]) return showPhoto(kind);
  stopCamera();
  showLive(kind);
  if (!navigator.mediaDevices?.getUserMedia) return cameraUnavailable(kind);
  try {
    activeStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      audio: false,
    });
    if (STEPS[current].id !== `photo-${kind}`) return stopCamera(); // Kunde ist inzwischen weiter
    ui.video.srcObject = activeStream;
    ui.placeholder.hidden = true;
    ui.shoot.disabled = false;
  } catch {
    cameraUnavailable(kind);
  }
}

function stopCamera() {
  activeStream?.getTracks().forEach((t) => t.stop());
  activeStream = null;
}

// Ohne Kamerazugriff (abgelehnt, alter Browser, iframe ohne Erlaubnis): Foto über die Handy-Kamera-App
function cameraUnavailable(kind) {
  const ui = cameraUi[kind];
  ui.placeholder.innerHTML = '<span>&#128247;</span><br>Tippen Sie unten auf „Foto aus Galerie“ – dort können Sie auch die Kamera öffnen. Orientieren Sie sich am Raster.';
  ui.shoot.disabled = true;
  ui.upload.setAttribute('capture', 'environment');
}

function showLive(kind) {
  const ui = cameraUi[kind];
  ui.video.hidden = false;
  ui.photo.hidden = true;
  ui.shoot.hidden = false;
  ui.retake.hidden = true;
  ui.shoot.disabled = true;
  ui.placeholder.hidden = false;
  ui.status.textContent = '';
}

function showPhoto(kind) {
  const ui = cameraUi[kind];
  ui.photo.src = state.photos[kind];
  ui.photo.hidden = false;
  ui.video.hidden = true;
  ui.placeholder.hidden = true;
  ui.shoot.hidden = true;
  ui.retake.hidden = false;
}

function captureFromVideo(kind) {
  const { video } = cameraUi[kind];
  if (!video.videoWidth) return;
  const scale = Math.min(1, 1568 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  usePhoto(kind, canvas.toDataURL('image/jpeg', 0.85));
}

function usePhoto(kind, dataUrl) {
  state.photos[kind] = dataUrl;
  stopCamera();
  showPhoto(kind);
  $('#skip').hidden = true;
  updateNextButton();
  track('pv_photo_taken', { kind });
  if (state.config.aiEnabled) analyzePhoto(kind, dataUrl);
  else cameraUi[kind].status.textContent = '✓ Foto gespeichert – wir werten es für Ihre Planung aus.';
}

async function resizeImage(file, maxSize) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, maxSize / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Die Analyse läuft im Hintergrund – der Kunde kann währenddessen schon weitermachen.
function analyzePhoto(kind, dataUrl) {
  const status = cameraUi[kind].status;
  status.textContent = kind === 'side' ? 'KI misst die Dachneigung …' : 'KI zählt die Ziegel …';
  const job = (async () => {
    try {
      const res = await postJson('/api/analyze-photo', { kind, imageBase64: dataUrl.split(',')[1], mediaType: 'image/jpeg' });
      const ai = await res.json();
      if (!res.ok) throw new Error(ai.error);
      if (state.photos[kind] !== dataUrl) return; // inzwischen neu fotografiert
      state.ai[kind] = ai;
      applyAi(kind, ai);
      status.textContent = ai.isBuildingPhoto ? `✓ ${ai.customerMessage}` : `Kein Dach erkannt. ${ai.customerMessage}`;
    } catch (err) {
      status.textContent = `${err.message || 'Analyse nicht möglich'} – Sie können die Werte gleich selbst eintragen.`;
    } finally {
      delete state.aiPending[kind];
      if (STEPS[current].id === 'roof') enterRoof();
    }
  })();
  state.aiPending[kind] = job;
}

function applyAi(kind, ai) {
  if (!ai.isBuildingPhoto) return;
  if (ai.roofType && !state.touched.roofType) state.roofType = ai.roofType;
  if (kind === 'side' && ai.pitchDeg && !state.touched.tilt && ai.roofType !== 'flachdach') {
    state.tiltDeg = Math.max(5, Math.min(60, ai.pitchDeg));
  }
  if (kind === 'front') {
    if (ai.tilesHorizontal && !state.touched.tiles) state.tilesHorizontal = ai.tilesHorizontal;
    if (ai.tilesVertical && !state.touched.tiles) state.tilesVertical = ai.tilesVertical;
    if (!state.touched.obstructions) state.obstructionLevel = ai.obstructionLevel;
  }
}

// ---------------------------------------------------------------------------
// Schritt 5: Dach prüfen + Live-Modulbelegung
// ---------------------------------------------------------------------------

const ROOF_ICONS = {
  satteldach: '<path d="M4 30 L24 10 L44 30" /><path d="M8 30 V40 H40 V30" />',
  pultdach: '<path d="M4 22 L44 12" /><path d="M8 21 V40 H40 V13" />',
  walmdach: '<path d="M4 30 L16 14 H32 L44 30 Z" /><path d="M8 30 V40 H40 V30" />',
  flachdach: '<path d="M4 18 H44" /><path d="M8 18 V40 H40 V18" />',
};

function enterRoof() {
  const pending = Object.keys(state.aiPending);
  const status = $('#ai-status');
  status.hidden = pending.length === 0;
  status.className = 'ai-status loading';
  status.textContent = pending.includes('front') ? 'KI zählt noch die Ziegel – einen Moment …' : 'KI misst noch die Dachneigung …';

  $('#roof-types').innerHTML = Object.entries(state.config.roofTypes)
    .map(
      ([key, label]) => `
      <button type="button" class="choice" data-roof="${key}" aria-pressed="${key === state.roofType}">
        <svg width="48" height="44" viewBox="0 0 48 44" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round">${ROOF_ICONS[key]}</svg>
        ${esc(label)}
      </button>`,
    )
    .join('');
  $('#tilt-input').value = state.tiltDeg;
  $('#tilt-value').textContent = `${state.tiltDeg}°`;
  $('#tilt-ai').hidden = !(state.ai.side?.pitchDeg && !state.touched.tilt);
  $('#tiles-h').value = state.tilesHorizontal;
  $('#tiles-v').value = state.tilesVertical;
  $('#tiles-ai').hidden = !(state.ai.front?.tilesHorizontal && !state.touched.tiles);
  $('#tile-w').value = state.tileWidthCm;
  $('#tile-l').value = state.tileLengthCm;
  $('#tile-w-value').textContent = `${fmt(state.tileWidthCm, 1)} cm`;
  $('#tile-l-value').textContent = `${fmt(state.tileLengthCm, 1)} cm`;
  $('#obstructions').value = String(state.obstructionLevel);
  refreshPreview();
}

function roofComplete() {
  return state.roofType === 'flachdach' ? Boolean(state.solar) : (state.tilesHorizontal > 0 && state.tilesVertical > 0) || Boolean(state.solar);
}

$('#roof-types').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-roof]');
  if (!btn) return;
  state.roofType = btn.dataset.roof;
  state.touched.roofType = true;
  enterRoof();
});

$('#tilt-input').addEventListener('input', (e) => {
  state.tiltDeg = Number(e.target.value);
  state.touched.tilt = true;
  $('#tilt-value').textContent = `${state.tiltDeg}°`;
  $('#tilt-ai').hidden = true;
  refreshPreview();
});

function onTilesChanged() {
  state.tilesHorizontal = Math.max(0, Number($('#tiles-h').value) || 0);
  state.tilesVertical = Math.max(0, Number($('#tiles-v').value) || 0);
  state.touched.tiles = true;
  $('#tiles-ai').hidden = true;
  refreshPreview();
  updateNextButton();
}
$('#tiles-h').addEventListener('input', onTilesChanged);
$('#tiles-v').addEventListener('input', onTilesChanged);
document.querySelectorAll('[data-step-for]').forEach((btn) =>
  btn.addEventListener('click', () => {
    const input = $(`#${btn.dataset.stepFor}`);
    input.value = Math.max(0, (Number(input.value) || 0) + Number(btn.dataset.delta));
    onTilesChanged();
  }),
);
$('#tile-w').addEventListener('input', (e) => {
  state.tileWidthCm = Number(e.target.value);
  $('#tile-w-value').textContent = `${fmt(state.tileWidthCm, 1)} cm`;
  refreshPreview();
});
$('#tile-l').addEventListener('input', (e) => {
  state.tileLengthCm = Number(e.target.value);
  $('#tile-l-value').textContent = `${fmt(state.tileLengthCm, 1)} cm`;
  refreshPreview();
});
$('#obstructions').addEventListener('change', (e) => {
  state.obstructionLevel = Number(e.target.value);
  state.touched.obstructions = true;
  refreshPreview();
});
$('#need-visit').addEventListener('click', () => {
  track('pv_visit_requested');
  goToId('visit');
});

function roofInput() {
  const useTiles = state.tilesHorizontal > 0 && state.tilesVertical > 0 && state.roofType !== 'flachdach';
  return {
    roofType: state.roofType,
    tiltDeg: state.tiltDeg,
    azimuthDeg: state.azimuthDeg,
    tilesHorizontal: state.tilesHorizontal,
    tilesVertical: state.tilesVertical,
    tileWidthCm: state.tileWidthCm,
    tileLengthCm: state.tileLengthCm,
    obstructionLevel: state.obstructionLevel,
    segments: !useTiles && state.solar ? state.solar.segments : undefined,
    persons: state.persons,
    annualConsumptionKwh: state.annualConsumptionKwh,
    storage: state.storage,
    wallbox: state.wallbox,
    heatPump: state.heatPump,
  };
}

// Vorschau neu berechnen – entprellt, damit beim Schieben nicht jede Zwischenstellung zum Server geht
let previewTimer;
let previewSeq = 0;
function refreshPreview() {
  const w = (state.tilesHorizontal * state.tileWidthCm) / 100;
  const l = (state.tilesVertical * state.tileLengthCm) / 100;
  $('#roof-size').textContent = w && l ? `Dachfläche ca. ${fmt(w, 1)} m breit × ${fmt(l, 1)} m lang (auf der Schräge)` : '';
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    if (!roofComplete()) {
      $('#layout-preview').innerHTML = '<p class="hint">Tragen Sie die gezählten Ziegel ein – dann sehen Sie hier Ihre Modulbelegung.</p>';
      return;
    }
    const seq = ++previewSeq;
    const res = await postJson('/api/calculate', roofInput());
    if (!res.ok || seq !== previewSeq) return;
    state.preview = await res.json();
    renderPreview(state.preview);
  }, 250);
}

function renderPreview(r) {
  const face = r.faces.find((f) => f.photographed && f.layout) ?? r.faces.find((f) => f.layout);
  $('#layout-preview').innerHTML = `
    ${face ? layoutSvg(face) : ''}
    <div class="preview-kpis"><b>${r.modules} Module</b><span>${fmt(r.kwp, 1)} kWp</span><span>${fmt(r.yieldKwh)} kWh/Jahr</span></div>
    ${r.faces.some((f) => f.layout && !f.photographed) ? '<p class="small">Die Rückseite ist ebenfalls gut ausgerichtet und wird mit belegt.</p>' : ''}
    ${r.faces.length && !r.faces.some((f) => f.used) ? '<p class="small">Diese Ausrichtung bringt wenig Ertrag – wir beraten Sie gern zu Alternativen.</p>' : ''}`;
}

/** Zeichnet eine Dachfläche mit Modulen (Ansicht frontal, Traufe unten). */
function layoutSvg(face) {
  const { layout } = face;
  const W = layout.widthM;
  const L = layout.slopeLengthM;
  const inset = layout.hip ? Math.min(W / 2 - 0.1, L * Math.cos((layout.pitchDeg * Math.PI) / 180)) : 0;
  const pad = 0.4;
  const roof = `${0},${L} ${W},${L} ${W - inset},0 ${inset},0`;
  const modules = layout.rows
    .flatMap((row) =>
      Array.from({ length: row.count }, (_, i) => {
        const x = row.x + i * (layout.moduleW + layout.gapM);
        const y = L - row.y - layout.moduleH;
        return `<rect x="${x.toFixed(3)}" y="${y.toFixed(3)}" width="${layout.moduleW}" height="${layout.moduleH}" class="pv-module"/>`;
      }),
    )
    .join('');
  return `
    <svg class="layout-svg" viewBox="${-pad} ${-pad} ${W + 2 * pad} ${L + 2 * pad + 0.6}" role="img"
         aria-label="Modulbelegung: ${layout.modules} Module auf ${fmt(W, 1)} × ${fmt(L, 1)} m">
      <polygon points="${roof}" class="roof-face"/>
      ${modules}
      <text x="${W / 2}" y="${L + 0.55}" class="dim-text">${fmt(W, 1)} m · ${esc(face.direction)} · ${layout.orientation === 'quer' ? 'Module quer' : 'Module hochkant'}</text>
    </svg>`;
}

// ---------------------------------------------------------------------------
// Schritt 6: Verbrauch + Planung abschicken
// ---------------------------------------------------------------------------

$('#persons').innerHTML = [1, 2, 3, 4, 5]
  .map((p) => `<button type="button" class="choice" data-persons="${p}" aria-pressed="${p === state.persons}">${p}${p === 5 ? '+' : ''}</button>`)
  .join('');
$('#persons').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-persons]');
  if (!btn) return;
  state.persons = Number(btn.dataset.persons);
  document.querySelectorAll('[data-persons]').forEach((b) => b.setAttribute('aria-pressed', b === btn));
});
$('#consumption-input').addEventListener('input', (e) => (state.annualConsumptionKwh = Number(e.target.value) || 0));
$('#opt-storage').addEventListener('change', (e) => (state.storage = e.target.checked));
$('#opt-wallbox').addEventListener('change', (e) => (state.wallbox = e.target.checked));
$('#opt-heatpump').addEventListener('change', (e) => (state.heatPump = e.target.checked));

async function submitPlanning() {
  stopCompass();
  const photos = Object.fromEntries(Object.entries(state.photos).map(([k, v]) => [k, v.split(',')[1]]));
  const res = await postJson(
    `/api/leads/${encodeURIComponent(state.lead.id)}/planning`,
    { roof: roofInput(), aiAnalysis: state.ai, photos },
    { 'x-lead-token': state.lead.token },
    'PUT',
  );
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    alert(body.error || 'Senden fehlgeschlagen. Bitte versuchen Sie es erneut.');
    return false;
  }
  state.result = body.result;
  track('pv_planning_completed', { kwp: state.result.kwp, modules: state.result.modules });
}

// ---------------------------------------------------------------------------
// Schritt 7: Ergebnis
// ---------------------------------------------------------------------------

function renderFullResult() {
  const r = state.result;
  const faces = r.faces.filter((f) => f.layout);
  const bom = r.bom;
  $('#full-result').innerHTML = `
    ${faces.map((f) => `<div class="card">${layoutSvg(f)}<p class="small center">${esc(f.direction)}seite · ${f.modules} Module · ${fmt(f.yieldKwh)} kWh/Jahr</p></div>`).join('')}
    <div class="kpis">
      <div class="kpi"><b>${r.modules}</b>Module</div>
      <div class="kpi"><b>${fmt(r.kwp, 1)} kWp</b>Leistung</div>
      <div class="kpi"><b>${fmt(r.yieldKwh)} kWh</b>Ertrag pro Jahr</div>
      <div class="kpi"><b>${eur(r.savingsPerYearEur)}</b>Ersparnis pro Jahr</div>
      <div class="kpi"><b>${eur(r.investmentEur)}</b>Investition (ca.)</div>
      <div class="kpi"><b>${r.paybackYears != null ? fmt(r.paybackYears, 1) : '–'} Jahre</b>Amortisation</div>
    </div>
    <div class="card">
      <strong>Ihre Komponenten</strong>
      <dl>
        <dt>Module</dt><dd>${r.modules} × ${esc(r.product.module)} (${esc(r.product.moduleSize)}, ${r.product.moduleWp} Wp)</dd>
        <dt>Montage</dt><dd>${esc(r.product.mounting)}</dd>
        ${bom ? `<dt>Schienen</dt><dd>ca. ${fmt(bom.railLengthM, 1)} m</dd><dt>Dachhaken</dt><dd>ca. ${bom.roofHooks}</dd><dt>Klemmen</dt><dd>${bom.midClamps} Mittel-, ${bom.endClamps} Endklemmen</dd>` : ''}
        ${r.storageKwh ? `<dt>Speicher</dt><dd>${r.storageKwh} kWh empfohlen</dd>` : ''}
        <dt>Unabhängigkeit</dt><dd>ca. ${r.autarkyPercent} %</dd>
        <dt>CO₂-Einsparung</dt><dd>${fmt(r.co2SavedKgPerYear / 1000, 1)} t pro Jahr</dd>
      </dl>
    </div>`;
}

// ---------------------------------------------------------------------------
// Tracking: Google Tag Manager (dataLayer) + Nachricht an die Elternseite (iframe-Einbettung)
// ---------------------------------------------------------------------------

function track(event, data = {}) {
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ event, ...data });
  if (window.parent !== window) window.parent.postMessage({ type: 'pv-dachcheck', event, ...data }, '*');
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function init() {
  state.config = await (await api('/api/config')).json();
  if (state.config.company?.name) $('#brand').textContent = `${state.config.company.name} · Solar-Check`;
  if (state.config.company?.privacyUrl) $('#privacy-link').href = state.config.company.privacyUrl;
  if (state.config.tile) {
    state.tileWidthCm = state.config.tile.widthCm;
    state.tileLengthCm = state.config.tile.lengthCm;
  }
  if (state.config.mapsKey) {
    mapsReady = loadGoogleMaps(state.config.mapsKey);
    mapsReady.catch((err) => console.error(err)); // Fehler wird in enterContact() behandelt
  }

  $('#next').addEventListener('click', onNext);
  $('#skip').addEventListener('click', () => goTo(current + 1));
  $('#back').addEventListener('click', () => history.back());
  history.replaceState({ step: 0 }, '', '#start');
  // Offline-Fähigkeit + „Zum Startbildschirm hinzufügen“ (PWA). In einer echten App nicht nötig.
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  goTo(0, { push: false });
}

init();
