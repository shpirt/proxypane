// The device fixture and the app's import validator must agree, without another TS build.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { checkProfile } = require(path.resolve(path.dirname(process.argv[2]), 'CoreSelection.js'));
const fixtures = path.join(__dirname, '../device-fixtures');
const render = 'import json; from subscription_https import revision_payload; ' +
  'print(json.dumps({r: revision_payload(r).decode("utf-8") for r in ("r1", "r2", "bad")}))';
const bodies = JSON.parse(execFileSync('python3', ['-B', '-c', render], { cwd: fixtures, encoding: 'utf8' }));
for (const revision of ['r1', 'r2']) {
  const result = checkProfile(bodies[revision]);
  assert.equal(result.ok, true, `${revision} must pass the app import validator: ${result.code}`);
}
assert.notEqual(bodies.r1, bodies.r2);
const malformed = checkProfile(bodies.bad);
assert.deepEqual([malformed.ok, malformed.code], [false, 'invalid:json']);
const missingDns = JSON.parse(bodies.r1);
delete missingDns.dns;
const negative = checkProfile(JSON.stringify(missingDns));
assert.deepEqual([negative.ok, negative.code], [false, 'missing:dns.servers']);
console.log('PASS: synthetic subscription revisions accepted; malformed and missing-DNS controls rejected');
