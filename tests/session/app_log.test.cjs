const assert = require('node:assert/strict');
const { fake, load } = require('./resolve.cjs');

const writes = [];
let enabled = false;
const record = (...args) => writes.push(args);
fake('@kit.PerformanceAnalysisKit', { hilog: {
  isLoggable: () => enabled,
  info: record, warn: record, error: record
} });
const { appLog, controlLog, profileLog, vpnLog } = load('HarmonyLog');
const platform = require('@kit.PerformanceAnalysisKit').hilog;
const now = Date.now;
try {
  let clock = 100;
  Date.now = () => clock;
  controlLog.warn('connect failed', 100);
  assert.equal(writes.length, 0);
  enabled = true;
  controlLog.warn('connect failed', 101);
  for (let i = 0; i < 100; i++) controlLog.warn('connect failed', i);
  controlLog.error('connect failed', 102);
  vpnLog.warn('connect failed');
  appLog.info('created');
  profileLog.info('loaded', 3);
  assert.deepEqual(writes.map(w => w.slice(0, 2)), [
    [0xD402, 'PPControl'], [0xD402, 'PPControl'], [0xD404, 'PPVpn'], [0xD401, 'PPApp'], [0xD403, 'PPProfile']
  ]);
  clock += 5000;
  controlLog.warn('connect failed', 'private');
  assert.equal(writes.at(-1)[3], 'connect failed suppressed=100');
  clock = 0;
  controlLog.warn('connect failed', 7);
  assert.equal(writes.at(-1)[3], 'connect failed value=7');
  platform.info = () => { throw Error('sink unavailable'); };
  appLog.info('foreground');
  platform.isLoggable = () => { throw Error('level unavailable'); };
  vpnLog.error('failed');
  assert.equal(writes.length, 7);
} finally {
  Date.now = now;
}

async function verifyFailure() {
  fake('@kit.NetworkKit', { socket: {} });
  const { sessionCommands } = load('HarmonyControlAdapters');
  const error = Object.assign(Error('private detail'), { code: 'private code' });
  const client = sessionCommands({ verifyConnection: async () => { throw error; } });
  platform.isLoggable = () => true;
  platform.warn = record;
  await assert.rejects(client.verifyConnection(), actual => actual === error);
  assert.equal(writes.at(-1)[3], 'Connection verification failed');
  assert.ok(!JSON.stringify(writes).includes('private'));
}

verifyFailure().then(() => console.log('PASS application log domains, level gate, bounded repeats, clock rollback and sink failures'));
