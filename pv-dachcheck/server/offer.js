// Angebot: Positionen aus der Planung berechnen (buildOffer, reine Funktion – getestet)
// und als PDF ausgeben (renderOfferPdf).
//
// Aufbau des Angebots:
//   Teil A – Dachseite (eigenes Gewerbe): Material nach Stückzahl, Arbeitszeit nach Stunden
//   Teil B – Elektrik & Netzanmeldung durch den Partner (IBS Solar): Pauschale nach kWp

import { existsSync, readFileSync } from 'node:fs';
import PDFDocument from 'pdfkit';

const round2 = (v) => Math.round(v * 100) / 100;
const eur = (v) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(v);
const num = (v, d = 0) => new Intl.NumberFormat('de-DE', { maximumFractionDigits: d, minimumFractionDigits: d }).format(v);

export function loadPrices(configDir) {
  const own = new URL('prices.json', configDir);
  const file = existsSync(own) ? own : new URL('prices.example.json', configDir);
  return JSON.parse(readFileSync(file, 'utf8'));
}

function item(qty, unit, text, unitPrice, extra = {}) {
  return { qty, unit, text, unitPrice, total: unitPrice == null ? null : round2(qty * unitPrice), ...extra };
}

/** Berechnet alle Positionen. Keine Seiteneffekte – gleiche Eingabe, gleiches Angebot. */
export function buildOffer({ lead, prices, partnerName, now = new Date() }) {
  const r = lead.result;
  const bom = r.bom;
  const { roof, labor, partner } = prices;

  // --- Teil A: Dachseite ---
  const material = [];
  material.push(item(r.modules, 'Stk.', `${roof.module.text}, ${r.product.moduleWp} Wp`, roof.module.price));
  if (bom) {
    material.push(item(round2(bom.railLengthM), 'm', roof.railPerM.text, roof.railPerM.price));
    material.push(item(bom.roofHooks, 'Stk.', roof.roofHook.text, roof.roofHook.price));
    material.push(item(bom.midClamps, 'Stk.', roof.midClamp.text, roof.midClamp.price));
    material.push(item(bom.endClamps, 'Stk.', roof.endClamp.text, roof.endClamp.price));
  }
  material.push(item(r.modules, 'Stk.', roof.smallPartsPerModule.text, roof.smallPartsPerModule.price));
  if (roof.scaffoldingFlat) material.push(item(1, 'psch.', roof.scaffoldingFlat.text, roof.scaffoldingFlat.price));

  // Arbeitszeit: Abrechnung nach tatsächlichen Stunden – hier nur geschätzt
  const mountingHours = Math.ceil(labor.mounting.setupHours + labor.mounting.hoursPerModule * r.modules);
  const work = [
    item(labor.planning.hours, 'Std.', labor.planning.text, labor.hourlyRate, { estimated: true }),
    item(mountingHours, 'Std.', labor.mounting.text, labor.hourlyRate, { estimated: true }),
  ];

  // --- Teil B: Partner (Elektrik & Netzanmeldung) ---
  const tier = partner.tiers.find((t) => r.kwp <= t.upToKwp);
  const partnerItems = [
    item(1, 'psch.', `${partner.text} (Anlage bis ${tier ? num(tier.upToKwp) : '–'} kWp)`, tier ? tier.price : null, {
      details: partner.services,
    }),
  ];
  if (r.storageKwh > 0 && partner.storagePerKwh) {
    partnerItems.push(item(r.storageKwh, 'kWh', partner.storagePerKwh.text, partner.storagePerKwh.price));
  }

  const sections = [
    { key: 'A', title: 'Teil A – Dachseite: Material', items: material },
    { key: 'A2', title: 'Teil A – Dachseite: Arbeitszeit (nach Aufwand)', items: work, note: labor.note },
    { key: 'B', title: `Teil B – Elektrik und Netzanmeldung durch ${partnerName}`, items: partnerItems },
  ].map((s) => ({ ...s, subtotal: round2(s.items.reduce((sum, i) => sum + (i.total ?? 0), 0)) }));

  const net = round2(sections.reduce((s, x) => s + x.subtotal, 0));
  const zeroRate = r.kwp <= prices.vat.zeroRateUpToKwp;
  const vatRate = zeroRate ? 0 : prices.vat.rate;
  const vat = round2(net * vatRate);

  const validUntil = new Date(now);
  validUntil.setDate(validUntil.getDate() + prices.validDays);
  const ymd = now.toISOString().slice(0, 10).replace(/-/g, '');

  return {
    number: `PV-${ymd}-${lead.id.slice(0, 4).toUpperCase()}`,
    date: now.toISOString(),
    validUntil: validUntil.toISOString(),
    approved: Boolean(prices.approved),
    sections,
    net,
    vatRate,
    vat,
    gross: round2(net + vat),
    vatNote: zeroRate ? prices.vat.zeroRateNote : null,
    partnerOnRequest: !tier,
  };
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

const BLUE = '#0b4f9c';
const ORANGE = '#ff8a00';
const MUTED = '#5b6b7d';
const LIGHT = '#e9f1fb';

/**
 * @returns {Promise<Buffer>}
 */
export function renderOfferPdf({ offer, lead, company, partner }) {
  const doc = new PDFDocument({ size: 'A4', margins: { top: 50, bottom: 60, left: 50, right: 50 }, bufferPages: true });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const width = doc.page.width - 100;
  const r = lead.result;

  // ---- Kopf: eigenes Logo links, Partner-Logo rechts ----
  const top = 45;
  if (company.logoFile) doc.image(company.logoFile, 50, top, { fit: [170, 55] });
  else doc.font('Helvetica-Bold').fontSize(18).fillColor(BLUE).text(company.name, 50, top + 10, { width: 260 });
  if (partner.logoFile) {
    doc.font('Helvetica').fontSize(7).fillColor(MUTED).text('in Partnerschaft mit', 395, top, { width: 150, align: 'right' });
    doc.image(partner.logoFile, 425, top + 10, { fit: [120, 40], align: 'right' });
  } else if (partner.name) {
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(`in Partnerschaft mit\n${partner.name}`, 395, top + 8, { width: 150, align: 'right' });
  }

  // ---- Absender + Empfänger ----
  doc.moveTo(50, 112).lineTo(50 + width, 112).lineWidth(2).strokeColor(ORANGE).stroke();
  doc.font('Helvetica').fontSize(7).fillColor(MUTED)
    .text([company.name, company.address].filter(Boolean).join(' · '), 50, 122, { width: 300 });
  doc.font('Helvetica').fontSize(10).fillColor('#16263a')
    .text(lead.contact.name, 50, 136)
    .text(lead.address.formatted, { width: 260 });

  doc.fontSize(9).fillColor(MUTED);
  const meta = [
    ['Angebot', offer.number],
    ['Datum', new Date(offer.date).toLocaleDateString('de-DE')],
    ['Gültig bis', new Date(offer.validUntil).toLocaleDateString('de-DE')],
    ['Ansprechpartner', company.phone || company.email || ''],
  ];
  meta.forEach(([k, v], i) => {
    doc.fillColor(MUTED).text(k, 360, 132 + i * 13, { width: 80 });
    doc.fillColor('#16263a').text(v, 440, 132 + i * 13, { width: 105, align: 'right' });
  });

  // ---- Titel + Einleitung ----
  doc.font('Helvetica-Bold').fontSize(16).fillColor(BLUE).text('Angebot Photovoltaik-Anlage', 50, 205);
  doc.font('Helvetica').fontSize(10).fillColor('#16263a').moveDown(0.4)
    .text(`Sehr geehrte/r ${lead.contact.name},`, { width })
    .moveDown(0.4)
    .text(
      `vielen Dank für Ihr Interesse. Auf Basis Ihrer Fotos und Angaben haben wir eine Photovoltaik-Anlage mit ` +
        `${r.modules} Modulen (${num(r.kwp, 1)} kWp) für Ihr Dach vorgeplant. Die Dachseite (Unterkonstruktion und Module) ` +
        `übernehmen wir, Elektroinstallation, Netzanschluss und Anmeldung beim Netzbetreiber übernimmt unser Partner ${partner.name}.`,
      { width },
    );

  // ---- Anlagenübersicht ----
  doc.moveDown(0.8);
  const facts = [
    ['Module', `${r.modules} × ${r.product.module} (${r.product.moduleSize})`],
    ['Leistung', `${num(r.kwp, 2)} kWp`],
    ['Montagesystem', r.product.mounting],
    ['Ausrichtung / Neigung', r.faces.filter((f) => f.used).map((f) => `${f.direction} ${f.tiltDeg}°`).join(', ') || '–'],
    ['Erwarteter Ertrag', `ca. ${num(r.yieldKwh)} kWh pro Jahr`],
    ['Ersparnis (Schätzung)', `ca. ${eur(r.savingsPerYearEur)} pro Jahr`],
  ];
  const factsTop = doc.y;
  doc.rect(50, factsTop, width, facts.length * 15 + 12).fill(LIGHT);
  facts.forEach(([k, v], i) => {
    doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(k, 60, factsTop + 8 + i * 15, { width: 130 });
    doc.font('Helvetica-Bold').fillColor('#16263a').text(v, 190, factsTop + 8 + i * 15, { width: width - 150 });
  });
  doc.y = factsTop + facts.length * 15 + 24;

  // ---- Belegungsplan ----
  const faces = r.faces.filter((f) => f.layout);
  if (faces.length) {
    doc.font('Helvetica-Bold').fontSize(11).fillColor(BLUE).text('Belegungsplan (Vorplanung)', 50);
    const planTop = doc.y + 6;
    const boxW = faces.length > 1 ? (width - 20) / 2 : Math.min(width, 320);
    let maxH = 0;
    faces.slice(0, 2).forEach((f, i) => {
      const h = drawLayout(doc, f, 50 + i * (boxW + 20), planTop, boxW, 150);
      maxH = Math.max(maxH, h);
    });
    doc.y = planTop + maxH + 10;
  }

  // ---- Positionen ----
  doc.addPage();
  let pos = 1;
  for (const section of offer.sections) {
    ensureSpace(doc, 60);
    doc.font('Helvetica-Bold').fontSize(11).fillColor(BLUE).text(section.title, 50, doc.y + 6);
    tableHeader(doc, width);
    for (const it of section.items) {
      ensureSpace(doc, 30 + (it.details?.length ?? 0) * 11);
      const y = doc.y + 3;
      doc.font('Helvetica').fontSize(9).fillColor('#16263a');
      doc.text(String(pos++), 50, y, { width: 25 });
      doc.text(`${num(it.qty, it.unit === 'm' ? 1 : 0)} ${it.unit}`, 75, y, { width: 55 });
      doc.text(it.text + (it.estimated ? ' (geschätzt)' : ''), 130, y, { width: 240 });
      const textBottom = doc.y;
      doc.text(it.unitPrice == null ? '' : eur(it.unitPrice), 375, y, { width: 80, align: 'right' });
      doc.text(it.total == null ? 'auf Anfrage' : eur(it.total), 460, y, { width: 85, align: 'right' });
      doc.y = textBottom;
      if (it.details) {
        doc.fontSize(8).fillColor(MUTED);
        it.details.forEach((d) => doc.text(`• ${d}`, 140, doc.y + 1, { width: 230 }));
      }
      doc.moveTo(50, doc.y + 3).lineTo(50 + width, doc.y + 3).lineWidth(0.5).strokeColor('#dfe6ee').stroke();
      doc.y += 4;
    }
    if (section.note) {
      doc.font('Helvetica-Oblique').fontSize(8).fillColor(MUTED).text(section.note, 130, doc.y + 2, { width: 300 });
    }
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#16263a')
      .text(`Zwischensumme ${eur(section.subtotal)}`, 300, doc.y + 4, { width: 245, align: 'right' });
    doc.y += 8;
  }

  // ---- Summen ----
  ensureSpace(doc, 90);
  const sumTop = doc.y + 8;
  doc.rect(300, sumTop, 245, offer.vatNote ? 74 : 60).fill(LIGHT);
  const sumRow = (label, value, y, bold = false) => {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 9).fillColor(bold ? BLUE : '#16263a');
    doc.text(label, 310, y, { width: 120 });
    doc.text(value, 430, y, { width: 105, align: 'right' });
  };
  sumRow('Summe netto', eur(offer.net), sumTop + 8);
  sumRow(`USt. ${num(offer.vatRate * 100)} %`, eur(offer.vat), sumTop + 22);
  sumRow('Gesamtbetrag', eur(offer.gross), sumTop + 38, true);
  if (offer.vatNote) {
    doc.font('Helvetica').fontSize(7).fillColor(MUTED).text(offer.vatNote, 310, sumTop + 56, { width: 225 });
  }
  doc.y = sumTop + (offer.vatNote ? 84 : 70);

  // ---- Hinweise ----
  ensureSpace(doc, 120);
  doc.font('Helvetica-Bold').fontSize(10).fillColor(BLUE).text('Hinweise', 50, doc.y + 6);
  doc.font('Helvetica').fontSize(8.5).fillColor('#16263a');
  [
    'Dieses Angebot beruht auf einer Vorplanung anhand Ihrer Fotos und Angaben. Maße, Belegung und Mengen werden beim Aufmaß vor Ort geprüft.',
    'Arbeitszeit wird nach tatsächlichem Aufwand abgerechnet; Material nach tatsächlich verbauter Menge.',
    'Die Statik (Schnee- und Windlast, Sparrenabstand und Zustand der Dachkonstruktion) wird vor Montage geprüft.',
    `Elektroinstallation, Netzanschluss und Anmeldung beim Netzbetreiber erfolgen durch ${partner.name}${partner.city ? `, ${partner.city}` : ''}.`,
    offer.partnerOnRequest ? `Für Anlagen über ${num(30)} kWp erstellt ${partner.name} ein gesondertes Angebot.` : null,
    'Ertrags- und Ersparniswerte sind Schätzungen und keine zugesicherten Eigenschaften.',
  ].filter(Boolean).forEach((t) => doc.text(`• ${t}`, 50, doc.y + 3, { width }));

  // ---- Entwurf-Wasserzeichen + Fußzeile auf jeder Seite ----
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    if (!offer.approved) {
      doc.save().rotate(-35, { origin: [300, 420] }).font('Helvetica-Bold').fontSize(54).fillColor(ORANGE).opacity(0.13)
        .text('ENTWURF', 90, 390, { width: 420, align: 'center' }).restore().opacity(1);
    }
    const footer = [company.name, company.address, company.phone && `Tel. ${company.phone}`, company.email, company.web, company.taxId]
      .filter(Boolean).join(' · ');
    doc.font('Helvetica').fontSize(7).fillColor(MUTED)
      .text(footer, 50, doc.page.height - 40, { width, align: 'center', lineBreak: false, height: 10 });
    doc.text(`Seite ${i + 1} von ${range.count}`, 50, doc.page.height - 30, { width, align: 'center', lineBreak: false, height: 10 });
  }

  doc.end();
  return done;
}

