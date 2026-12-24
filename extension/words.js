// The person's own word list, as text, changed one word at a time: "Teche Consulting = ORG" hides a word wherever it
// stands, "Teche Consulting = KEEP" leaves it in. Lines that speak of other words, and comments, stay as they are.
import { keepKeys, parseTermList } from '../src/index.js';

/** The list without the lines about any of `keys` (canonical keys); `which(type)` narrows it to some types. */
export const dropWord = (list, keys, which = () => true) => String(list ?? '').split(/\r?\n/).filter((line) => {
  const t = parseTermList(line)[0];
  return !t || !which(t.type) || ![...keepKeys(t.word)].some((k) => keys.has(k));
}).join('\n');

/** The list with `word` set to `type`, and no other line about it. Null when a line can't hold the word ("a # b"). */
export function setWord(list, word, type) {
  const line = `${word} = ${type}`, back = parseTermList(line);
  if (back.length !== 1 || back[0].word !== word) return null;
  return [dropWord(list, keepKeys(word)).trimEnd(), line].filter(Boolean).join('\n') + '\n';
}
