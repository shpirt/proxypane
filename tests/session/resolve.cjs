// Maps the HAR package names to the tsc output given as process.argv[2]
// (<out>/apps/harmony/vpn/SessionCoordinator.js), as the ArkTS build resolves them. Kit modules
// are not available on the host; a test that needs one registers a fake before requiring.
const Module = require('node:module');
const path = require('node:path');
const vpn = path.dirname(process.argv[2]);
const output = path.resolve(vpn, '../../..');
const aliases = {
  '@proxypane/contract': path.join(output, 'modules/contract/Index.js'),
  '@proxypane/vpn/HarmonyLog': path.join(vpn, 'HarmonyLog.js'),
  '@proxypane/vpn': path.join(vpn, 'Index.js')
};
const fakes = new Map();
const original = Module._resolveFilename;
Module._resolveFilename = function (request, parent, ...rest) {
  if (aliases[request] !== undefined) {
    return original.call(this, aliases[request], parent, ...rest);
  }
  if (fakes.has(request)) {
    return request;
  }
  return original.call(this, request, parent, ...rest);
};
function fake(name, exports) {
  if (name === '@kit.PerformanceAnalysisKit') {
    exports.hilog = {
      LogLevel: { DEBUG: 3, INFO: 4, WARN: 5, ERROR: 6 },
      isLoggable: () => true,
      ...exports.hilog
    };
  }
  fakes.set(name, exports);
  require.cache[name] = { id: name, filename: name, loaded: true, exports };
}
module.exports = { vpn, output, fake, load: name => require(path.join(vpn, name)) };
if (path.basename(process.argv[2]) === 'SessionCoordinator.js') {
  require('@proxypane/contract').setStringLookup(require('../strings.cjs')());
}
