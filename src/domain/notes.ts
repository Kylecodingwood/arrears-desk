// Reading the free-text Notes column. The original text is always kept
// (PRODUCT_RULES rule 4); recognised keywords only add flags.

export type ParsedNote = {
  /** The note exactly as written. */
  raw: string;
  dnc?: true;
  disputed?: true;
  deceased?: true;
  sold?: true;
  /** "New owner registered ...": informational, shown with the text. */
  newOwner?: true;
};

export function parseNote(text: string): ParsedNote {
  const note: ParsedNote = { raw: text };
  if (/\bdnc\b|\bdo not contact\b|\bdon'?t contact\b/i.test(text)) note.dnc = true;
  if (/\bdisput/i.test(text)) note.disputed = true;
  if (/\bdeceased\b|\bdied\b/i.test(text)) note.deceased = true;
  if (/\bsold\b/i.test(text)) note.sold = true;
  if (/\bnew owner registered\b/i.test(text)) note.newOwner = true;
  return note;
}
