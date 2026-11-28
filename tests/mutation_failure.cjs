// Ordinary test runs still fail normally. A mutation run additionally requests a
// witness for the uncaught assertion; setup errors, dead processes and timeouts
// cannot issue it. Never tell the test which mutation is being tried.
const { AssertionError } = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

module.exports = function reportFailure(error) {
  console.error(error);
  const witness = process.env.PP_MUTATION_WITNESS;
  if (witness && error instanceof AssertionError) {
    const script = fs.realpathSync(process.argv[1]);
    // A helper (e.g. expectActionError) may raise for many unrelated cases;
    // identify its caller inside THIS test's main, not its shared helper line.
    const frame = String(error.stack).split('\n').map(s => s.trim()).find(s =>
      s.startsWith(`at main (${script}:`) || s.startsWith(`at async main (${script}:`));
    const location = frame && frame.match(/:(\d+):\d+\)$/);
    if (location) {
      fs.writeFileSync(witness, JSON.stringify({ test: path.basename(script), line: Number(location[1]) }), { flag: 'wx' });
    }
  }
  process.exit(1);
};
