// Automatische E-Mails: erster Kontakt + Planungsergebnis an den Interessenten, Info an den Vertrieb.
// Ohne SMTP-Zugang (lokale Entwicklung) werden die Mails nur in der Konsole ausgegeben.

import nodemailer from 'nodemailer';

const eur = (v) => new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(v);
const num = (v, d = 0) => new Intl.NumberFormat('de-DE', { maximumFractionDigits: d }).format(v);

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function createMailer(mailConfig, company) {
  const transport = mailConfig.host
    ? nodemailer.createTransport({
        host: mailConfig.host,
        port: mailConfig.port,
        secure: mailConfig.secure,
        auth: mailConfig.user ? { user: mailConfig.user, pass: mailConfig.pass } : undefined,
      })
    : nodemailer.createTransport({ jsonTransport: true });

  async function send(message) {
    const info = await transport.sendMail({ from: mailConfig.from, ...message });
    if (!mailConfig.host) console.log('[mail:dev] nicht versendet (kein SMTP_HOST):', message.to, '–', message.subject);
    return info;
  }

  const signature = () =>
    `<p>Viele Grüße<br>${escapeHtml(company.name)}${company.phone ? `<br>Tel. ${escapeHtml(company.phone)}` : ''}</p>`;

  return {
    // Sofort nach Kontakt + Adresse: erster Kontakt zum Interessenten
    sendFirstContact(lead) {
      const html = `
        <p>Hallo ${escapeHtml(lead.contact.name)},</p>
        <p>vielen Dank für Ihr Interesse an einer Photovoltaik-Anlage für
        <strong>${escapeHtml(lead.address?.formatted || 'Ihr Gebäude')}</strong>!</p>
        <p>Wir haben Ihre Anfrage erhalten. Wenn Sie die Fotos Ihres Hauses im Dach-Check hochladen,
        erhalten Sie gleich eine erste Modulbelegung. Falls das nicht klappt, ist das kein Problem:
        Wir melden uns bei Ihnen und schauen uns Ihr Dach gern direkt an.</p>
        ${signature()}`;
      return send({
        to: lead.contact.email,
        replyTo: company.email || undefined,
        subject: `Ihre Solar-Anfrage bei ${company.name}`,
        html,
      });
    },

    // Nach abgeschlossener Planung: Ergebnis mit Modulbelegung
    sendPlanningResult(lead) {
      const r = lead.result;
      const bom = r.bom;
      const html = `
        <p>Hallo ${escapeHtml(lead.contact.name)},</p>
        <p>hier ist Ihre erste Solar-Planung für <strong>${escapeHtml(lead.address?.formatted || 'Ihr Gebäude')}</strong>:</p>
        <table cellpadding="6" style="border-collapse:collapse">
          <tr><td>Bewertung</td><td><strong>${escapeHtml(r.rating.label)}</strong></td></tr>
          <tr><td>Module</td><td><strong>${r.modules} × ${escapeHtml(r.product.module)}</strong> (${escapeHtml(r.product.moduleSize)})</td></tr>
          <tr><td>Anlagengröße</td><td><strong>${num(r.kwp, 1)} kWp</strong></td></tr>
          <tr><td>Montagesystem</td><td>${escapeHtml(r.product.mounting)}</td></tr>
          <tr><td>Erwarteter Jahresertrag</td><td>${num(r.yieldKwh)} kWh</td></tr>
          <tr><td>Ersparnis pro Jahr</td><td>ca. ${eur(r.savingsPerYearEur)}</td></tr>
          <tr><td>Investition (Schätzung)</td><td>ca. ${eur(r.investmentEur)}</td></tr>
          <tr><td>Amortisation</td><td>ca. ${r.paybackYears != null ? num(r.paybackYears, 1) : '–'} Jahre</td></tr>
          ${bom ? `<tr><td>Montagematerial (vorläufig)</td><td>${num(bom.railLengthM, 1)} m Schiene, ${bom.roofHooks} Dachhaken, ${bom.midClamps} Mittel- und ${bom.endClamps} Endklemmen</td></tr>` : ''}
        </table>
        <p>Diese Werte sind eine unverbindliche Vorplanung auf Basis Ihrer Fotos und Angaben.
        Wir melden uns in Kürze, prüfen die Details und erstellen Ihr Angebot.</p>
        ${signature()}`;
      return send({
        to: lead.contact.email,
        replyTo: company.email || undefined,
        subject: `Ihre Solar-Planung: ${r.modules} Module, ${num(r.kwp, 1)} kWp`,
        html,
      });
    },

    sendSalesNotification(lead, adminUrl) {
      if (!mailConfig.salesTo) return null;
      const { contact, result: r, score } = lead;
      const planned = Boolean(r);
      const html = `
        <h2>${planned ? 'Planung abgeschlossen' : 'Neuer Lead (nur Kontakt)'} – Klasse ${score.grade} (${score.score}/100)</h2>
        <p><strong>${escapeHtml(contact.name)}</strong><br>
        Tel.: <a href="tel:${escapeHtml(contact.phone)}">${escapeHtml(contact.phone)}</a><br>
        E-Mail: <a href="mailto:${escapeHtml(contact.email)}">${escapeHtml(contact.email)}</a><br>
        Adresse: ${escapeHtml(lead.address?.formatted || '–')}</p>
        ${planned ? `<p>${r.modules} Module · ${num(r.kwp, 1)} kWp · ${num(r.yieldKwh)} kWh/a · ${escapeHtml(r.roofTypeLabel)} · ${escapeHtml(r.rating.label)}</p>` : ''}
        <ul>${score.reasons.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>
        ${lead.aiAnalysis?.front?.salesNotes ? `<p><em>KI-Hinweis:</em> ${escapeHtml(lead.aiAnalysis.front.salesNotes)}</p>` : ''}
        <p><a href="${escapeHtml(adminUrl)}">Lead im Dashboard öffnen</a></p>`;
      return send({
        to: mailConfig.salesTo,
        subject: `[PV-Lead ${score.grade}] ${contact.name} – ${planned ? `${num(r.kwp, 1)} kWp` : 'Planung offen'}`,
        html,
      });
    },
  };
}
