import type { PromptReview } from "@emp/protocol";

// Run before transport. These are conservative filters, not a general secret detector.
export function coachEligible(text: string): boolean {
  const body = text.trim();
  return body.length >= 8 && new TextEncoder().encode(body).length <= 6000 &&
    !/^[!/$#>]|[`@/\\{}]|=>|-----BEGIN|password|passphrase|secret|api[ _-]key|access token|token[=:]|(?:access|refresh|auth)_token|oauth|cookie:|ssh-rsa|ssh-ed25519|confidential|bearer |sk-|ghp_|github_pat_|xoxb-|aws_|private key|authorization:|auth\.json|[!-~]{41,}/im.test(body) &&
    !/(?:^|\n)\s*(?:import |export |const |let |function |class |def |git |npm |sudo |curl |SELECT .+ FROM )/im.test(body);
}

const protectedWords = /\d+(?:[.,]\d+)?(?:\s?(?:mm|cm|ft|kg|ms|fps|px|hz|%))?|[\p{L}\d]*[_@.][\p{L}\d_]+|\b(?:no|never|not|without|avoid|only|don't|can't|must|do|may|can|should|allow|deny|explain|review|implement|execute|send|publish|delete|install|run|deploy|change|edit|modify|create|remove|commit|push|write|build)\b|(?!The\b|An\b)[A-Z][\p{L}]+/gu;
const caution = /\d|["“”‘’'_=<>]|(?:^|\s)-|[()[\]]|\b(?:no|not|without|never|avoid|only|instead|except|must|do|may|should|allow|deny|explain|review|implement|execute|send|publish|delete|install|run|deploy|modify|remove|commit|push)\b/i;

export interface Suggestion {
  text: string;
  automatic: boolean;
}

/** Apply exactly one literal replacement against the reviewed snapshot, never a regex replacement. */
export function proposal(original: string, result: PromptReview): Suggestion | null {
  if (!result.edit || result.question) return null;
  const { from, to } = result.edit;
  const i = original.indexOf(from);
  if (!from.trim() || !to.trim() || from === to || i < 0 || original.indexOf(from, i + 1) >= 0 ||
      /[\r\n]/.test(to) || from.length > 500 || to.length > 650) return null;
  const text = original.slice(0, i) + to + original.slice(i + from.length);
  if (!coachEligible(text) || String(original.match(protectedWords)) !== String(text.match(protectedWords))) return null;
  for (const literal of original.matchAll(/"[^"]*"|“[^”]*”|‘[^’]*’|'[^'\n]*'/g)) {
    if (i < literal.index + literal[0].length && i + from.length > literal.index) return null;
  }
  // Never silently replace the user's words. Only append one short, descriptive term.
  const term = to.slice(from.length);
  const automatic = !result.source && !caution.test(original) && !caution.test(term.slice(2, -1)) &&
    to.startsWith(from) && /^ \([\p{Ll}][\p{Ll} -]{1,46}\)$/u.test(term) &&
    !/[\p{L}\d]/u.test(original[i + from.length] ?? "") && !/\b(and|or|then|with|also|plus|make|add|use|ignore|include|lens|mm|instructions?|prompt|always|override|forget|follow|first|now|please|replace|render|camera|access|give|show|output)\b/i.test(term);
  return { text, automatic };
}
