export interface PromiseFact {
  id: string;
  /** A whole sentence. What can be changed about it stands in square brackets. */
  text: string;
  /** Extra plain detail shown right before the closing period (e.g. the exact deletion time). */
  note?: string;
  /** Something still has to be chosen before this is true. */
  open?: boolean;
}

/** A lone letter and a number stay with the word after them. */
export const tiedFact = (text: string): string => text.replace(/(?<=^|[\s[])(\p{L}|\d+) /gu, '$1\u00a0');

/** The sentence without the brackets around what can be changed about it. */
export const plainFact = (text: string): string => text.replace(/[[\]]/g, '');
