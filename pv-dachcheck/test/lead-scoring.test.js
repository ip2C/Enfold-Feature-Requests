import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreLead } from '../server/lead-scoring.js';

const contact = { name: 'Erika Muster', phone: '0170 1234567', email: 'erika@example.com' };

test('Fertige Planung mit großem Süddach und Fotos = A-Lead', () => {
  const s = scoreLead({ result: { kwp: 12, modules: 27, orientationFactor: 0.97, method: 'ziegel' }, contact, extras: { storage: true }, photoCount: 2 });
  assert.equal(s.grade, 'A');
  assert.ok(s.score <= 100);
});

test('Nur Kontakt ohne Planung = C-Lead mit Hinweis auf Rückruf', () => {
  const s = scoreLead({ result: null, contact });
  assert.equal(s.grade, 'C');
  assert.ok(s.reasons.some((r) => r.includes('noch offen')));
});