function ensureSpace(doc, needed) {
  if (doc.y + needed > doc.page.height - doc.page.margins.bottom) doc.addPage();
}

function tableHeader(doc, width) {
  const y = doc.y + 4;
  doc.rect(50, y, width, 16).fill(BLUE);
  doc.font('Helvetica-Bold').fontSize(8).fillColor('#ffffff');
  doc.text('Pos.', 54, y + 4, { width: 25 });
  doc.text('Menge', 75, y + 4, { width: 55 });
  doc.text('Bezeichnung', 130, y + 4, { width: 240 });
  doc.text('Einzelpreis', 375, y + 4, { width: 80, align: 'right' });
  doc.text('Gesamt', 460, y + 4, { width: 81, align: 'right' });
  doc.y = y + 20;
}

/** Zeichnet Dachfläche + Module maßstäblich; gibt die benutzte Höhe zurück. */
function drawLayout(doc, face, x, y, maxW, maxH) {
  const { layout } = face;
  const W = layout.widthM;
  const L = layout.slopeLengthM;
  const scale = Math.min(maxW / W, maxH / L);
  const inset = layout.hip ? Math.min(W / 2 - 0.1, L * Math.cos((layout.pitchDeg * Math.PI) / 180)) : 0;
  const px = (m) => m * scale;
  const ox = x + (maxW - px(W)) / 2;

  doc.polygon([ox, y + px(L)], [ox + px(W), y + px(L)], [ox + px(W - inset), y], [ox + px(inset), y])
    .fillAndStroke('#a5523c', '#6d2f1f');
  for (const row of layout.rows) {
    for (let i = 0; i < row.count; i++) {
      const mx = row.x + i * (layout.moduleW + layout.gapM);
      const my = L - row.y - layout.moduleH;
      doc.rect(ox + px(mx), y + px(my), px(layout.moduleW), px(layout.moduleH)).lineWidth(0.4).fillAndStroke('#10233f', '#c7d6ea');
    }
  }
  const caption = `${face.direction} · ${face.modules} Module · ${num(W, 1)} × ${num(L, 1)} m · ${layout.orientation}`;
  doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(caption, x, y + px(L) + 4, { width: maxW, align: 'center' });
  return px(L) + 16;
}
