/** Splice a complete recognition result into the original selection, even on revisions. */
export function insertSpeech(draft: string, start: number, end: number, speech: string) {
  const phrase = speech.trim();
  if (!phrase) return { text: draft, caret: start };
  const left = draft.slice(0, start);
  const right = draft.slice(end);
  const before = left && !/[\s([{“‘/]$/u.test(left) && !/^[.,;:!?)\]}]/u.test(phrase) ? " " : "";
  const after = right && !/^[\s.,;:!?)\]}”’/]/u.test(right) ? " " : "";
  const prefix = left + before + phrase;
  return { text: prefix + after + right, caret: prefix.length };
}
