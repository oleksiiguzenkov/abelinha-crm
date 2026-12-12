// Cheap local language guess (no AI): Cyrillic uk/ru, a few Latin-script languages, else English.
export function detectLang(text: string): string {
  const t = text.toLowerCase();
  if (/[іїєґ]/.test(t)) return 'uk';
  if (/[ыэъё]/.test(t)) return 'ru';
  if (/[а-я]/.test(t)) return 'uk';
  if (/\b(olá|ola|obrigad|bolo|quero|queria|para|você|sábado|domingo|não)\b|[ãõç]/.test(t)) return 'pt';
  if (/\b(hola|gracias|pastel|tarta|quiero|sí)\b|ñ/.test(t)) return 'es';
  if (/\b(bonjour|merci|gâteau|je|voudrais)\b/.test(t)) return 'fr';
  return 'en';
}

/** Ukrainian or Russian by script alone: such messages are never sent for translation (spec 2026-12-12 §3). */
export function isUkOrRuText(text: string): boolean {
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  const cyr = (text.match(/[\u0400-\u04FF]/g) ?? []).length;
  return letters > 0 && cyr / letters >= 0.6;
}
