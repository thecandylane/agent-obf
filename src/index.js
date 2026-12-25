// agent-obf: find what identifies people and organizations in a text, replace it with placeholders, and put it back
// into the answer. Runs in a browser or in Node with no dependencies; nothing here touches the network.
export { scrub, restore, findPlaceholders, placeholders, linkZones, inZones, weakIds, keepKeys, keepWord, CATEGORIES } from './engine.js';
export { setNameLists } from './names.js';
export { parseTermList } from './terms.js';
export { fold } from './fold.js';
