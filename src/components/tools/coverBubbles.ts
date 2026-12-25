const ENOUGH = 24;
const LONG = 60;
const SENTENCES = 3;

/** A long sentence the way people send it: broken off at a comma, or between two words when there is none. */
function breaths(sentence: string): string[] {
  const out: string[] = [];
  let rest = sentence;
  while (rest.length > LONG) {
    const head = rest.slice(0, LONG);
    const comma = head.lastIndexOf(', ');
    const at = comma >= ENOUGH / 2 ? comma + 1 : head.lastIndexOf(' ');
    if (at < 1) break;
    out.push(rest.slice(0, at));
    rest = rest.slice(at).trimStart();
  }
  return [...out, rest];
}

/**
 * A cover text as the messages it pretends to be: up to three short sentences each, or a part of a long one. Only for
 * showing it. What gets copied is always the text itself, because its punctuation is part of the cipher.
 */
export function coverBubbles(text: string): string[] {
  const bubbles: string[] = [];
  let held = '';
  let count = 0;
  const close = () => {
    if (held) bubbles.push(held);
    held = '';
    count = 0;
  };
  for (const line of text.split('\n')) {
    for (const sentence of line.match(/[^.!?…]+[.!?…]*\s*|[.!?…]+\s*/g) ?? []) {
      const words = sentence.trim();
      if (!words) continue;
      if (held.length + words.length > LONG) close();
      if (words.length > LONG) {
        bubbles.push(...breaths(words));
        continue;
      }
      held = held ? `${held} ${words}` : words;
      if (++count === SENTENCES || held.length >= ENOUGH) close();
    }
    close();
  }
  return bubbles;
}
