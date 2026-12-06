const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Logger } = require('../src/logger');

test('log history is loaded after a restart and clear truncates the file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lumen-logs-'));
  const logDir = path.join(dir, 'logs');
  try {
    const first = new Logger(logDir);
    await first.init();
    first.info('web', 'started');
    first.error('cert', 'boom');
    await first.close();

    const second = new Logger(logDir);
    await second.init();
    const entries = second.list({ since: 0, limit: 10 });
    assert.equal(entries.length, 2);
    assert.equal(entries[0].message, 'started');
    assert.equal(entries[1].level, 'error');
    assert.equal(entries[1].source, 'cert');

    second.info('web', 'after restart');
    assert.equal(second.list({ since: 2, limit: 10 }).length, 1);

    await second.clear();
    assert.equal(second.list({ since: 0, limit: 10 }).length, 0);
    assert.equal(fs.statSync(path.join(logDir, 'app.log')).size, 0);

    second.warn('frp', 'after clear');
    await second.close();
    assert.equal(fs.readFileSync(path.join(logDir, 'app.log'), 'utf8').includes('after clear'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
