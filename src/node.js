// Node entry: loads the name lists from data/names.json, then the same API as index.js.
import { readFileSync } from 'node:fs';
import { setNameLists } from './names.js';
setNameLists(JSON.parse(readFileSync(new URL('../data/names.json', import.meta.url), 'utf8')));
export * from './index.js';
