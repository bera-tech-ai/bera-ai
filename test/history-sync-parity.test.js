'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const startPath = path.join(__dirname, '..', 'Connection', 'start.js')
const startSrc = fs.readFileSync(startPath, 'utf8')
const pkg = JSON.parse(fs.readFileSync(
    path.join(__dirname, '..', 'package.json'), 'utf8'))

// Bera's instruction (2026-12-17): port the cloud-bera agent (promo and
// everything) into bera-ai WITHOUT changing its connection anywhere —
// "Dont interfere with its pairing and connecting". Connection/start.js
// is byte-identical to bera-ai main 1f28051; cloud hooks live in
// Library/lib/cloud-hooks.js instead.
test('Connection/start.js is byte-identical to bera-ai main (frozen)', () => {
    const sha = crypto.createHash('sha256').update(fs.readFileSync(startPath)).digest('hex')
    assert.equal(sha, 'fb35c8de1d6963bf1cfe274513ae181060856d61ab514cb880fe625aed001098')
})

test('baileys stays @whiskeysockets/baileys rc.9, sharp single-copy pin', () => {
    assert.equal(pkg.dependencies['@whiskeysockets/baileys'], '^7.0.0-rc.9')
    assert.equal(pkg.dependencies['@lordeagle21/baileys'], undefined)
    assert.equal(pkg.dependencies['sharp'], '0.33.2')
    assert.equal(pkg.overrides['sharp'], '$sharp')
    assert.equal(pkg.name, 'bera-ai')
    assert.equal(pkg.main, 'Connection/start.js')
    assert.equal(pkg.scripts.start, 'node ./Connection/start.js')
})

test('frozen socket/pairing options unchanged', () => {
    assert.match(startSrc, /fetchLatestBaileysVersion/)
    assert.match(startSrc, /browser: \['Ubuntu', 'Chrome', '22\.0\.0'\]/)
    assert.match(startSrc, /markOnlineOnConnect: true/)
    assert.match(startSrc, /syncFullHistory: false/)
    assert.match(startSrc, /keepAliveIntervalMs: 20000/)
    assert.match(startSrc, /connectTimeoutMs:\s+90000/)
    assert.match(startSrc, /defaultQueryTimeoutMs: 30000/)
    assert.match(startSrc, /retryRequestDelayMs: 250/)
    assert.match(startSrc, /requestPairingCode\(phoneNumber\)/)
    assert.doesNotMatch(startSrc, /shouldSyncHistoryMessage|autoReconnect|cloud-hooks/)
})

test('cloud hooks wired outside Connection', () => {
    const hooks = fs.readFileSync(
        path.join(__dirname, '..', 'Library', 'lib', 'cloud-hooks.js'), 'utf8')
    assert.match(hooks, /startScheduledPromoLoop/)
    assert.match(hooks, /deliverDue/)
    assert.match(hooks, /restoreCronJobs/)
    assert.match(hooks, /handleStatusMessage/)
    assert.match(hooks, /shouldProcessUpsertMessage\('append'/)
    assert.match(hooks, /loadPendingFromDb/)
    const handler = fs.readFileSync(
        path.join(__dirname, '..', 'Handler', 'index.js'), 'utf8')
    assert.match(handler, /cloud-hooks.*ensureCloudHooks/)
    const db = fs.readFileSync(
        path.join(__dirname, '..', 'Database', 'index.js'), 'utf8')
    assert.match(db, /cloud-hooks.*onDbReady/)
})
