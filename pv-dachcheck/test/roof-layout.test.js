import { test } from 'node:test';
import assert from 'node:assert/strict';
import { faceSizeFromTiles, k2BillOfMaterials, layoutFace, removeModules } from '../server/roof-layout.js';

const module = { widthM: 1.135, heightM: 1.8 };
const margins = { sideM: 0.3, ridgeM: 0.3, eaveM: 0.3 };

test('Dachmaße aus Ziegeln: 50 × 23 cm breit, 18 × 32 cm lang', () => {
  const { widthM, slopeLengthM } = faceSizeFromTiles({ tilesHorizontal: 50, tilesVertical: 18, tileWidthCm: 23, tileLengthCm: 32 });
  assert.equal(widthM, 11.5);
  assert.ok(Math.abs(slopeLengthM - 5.76) < 1e-9);
});

test('Belegung berücksichtigt 2 cm Klemmabstand exakt', () => {
  // Genau Platz für 3 Module hochkant: 3 × 1,135 + 2 × 0,02 = 3,445 m + 2 × 0,3 m Rand
  const layout = layoutFace({ widthM: 4.045, slopeLengthM: 2.4, pitchDeg: 35, module, gapM: 0.02, margins });
  assert.equal(layout.orientation, 'hochkant');
  assert.deepEqual(layout.rows.map((r) => r.count), [3]);
  // 1 cm weniger Breite → nur noch 2 Module
  const tight = layoutFace({ widthM: 4.035, slopeLengthM: 2.4, pitchDeg: 35, module, gapM: 0.02, margins });
  assert.equal(tight.modules, 2);
});

test('Querformat wird gewählt, wenn mehr Module passen', () => {
  const layout = layoutFace({ widthM: 11.5, slopeLengthM: 5.76, pitchDeg: 40, module, gapM: 0.02, margins });
  assert.equal(layout.orientation, 'quer');
  assert.equal(layout.modules, 24); // 4 Reihen × 6 Module
});

test('Walmdach: obere Reihen werden schmaler', () => {
  const layout = layoutFace({ widthM: 11.5, slopeLengthM: 5.76, pitchDeg: 40, hip: true, module, gapM: 0.02, margins });
  const counts = layout.rows.map((r) => r.count);
  assert.ok(counts.every((c, i) => i === 0 || c <= counts[i - 1]));
  assert.ok(layout.modules < 24);
});

test('Module sind zentriert und überlappen nicht', () => {
  const layout = layoutFace({ widthM: 9, slopeLengthM: 6, pitchDeg: 35, module, gapM: 0.02, margins });
  for (const row of layout.rows) {
    assert.ok(row.x >= margins.sideM - 1e-9);
    assert.ok(Math.abs(row.x * 2 + row.rowWidth - 9) < 1e-9);
  }
  for (let i = 1; i < layout.rows.length; i++) {
    assert.ok(layout.rows[i].y >= layout.rows[i - 1].y + layout.moduleH + 0.02 - 1e-9);
  }
});

test('Hindernisse entfernen Module von oben', () => {
  const layout = layoutFace({ widthM: 11.5, slopeLengthM: 5.76, pitchDeg: 40, module, gapM: 0.02, margins });
  const reduced = removeModules(layout, 8);
  assert.equal(reduced.modules, 16);
  assert.equal(reduced.rows.length, 3);
  assert.equal(reduced.rows[2].count, 4);
});

test('K2-Stückliste: Klemmen und Schienen je Reihe', () => {
  const layout = layoutFace({ widthM: 4.045, slopeLengthM: 2.4, pitchDeg: 35, module, gapM: 0.02, margins });
  const bom = k2BillOfMaterials([layout], { hookSpacingM: 1.2 });
  assert.equal(bom.modules, 3);
  assert.equal(bom.midClamps, 4); // 2 Schienen × 2 Fugen
  assert.equal(bom.endClamps, 4);
  assert.equal(bom.railLengthM, 7.1); // 2 × (3,445 + 0,1)
  assert.equal(bom.roofHooks, 2 * (Math.ceil(3.545 / 1.2) + 1));
});
