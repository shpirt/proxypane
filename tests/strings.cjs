// Read the same packaged templates as HarmonyOS without requiring an ArkUI context.
const path = require('node:path');
module.exports = (language = 'zh_Hans') => {
  const root = path.join(__dirname, '../apps/harmony/entry/src/main/resources', language, 'element');
  const entries = ['string', 'runtime', 'interface'].flatMap(file => require(path.join(root, file + '.json')).string);
  const strings = new Map(entries.map(({ name, value }) => [name, value]));
  return key => {
    if (!strings.has(key)) throw new Error('Missing resource ' + key);
    return strings.get(key);
  };
};
