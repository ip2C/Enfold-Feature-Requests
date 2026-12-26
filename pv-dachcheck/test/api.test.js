import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Testumgebung vor dem Import des Servers setzen (config liest die Variablen beim Laden).
const dataDir = await mkdtemp(path.join(tmpdir(), 'pv-test-'));
process.env.DATA_DIR = dataDir;
process.env.ADMIN_TOKEN = 'test-token';
process.env.APP_ORIGINS = 'capacitor://localhost';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.SMTP_HOST;

const { app } = await import('../server/index.js');
let server;
let base;

before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server.close();
  await rm(dataDir, { recursive: true, force: true });
});

const post = (url, body) =>
  fetch(base + url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

const validLead = {
  contact: { name: 'Erika Muster', email: 'erika@example.com', phone: '0170 1234567' },
  consent: true,
  address: { formatted: 'Musterstraße 1, 71634 Ludwigsburg', lat: 48.89, lng: 9.19 },
};
const roof = { roofType: 'satteldach', tilesHorizontal: 50, tilesVertical: 18, tiltDeg: 40, azimuthDeg: 180, persons: 4, storage: true };
// kleinstes gültiges JPEG-ähnliches Bild: Signatur FF D8 FF + Füllbytes
const fakeJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 1)]).toString('base64');

test('GET /api/config meldet deaktivierte KI ohne API-Key', async () => {
  const cfg = await (await fetch(`${base}/api/config`)).json();
  assert.equal(cfg.aiEnabled, false);
  assert.ok(cfg.roofTypes.satteldach);
  assert.equal(cfg.tile.widthCm, 23);
});

test('POST /api/calculate rechnet mit Ziegeln und begrenzt unsinnige Eingaben', async () => {
  const r = await (await post('/api/calculate', { ...roof, tilesHorizontal: 1e9, roofType: '<script>' })).json();
  assert.equal(r.roofType, 'satteldach');
  assert.equal(r.method, 'ziegel');
  assert.ok(r.bom.modules === r.modules);
});

test('POST /api/leads verlangt Einwilligung, Telefon und Adresse', async () => {
  assert.equal((await post('/api/leads', { ...validLead, consent: false })).status, 400);
  assert.equal((await post('/api/leads', { ...validLead, contact: { ...validLead.contact, phone: '' } })).status, 400);
  assert.equal((await post('/api/leads', { ...validLead, address: {} })).status, 400);
});

test('Lead wird sofort gespeichert, Planung mit Token nachgereicht', async () => {
  const res = await post('/api/leads', validLead);
  assert.equal(res.status, 201);
  const { id, token } = await res.json();
  assert.ok(id && token);

  const auth = { authorization: 'Bearer test-token' };
  let { leads } = await (await fetch(`${base}/api/admin/leads`, { headers: auth })).json();
  let lead = leads.find((l) => l.id === id);
  assert.equal(lead.stage, 'kontakt');
  assert.equal(lead.tokenHash, undefined, 'Token-Hash darf nicht ausgeliefert werden');

  const put = (headers, body) =>
    fetch(`${base}/api/leads/${id}/planning`, { method: 'PUT', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  // Ohne bzw. mit falschem Token: kein Zugriff
  assert.equal((await put({}, { roof })).status, 404);
  assert.equal((await put({ 'x-lead-token': 'falsch' }, { roof })).status, 404);

  const planned = await put({ 'x-lead-token': token }, { roof, result: { kwp: 9999 }, photos: { front: fakeJpeg, side: 'kein-bild' } });
  assert.equal(planned.status, 200);
  const { result } = await planned.json();
  assert.ok(result.kwp < 100, 'Ergebnis aus dem Browser darf nicht übernommen werden');

  ({ leads } = await (await fetch(`${base}/api/admin/leads`, { headers: auth })).json());
  lead = leads.find((l) => l.id === id);
  assert.equal(lead.stage, 'geplant');
  assert.deepEqual(lead.photos, { front: true });
  assert.equal(lead.score.grade, 'A');

  const photo = await fetch(`${base}/api/admin/leads/${id}/photos/front`, { headers: auth });
  assert.equal(photo.status, 200);
  assert.equal((await fetch(`${base}/api/admin/leads/${id}/photos/front`)).status, 401);

  const patched = await fetch(`${base}/api/admin/leads/${id}`, {
    method: 'PATCH',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ status: 'kontaktiert', notes: 'Termin Do 10 Uhr' }),
  });
  const patchedLead = await patched.json();
  assert.equal(patchedLead.status, 'kontaktiert');
  assert.equal(patchedLead.tokenHash, undefined);

  const csv = await (await fetch(`${base}/api/admin/leads.csv`, { headers: auth })).text();
  assert.ok(csv.includes('Erika Muster') && csv.includes('Planung fertig'));
});

test('Honeypot: Bot-Anfragen werden still verworfen', async () => {
  const before = (await (await fetch(`${base}/api/admin/leads`, { headers: { authorization: 'Bearer test-token' } })).json()).leads.length;
  const res = await post('/api/leads', { ...validLead, website: 'http://spam' });
  assert.equal(res.status, 201);
  const after = (await (await fetch(`${base}/api/admin/leads`, { headers: { authorization: 'Bearer test-token' } })).json()).leads.length;
  assert.equal(after, before);
});

test('CORS: freigegebene App darf die API nutzen, fremde Seiten nicht', async () => {
  const allowed = await fetch(`${base}/api/config`, { headers: { origin: 'capacitor://localhost' } });
  assert.equal(allowed.headers.get('access-control-allow-origin'), 'capacitor://localhost');
  const preflight = await fetch(`${base}/api/leads`, { method: 'OPTIONS', headers: { origin: 'capacitor://localhost' } });
  assert.equal(preflight.status, 204);
  const foreign = await fetch(`${base}/api/config`, { headers: { origin: 'https://evil.example' } });
  assert.equal(foreign.headers.get('access-control-allow-origin'), null);
});
