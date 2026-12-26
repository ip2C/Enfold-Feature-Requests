// Modulbelegung einer Dachfläche + Vorab-Stückliste für das K2-Montagesystem.
// Reine Funktionen – getestet in test/roof-layout.test.js.
//
// Koordinaten auf der Dachfläche (so, wie man frontal auf das Dach schaut):
//   x = entlang der Traufe (von links nach rechts), y = die Dachschräge hinauf (Traufe = 0, First = oben).
// Alle Maße in Metern.

const EPS = 1e-9;

/**
 * Dachmaße aus der Ziegelzählung.
 * Breite = Ziegel nebeneinander × Deckbreite, Länge = Ziegelreihen × Decklänge.
 */
export function faceSizeFromTiles({ tilesHorizontal, tilesVertical, tileWidthCm, tileLengthCm }) {
  return {
    widthM: (tilesHorizontal * tileWidthCm) / 100,
    slopeLengthM: (tilesVertical * tileLengthCm) / 100,
  };
}

/**
 * Belegt eine Dachfläche reihenweise mit Modulen. Probiert Hochformat und Querformat
 * und nimmt die Variante mit mehr Modulen.
 *
 * Walmdach: Die Fläche ist ein Trapez. Bei gleicher Neigung aller Flächen verläuft der Grat
 * im Grundriss unter 45°: in der Höhe d (auf der Schräge gemessen) fehlen links und rechts
 * jeweils d × cos(Neigung) Breite.
 */
export function layoutFace({ widthM, slopeLengthM, pitchDeg = 35, hip = false, module, gapM, margins }) {
  const cosPitch = Math.cos((pitchDeg * Math.PI) / 180);
  const variants = [
    { orientation: 'hochkant', w: module.widthM, h: module.heightM },
    { orientation: 'quer', w: module.heightM, h: module.widthM },
  ].map(({ orientation, w, h }) => {
    const rows = [];
    let y = margins.eaveM;
    while (y + h <= slopeLengthM - margins.ridgeM + EPS) {
      const inset = hip ? (y + h) * cosPitch : 0; // oberer Rand der Reihe ist die engste Stelle
      const available = widthM - 2 * (margins.sideM + inset);
      const count = available + EPS >= w ? Math.floor((available + gapM + EPS) / (w + gapM)) : 0;
      if (count === 0) break;
      const rowWidth = count * w + (count - 1) * gapM;
      rows.push({ count, x: (widthM - rowWidth) / 2, y, rowWidth });
      y += h + gapM;
    }
    return { orientation, moduleW: w, moduleH: h, rows, modules: rows.reduce((s, r) => s + r.count, 0) };
  });

  const best = variants[1].modules > variants[0].modules ? variants[1] : variants[0];
  return { ...best, widthM, slopeLengthM, hip, pitchDeg, gapM };
}

/** Entfernt Module von oben (Gauben, Dachfenster, Schornstein liegen meist im oberen Bereich). */
export function removeModules(layout, count) {
  let toRemove = Math.min(count, layout.modules);
  const rows = layout.rows.map((r) => ({ ...r }));
  for (let i = rows.length - 1; i >= 0 && toRemove > 0; i--) {
    const take = Math.min(rows[i].count, toRemove);
    rows[i].count -= take;
    rows[i].rowWidth = rows[i].count * layout.moduleW + Math.max(0, rows[i].count - 1) * layout.gapM;
    toRemove -= take;
  }
  const kept = rows.filter((r) => r.count > 0).map((r) => ({ ...r, x: (layout.widthM - r.rowWidth) / 2 }));
  return { ...layout, rows: kept, modules: kept.reduce((s, r) => s + r.count, 0) };
}

/**
 * Vorab-Stückliste K2 (Aufdach auf Ziegel): je Modulreihe zwei durchgehende Schienen,
 * Dachhaken im Abstand hookSpacingM, Mittelklemmen zwischen den Modulen, Endklemmen außen.
 * Eine Schätzung für das Angebot – die Statik (Schnee-/Windlast, Sparrenabstand) prüft die Planung.
 */
export function k2BillOfMaterials(layouts, { hookSpacingM, railOverhangM = 0.05 }) {
  const bom = { modules: 0, railLengthM: 0, roofHooks: 0, midClamps: 0, endClamps: 0, rows: 0 };
  for (const layout of layouts) {
    for (const row of layout.rows) {
      const railLength = row.rowWidth + 2 * railOverhangM;
      bom.modules += row.count;
      bom.rows += 1;
      bom.railLengthM += 2 * railLength;
      bom.roofHooks += 2 * (Math.ceil(railLength / hookSpacingM) + 1);
      bom.midClamps += 2 * (row.count - 1);
      bom.endClamps += 4;
    }
  }
  bom.railLengthM = Math.round(bom.railLengthM * 10) / 10;
  return bom;
}
