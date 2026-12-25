import { PASSPHRASE_WORDS } from './passphraseWords';
import { markMade } from './madePassword';
import { randomIndex } from './random';

const WORD_COUNT = 6;

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

export function generatePassphrase(): string {
  const picked = new Set<string>();
  while (picked.size < WORD_COUNT) picked.add(PASSPHRASE_WORDS[randomIndex(PASSPHRASE_WORDS.length)]);
  const words = [...picked].map(capitalize);
  const at = randomIndex(WORD_COUNT);
  words[at] = `${words[at]}${randomIndex(90) + 10}`;
  return markMade(words.join('-'));
}
