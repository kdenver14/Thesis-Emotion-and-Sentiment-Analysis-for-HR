// Shared by the transcript filter and highlighting so they always agree.

const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/g;

function escapeTerm(term: string): string {
  return term.replace(REGEX_SPECIAL, "\\$&");
}

export function containsTerm(text: string, term: string): boolean {
  return term === "" || new RegExp(escapeTerm(term), "i").test(text);
}

// Odd indexes are the matches.
export function splitByTerm(text: string, term: string): string[] {
  if (term === "") return [text];
  return text.split(new RegExp(`(${escapeTerm(term)})`, "gi"));
}
