// Local first-pass filter (spec §3.24): runs on the server, no external AI.
const WORDS = [
  // uk / ru
  'торт', 'тортик', 'медовик', 'наполеон', 'чізкейк', 'чизкейк', 'зефір', 'зефир', 'макарон', 'замовл', 'заказ', 'ціна', 'цена', 'скільки кошт', 'сколько сто',
  'кг', 'кіло', 'кило', 'упаковк', 'декор', 'напис', 'надпись', 'передоплат', 'предоплат', 'забрати', 'забрать', 'на суботу', 'на субботу', 'на неділю', 'на воскресенье',
  // pt
  'bolo', 'encomend', 'preço', 'preco', 'quanto custa', 'quilo', 'caixa', 'decoraç', 'mb way', 'mbway', 'sinal', 'levantar', 'para sábado', 'para domingo', 'aniversário', 'aniversario',
  // en
  'cake', 'order', 'price', 'how much', 'kilo', 'deposit', 'pick up', 'pickup', 'birthday', 'macaron', 'cheesecake',
  // es
  'tarta', 'pastel', 'pedido', 'precio', 'cuánto', 'cuanto cuesta', 'cumpleaños',
];
const PATTERNS = [
  /\b\d+([.,]\d+)?\s?(kg|кг|kilos?|quilos?)\b/iu,
  /\d+([.,]\d{1,2})?\s?(€|eur|євро|евро|euros?)/iu,
  /\b\d{1,2}[./]\d{1,2}([./]\d{2,4})?\b/u,
  /\b\d{1,2}(\s|-)?(de\s)?(janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|january|february|march|april|may|june|july|august|september|october|november|december|січня|лютого|березня|квітня|травня|червня|липня|серпня|вересня|жовтня|листопада|грудня)\b/iu,
];

export function prefilterHit(text: string): boolean {
  const t = text.toLowerCase();
  if (WORDS.some((w) => t.includes(w))) return true;
  return PATTERNS.some((p) => p.test(t));
}
