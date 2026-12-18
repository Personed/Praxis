function normalize(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();
}

const numbers = [
  ["one", "um", "uma"],
  ["two", "dois", "duas"],
  ["three", "tres"],
  ["four", "quatro"],
  ["five", "cinco"],
  ["six", "seis"],
  ["seven", "sete"],
  ["eight", "oito"],
  ["nine", "nove"],
  ["ten", "dez"],
];

// Preserve the original numbers while filtering. Speech only edits the search
// field. Enter still needs an unambiguous result, then native confirmation.
export function matchTargets(items: string[], query: string) {
  const raw = normalize(query)
    .replace(/[.!?]+$/u, "")
    .trim();
  const term = raw
    .replace(
      /^(?:(?:clique|clicar|ativar|ative|escolha|selecione|click|activate|select|choose)\s+(?:(?:em|no|na|on)\s+)?)?(?:(?:o |a |the )?(?:botao|button|numero|number)\s+)?/u,
      "",
    )
    .replace(/^#/, "");
  const number = /^\d+$/u.test(term)
    ? Number(term)
    : numbers.findIndex((row) => row.includes(term)) + 1;
  return items
    .map((label, i) => ({ label, index: i + 1 }))
    .filter(({ label, index }) => {
      if (number > 0) return index === number;
      return normalize(label).includes(term || raw);
    });
}
