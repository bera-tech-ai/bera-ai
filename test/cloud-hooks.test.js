'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('events')

const hooks = require('../Library/lib/cloud-hooks')

const fakeConn = () => {
    const ev = new EventEmitter()
    return { ev, user: { id: '254700000000@s.whatsapp.net' }, sent: [], read: [],
        async sendMessage(jid, content) { this.sent.push({ jid, content }); return { key: { id: 'x' } } },
        async readMessages(keys) { this.read.push(keys) } }
}

test('append self-chat command routes to handler once, notify untouched', async () => {
    const conn = fakeConn()
    const seen = []
    hooks._setHandleMessage(async (c, msg) => { seen.push(msg.key.id) })
    global.db = { data: { settings: {}, scheduledPromos: [], reminders: [], cronJobs: [] }, write: async () => {} }
    hooks.registerSocket(conn)
    const msg = { key: { id: 'A1', fromMe: true, remoteJid: '254700000000@s.whatsapp.net' },
        messageTimestamp: Math.floor(Date.now() / 1000), message: { conversation: '.ping' } }
    conn.ev.emit('messages.upsert', { type: 'append', messages: [msg] })
    conn.ev.emit('messages.upsert', { type: 'append', messages: [msg] }) // dupe
    conn.ev.emit('messages.upsert', { type: 'notify', messages: [{ ...msg, key: { ...msg.key, id: 'A2' } }] })
    await new Promise(r => setTimeout(r, 50))
    assert.deepEqual(seen, ['A1'])
})

test('legacy settings mirrors follow cloud toggles', () => {
    global.db = { data: { settings: { antiCall: true, autoStatusView: false } }, write: async () => {} }
    hooks.syncLegacySettings()
    assert.equal(global.db.data.settings.anticall, true)
    assert.equal(global.db.data.settings.autoStatusView, false)
})
