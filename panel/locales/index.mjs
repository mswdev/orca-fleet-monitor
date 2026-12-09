// Every language Fleet Monitor speaks. To add one:
//   1. Copy en.mjs to <id>.mjs (a BCP 47 tag, such as ja or pt-BR), set its id and name, and
//      translate its strings. Any key left out shows in English.
//   2. Import it below and add it to LOCALES.
//   3. Add its id to the `language` setting's enum, and its name to enumLabels, in orca-plugin.json.
// `npm test` checks that each file's keys and {placeholders} match English.
import en from './en.mjs'
import zhCN from './zh-CN.mjs'

/** The language every other one falls back on, key by key. */
export const SOURCE = 'en'

export const LOCALES = Object.freeze({
  [en.id]: en,
  [zhCN.id]: zhCN
})
