// Lead-Scoring: beantwortet für den Vertrieb die zwei Fragen
//   1. Ist das Dach interessant?      (Anlagengröße, Ausrichtung)
//   2. Wie weit ist der Kunde?        (Planung abgeschlossen, Fotos, Zusatzprodukte)
// Ergebnis: Punkte 0–100 und eine Klasse A (heiß) / B (warm) / C (kalt / noch offen).
// Ein Lead ohne Planung (nur Kontakt + Adresse) ist trotzdem wertvoll: anrufen oder vorbeifahren.
// Die Gewichte sind Startwerte – nach den ersten Wochen anhand echter Abschlüsse nachjustieren.

export function scoreLead({ result, contact = {}, extras = {}, photoCount = 0 }) {
  const reasons = [];
  let roof = 0;
  let customer = 0;

  // --- Dach (max. 50 Punkte) ---
  if (!result) {
    reasons.push('Dachplanung noch offen – anrufen oder vor Ort ansehen');
  } else {
    const kwp = result.kwp ?? 0;
    if (kwp >= 15) roof += 28;
    else if (kwp >= 8) roof += 22;
    else if (kwp >= 5) roof += 15;
    else if (kwp >= 3) roof += 8;
    else roof += 2;
    reasons.push(`${kwp.toLocaleString('de-DE')} kWp möglich (${result.modules} Module)`);

    const factor = result.orientationFactor ?? 0;
    if (factor >= 0.92) roof += 22;
    else if (factor >= 0.8) roof += 15;
    else if (factor >= 0.7) roof += 8;
    reasons.push(`Ausrichtungsfaktor ${Math.round(factor * 100)} %`);
  }

  // --- Kunde (max. 50 Punkte) ---
  if (contact.phone) customer += 10;
  if (contact.email) customer += 5;
  if (result) customer += 15; // hat sich die Mühe der Planung gemacht
  if (photoCount > 0) {
    customer += Math.min(photoCount, 2) * 5;
    reasons.push(`${photoCount} Foto(s) vorhanden`);
  }
  if (result?.method === 'ziegel') reasons.push('Dachmaße über Ziegelzählung ermittelt');

  const upsell = ['storage', 'wallbox', 'heatPump'].filter((k) => extras[k]);
  customer += Math.min(upsell.length * 4, 10);
  if (upsell.length) reasons.push(`Interesse an: ${upsell.map(upsellLabel).join(', ')}`);

  const score = Math.max(0, Math.min(100, roof + customer));
  const grade = score >= 70 ? 'A' : score >= 45 ? 'B' : 'C';
  return { score, grade, roofPoints: roof, customerPoints: customer, reasons };
}

function upsellLabel(key) {
  return { storage: 'Speicher', wallbox: 'Wallbox', heatPump: 'Wärmepumpe' }[key] ?? key;
}
