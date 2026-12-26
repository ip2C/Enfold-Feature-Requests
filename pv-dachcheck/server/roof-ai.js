// KI-Fotoanalyse mit Claude (Anthropic API, Vision). Zwei Aufnahmen:
//   side  = schräges/seitliches Foto mit Giebel → Dachneigung, Dachform
//   front = frontales Foto der Dachfläche → Ziegel zählen (Breite × Reihen), Hindernisse
// Das sind GROBE Schätzungen – sie belegen das Formular vor, der Kunde kann alles korrigieren.

import Anthropic from '@anthropic-ai/sdk';

const COMMON = `Du bist Gutachter für Photovoltaik-Dachanalysen bei einem Solarfachbetrieb in Baden-Württemberg.
Ein Bauherr hat mit dem Handy ein Foto seines Hauses gemacht. Antworte ausschließlich über das vorgegebene JSON-Schema.
- Ist kein Gebäude bzw. kein Dach erkennbar, setze is_building_photo auf false.
- customer_message: 1–2 freundliche Sätze für den Bauherrn (Sie-Form), ohne Zahlenversprechen; bei schlechtem Foto ein konkreter Tipp für eine bessere Aufnahme.
- sales_notes: kurze sachliche Hinweise für den Vertrieb (Eindeckung, Zustand, Besonderheiten wie Asbestverdacht, Denkmalschutz-Optik, Gerüst-Zugang).`;

const PROMPTS = {
  side: `${COMMON}

Dieses Foto ist SCHRÄG bzw. SEITLICH aufgenommen, sodass ein Giebel (Dreieck) oder die Dachschräge im Profil zu sehen ist.
Aufgabe: Schätze die Dachneigung (Winkel der Dachfläche gegen die Horizontale) aus der Giebelgeometrie: Verhältnis von Giebelhöhe zu halber Giebelbreite, Neigung = atan(Höhe / halbe Breite). Berücksichtige perspektivische Verzerrung und gib die Unsicherheit über pitch_confidence an. Typische Werte: Satteldach 30–50°, Pultdach 5–25°.`,

  front: `${COMMON}

Dieses Foto ist FRONTAL auf die Dachfläche (Traufseite) aufgenommen.
Aufgabe: Zähle die Dachziegel.
- tiles_horizontal: Anzahl der Ziegel nebeneinander entlang der Traufe (untere Dachkante), über die GESAMTE Breite der fotografierten Dachfläche. Wenn nicht jeder Ziegel einzeln erkennbar ist: zähle einen gut sichtbaren Abschnitt aus und rechne auf die Gesamtbreite hoch.
- tiles_vertical: Anzahl der Ziegelreihen von der Traufe bis zum First.
- tile_count_confidence: wie sicher die Zählung ist.
- tile_type: z. B. Frankfurter Pfanne, Biberschwanz, Flachdachpfanne, Doppelmuldenfalz, Tondachziegel, Betondachstein, unbekannt.
- obstruction_level: 0 = freie Dachfläche, 1 = einzelne kleine Hindernisse (Dachfenster, Antenne), 2 = Gaube(n) oder mehrere Dachfenster, 3 = stark zerklüftet oder verschattet.`,
};

const BASE_PROPERTIES = {
  is_building_photo: { type: 'boolean' },
  roof_type: { type: 'string', enum: ['satteldach', 'pultdach', 'walmdach', 'flachdach', 'unbekannt'] },
  roof_covering: { type: 'string', description: 'z. B. Tondachziegel, Betondachstein, Schiefer, Blech, unbekannt' },
  obstructions: { type: 'array', items: { type: 'string' } },
  customer_message: { type: 'string' },
  sales_notes: { type: 'string' },
};

const SCHEMAS = {
  side: {
    ...BASE_PROPERTIES,
    pitch_degrees: { type: 'number', description: 'Geschätzte Dachneigung in Grad (0–70)' },
    pitch_confidence: { type: 'string', enum: ['niedrig', 'mittel', 'hoch'] },
  },
  front: {
    ...BASE_PROPERTIES,
    tiles_horizontal: { type: 'integer', description: 'Ziegel nebeneinander entlang der Traufe' },
    tiles_vertical: { type: 'integer', description: 'Ziegelreihen von Traufe bis First' },
    tile_count_confidence: { type: 'string', enum: ['niedrig', 'mittel', 'hoch'] },
    tile_type: { type: 'string' },
    obstruction_level: { type: 'integer', description: '0 bis 3' },
  },
};

const schemaFor = (kind) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(SCHEMAS[kind]),
  properties: SCHEMAS[kind],
});

const ALLOWED_MEDIA_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export class RoofAnalysisError extends Error {}

export function createRoofAnalyzer({ model }) {
  // Der Client liest ANTHROPIC_API_KEY automatisch aus der Umgebung.
  const client = new Anthropic();

  return async function analyzeRoofPhoto({ kind, imageBase64, mediaType }) {
    if (!PROMPTS[kind]) throw new RoofAnalysisError('Unbekannte Fotoart');
    if (!ALLOWED_MEDIA_TYPES.has(mediaType)) throw new RoofAnalysisError('Bildformat nicht unterstützt');

    // `fallbacks: "default"`: lehnt das Modell eine Anfrage ab, beantwortet automatisch ein
    // anderes Claude-Modell dieselbe Anfrage (serverseitig, kein zweiter Request nötig).
    const response = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      // Ziegel zählen ist Feinarbeit – dafür etwas mehr Denkaufwand als für die Neigung.
      output_config: {
        effort: kind === 'front' ? 'high' : 'medium',
        format: { type: 'json_schema', schema: schemaFor(kind) },
      },
      system: PROMPTS[kind],
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: mediaType, data: imageBase64 } },
            { type: 'text', text: kind === 'front' ? 'Bitte zähle die Ziegel dieser Dachfläche.' : 'Bitte schätze die Dachneigung.' },
          ],
        },
      ],
    });

    if (response.stop_reason === 'refusal') throw new RoofAnalysisError('Foto konnte nicht analysiert werden');
    const text = response.content.find((b) => b.type === 'text')?.text;
    if (!text) throw new RoofAnalysisError('Leere KI-Antwort');

    return normalizeAnalysis(kind, JSON.parse(text));
  };
}

/** Werte absichern, bevor sie in Formular und Berechnung landen. */
export function normalizeAnalysis(kind, raw) {
  const clamp = (v, min, max) => Math.min(max, Math.max(min, Number(v) || 0));
  const result = {
    kind,
    isBuildingPhoto: Boolean(raw.is_building_photo),
    roofType: raw.roof_type === 'unbekannt' ? null : raw.roof_type,
    roofCovering: String(raw.roof_covering || '').slice(0, 100),
    obstructions: (raw.obstructions || []).slice(0, 10).map((o) => String(o).slice(0, 100)),
    customerMessage: String(raw.customer_message || '').slice(0, 500),
    salesNotes: String(raw.sales_notes || '').slice(0, 1000),
  };
  if (kind === 'side') {
    result.pitchDeg = Math.round(clamp(raw.pitch_degrees, 0, 70));
    result.pitchConfidence = raw.pitch_confidence;
  } else {
    result.tilesHorizontal = Math.round(clamp(raw.tiles_horizontal, 0, 200));
    result.tilesVertical = Math.round(clamp(raw.tiles_vertical, 0, 80));
    result.tileCountConfidence = raw.tile_count_confidence;
    result.tileType = String(raw.tile_type || '').slice(0, 60);
    result.obstructionLevel = Math.round(clamp(raw.obstruction_level, 0, 3));
  }
  return result;
}
