const STOP_TERMS = new Set([
  // English function words and question framing.
  "about",
  "after",
  "again",
  "also",
  "am",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "because",
  "been",
  "before",
  "between",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "for",
  "from",
  "had",
  "has",
  "have",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "me",
  "more",
  "most",
  "my",
  "of",
  "on",
  "only",
  "or",
  "our",
  "please",
  "should",
  "so",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "to",
  "us",
  "use",
  "used",
  "using",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "why",
  "will",
  "with",
  "would",
  "you",
  "your",
  // Portuguese function words and question framing, after diacritic removal.
  "a",
  "ao",
  "aos",
  "as",
  "ate",
  "com",
  "como",
  "da",
  "das",
  "de",
  "depois",
  "do",
  "dos",
  "e",
  "ela",
  "elas",
  "ele",
  "eles",
  "em",
  "entre",
  "era",
  "eram",
  "esa",
  "esas",
  "ese",
  "esos",
  "essa",
  "essas",
  "esse",
  "esses",
  "esta",
  "estas",
  "este",
  "estes",
  "eu",
  "foi",
  "for",
  "para",
  "mas",
  "me",
  "meu",
  "minha",
  "na",
  "nas",
  "no",
  "nos",
  "o",
  "os",
  "ou",
  "onde",
  "por",
  "porque",
  "qual",
  "quais",
  "quando",
  "que",
  "se",
  "sem",
  "ser",
  "seu",
  "sua",
  "sobre",
  "um",
  "uma",
  "voce",
  "voces",
]);

export function normalizeNaturalLanguageText(value: string): string {
  return value.normalize("NFKC").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function collapseDuplicateFinalConsonant(term: string): string {
  return term.length > 3 && /([^aeiou])\1$/u.test(term) ? term.slice(0, -1) : term;
}

/**
 * Conservative morphological root for search only. It is not a linguistic
 * stemmer; it removes common PT-BR/EN inflectional suffixes and is always used
 * with prefix matching, so both sides of a simple inflection converge.
 */
export function naturalLanguageSearchStem(value: string): string {
  const original = normalizeNaturalLanguageText(value).replace(/[^\p{L}\p{N}_]+/gu, "");
  if (original.length <= 4) return original;
  let term = original;

  const stripSuffix = (suffix: string, minimum: number): boolean => {
    if (!term.endsWith(suffix)) return false;
    const candidate = term.slice(0, -suffix.length);
    if (candidate.length < minimum) return false;
    term = candidate;
    return true;
  };

  // Combined derivational forms first, so recuperações -> recuper and
  // retrieval/retrieve share a prefix without treating their endings as plurals.
  const derivationalSuffixes = [
    "amentos",
    "ementos",
    "imentos",
    "amento",
    "emento",
    "imento",
    "acoes",
    "icoes",
    "acao",
    "icao",
    "idades",
    "idade",
    "ingly",
    "edly",
    "ing",
    "ied",
    "ies",
    "ed",
  ];
  let derivational = false;
  for (const suffix of derivationalSuffixes) {
    if (stripSuffix(suffix, 4)) {
      derivational = true;
      break;
    }
  }

  if (!derivational) {
    for (const suffix of [
      "avamos",
      "iamos",
      "amos",
      "emos",
      "imos",
      "ando",
      "endo",
      "indo",
      "ador",
      "adora",
      "ado",
      "ada",
      "ido",
      "ida",
      "ar",
      "er",
      "ir",
    ]) {
      if (stripSuffix(suffix, 5)) break;
    }
  }

  if (!derivational) {
    for (const suffix of ["es", "s"]) {
      if (stripSuffix(suffix, 4)) break;
    }
    // Frequent PT-BR nominal ending: memória/memórias and memória/memory all
    // collapse to the same conservative search prefix.
    stripSuffix("ia", 5);
  }

  // Latin roots commonly keep a stable consonant-ending prefix across gender
  // and nominal forms: contexto/context, antigo/antiga, retrieve/retrieval.
  if (!derivational && term.endsWith("y") && term.length > 4) term = term.slice(0, -1);
  if (!derivational) {
    const withoutFinalVowel = term.replace(/[aeiou]$/u, "");
    if (withoutFinalVowel.length >= 5) term = withoutFinalVowel;
  }
  if (!derivational && term.endsWith("al") && term.length > 6) term = term.slice(0, -2);
  return collapseDuplicateFinalConsonant(term);
}

export function naturalLanguageSearchTerms(value: string, maxTerms = 16): string[] {
  const tokens =
    normalizeNaturalLanguageText(value)
      .match(/[\p{L}\p{N}_]+/gu)
      ?.filter(Boolean) ?? [];
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.length <= 1 || STOP_TERMS.has(token)) continue;
    const stem = naturalLanguageSearchStem(token);
    if (stem.length <= 1 || seen.has(stem)) continue;
    seen.add(stem);
    terms.push(stem);
    if (terms.length >= maxTerms) break;
  }
  return terms;
}

/** Builds a bounded OR/prefix FTS5 query; bm25 ranks multi-term matches above incidental ones. */
export function naturalLanguageFtsQuery(value: string, maxTerms = 16): string | undefined {
  const terms = naturalLanguageSearchTerms(value, maxTerms);
  if (terms.length === 0) return undefined;
  return terms.map((term) => (term.length >= 4 ? `${term}*` : term)).join(" OR ");
}
