// Host tests cover presentation logic. Device tests verify ArkUI observation.
global.ObservedV2 = type => type;
global.Trace = () => {};
try {
  module.exports = require('./resolve.cjs').load('SessionPresentation.js');
} finally {
  delete global.Trace;
  delete global.ObservedV2;
}
