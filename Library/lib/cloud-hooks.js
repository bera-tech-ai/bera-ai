'use strict'

// ── Cloud-bera hooks, wired OUTSIDE the connection ─────────────────────────
// bera-ai's Connection/start.js is frozen (pairing/connecting untouched):
// it forwards only 'notify' upserts, handles status view with the legacy
// settings.autoStatusView key, anti-call with settings.anticall, and runs
// its own simple reminder + auto-bio loops on open.
//
// Everything cloud-bera normally starts from its Connection/start.js is
// therefore started here instead, without editing Connection/:
//   - scheduled group promo loop      (Library/actions/scheduled-promo)
//   - persistent reminders + cron     (Library/actions/reminders, scheduler)
//   - monitor restore                 (Library/lib/monitor)
//   - pending-confirmation restore    (Library/lib/wa-actions)
//   - status view/like for 'append'   (Library/lib/status-view)
//   - fresh fromMe 'append' self-chat routing to the Handler
//   - legacy settings mirrors (autoStatusView / anticall) so the frozen
//     connection's own status/anti-call handlers honour cloud toggles
//
// Entry points: Database/index.js initDb() calls onDbReady() (starts a
// watcher that finds global.conn as soon as start.js creates the socket),
// and Handler handleMessage() calls ensureCloudHooks(conn, handleMessage)
// as a backup. Listeners are registered once per socket; loops rebind to
// the newest socket after a reconnect. 'notify' messages are never touched
// here — start.js already forwards them, so nothing is handled twice.

let currentConn = null
let handleMessageFn = null
let watcherTimer = null
let reminderTimer = null
let cronRestored = false
let pendingRestored = false
const registeredSockets = new WeakSet()
const openedSockets = new WeakSet()
const seenAppendIds = new Set()

const syncLegacySettings = () => {
    try {
        const data = global.db?.data
        if (!data) return
        if (!data.settings || typeof data.settings !== 'object') data.settings = {}
        const { getToggle } = require('./bot-settings')
        // Frozen Connection/start.js reads these legacy keys directly.
        data.settings.autoStatusView = getToggle(data, 'autoStatusView')
        data.settings.anticall = getToggle(data, 'antiCall')
    } catch {}
}

const startLoops = (conn) => {
    if (!conn) return
    currentConn = conn
    global._conn = conn
    syncLegacySettings()

    try {
        const { startScheduledPromoLoop } = require('../actions/scheduled-promo')
        startScheduledPromoLoop(conn)
    } catch (e) { console.error('[PROMO] Promo loop failed to start:', e.message) }

    if (!reminderTimer) {
        // 5s tick (not the module's 30s loop): the frozen connection also
        // runs a legacy reminder loop that deletes due entries, so the
        // persistent loop must claim due reminders first. deliverDue is
        // called with the CURRENT socket each tick, so reconnects rebind.
        const tick = () => {
            if (!currentConn) return
            try {
                const { deliverDue } = require('../actions/reminders')
                deliverDue(currentConn).catch((e) => console.error('[REMINDER]', e.message))
            } catch (e) { console.error('[REMINDER] Reminder loop failed:', e.message) }
        }
        tick()
        reminderTimer = setInterval(tick, 5000)
        if (reminderTimer.unref) reminderTimer.unref()
        console.log('[REMINDER] Persistent reminder loop started (Africa/Nairobi)')
    }

    if (!cronRestored) {
        cronRestored = true
        try {
            const { restoreCronJobs } = require('../actions/scheduler')
            const restored = restoreCronJobs(conn)
            if (restored.restored) console.log(`[BOT] Restored ${restored.restored} cron job(s)`)
            if (restored.skipped) console.log(`[BOT] Skipped ${restored.skipped} saved cron job(s) (invalid expression)`)
        } catch (e) { console.error('[REMINDER] Could not restore cron jobs:', e.message) }
    }

    try {
        const monitorEnabled = global.db?.data?.settings?.monitorEnabled
        const monitorChat = global.db?.data?.settings?.monitorChat
        if (monitorEnabled && monitorChat) {
            const { init: initMon } = require('./monitor')
            initMon(conn)
            console.log('[BOT] 📊 Server monitor restored')
        }
    } catch (me) { console.log('[BOT] Monitor restore skipped:', me.message) }
}

const handleAppendUpsert = async (conn, messages) => {
    const { shouldProcessUpsertMessage } = require('./upsert-filter')
    for (const msg of messages || []) {
        const id = msg?.key?.id
        if (id) {
            if (seenAppendIds.has(id)) continue
            seenAppendIds.add(id)
            if (seenAppendIds.size > 2000) seenAppendIds.clear()
        }
        if (msg.key?.remoteJid === 'status@broadcast') {
            const { handleStatusMessage } = require('./status-view')
            await handleStatusMessage(conn, msg, global.db?.data || {}).catch(e =>
                console.log('[STATUS] handler error:', e?.message || e))
            continue
        }
        if (!shouldProcessUpsertMessage('append', msg)) continue
        const mtype = msg.message ? Object.keys(msg.message).find(k => k !== 'messageContextInfo') : ''
        if (mtype === 'protocolMessage' || mtype === 'senderKeyDistributionMessage') continue
        if (typeof handleMessageFn === 'function') {
            await handleMessageFn(conn, msg).catch(e => console.error('[MSG ERROR]', e.message))
        }
    }
}

const registerSocket = (conn) => {
    if (!conn || typeof conn.ev?.on !== 'function') return
    currentConn = conn
    if (registeredSockets.has(conn)) return
    registeredSockets.add(conn)

    conn.ev.on('connection.update', (update) => {
        if (update?.connection === 'open') {
            openedSockets.add(conn)
            startLoops(conn)
        }
    })

    // 'append' only: 'notify' is forwarded by the frozen connection.
    conn.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'append') return
        await handleAppendUpsert(conn, messages).catch(e =>
            console.error('[HOOKS] append upsert error:', e?.message || e))
    })
}

const startConnWatcher = () => {
    if (watcherTimer) return
    const tick = () => {
        syncLegacySettings()
        const conn = global.conn
        if (conn && conn !== currentConn) registerSocket(conn)
        else if (conn) currentConn = conn
        // Socket already open before we registered (first message path):
        // start loops once so promos/reminders arm without waiting for a
        // reconnect. conn.user is set once paired.
        if (conn && conn.user?.id && !openedSockets.has(conn)) {
            openedSockets.add(conn)
            startLoops(conn)
        }
    }
    tick()
    watcherTimer = setInterval(tick, 1000)
    if (watcherTimer.unref) watcherTimer.unref()
}

const onDbReady = () => {
    syncLegacySettings()
    if (!pendingRestored) {
        pendingRestored = true
        try {
            const { loadPendingFromDb } = require('./wa-actions')
            const restored = loadPendingFromDb()
            if (restored) console.log(`[DB] Restored ${restored} pending confirmation token(s)`)
        } catch (error) { console.error('[DB] Could not restore pending confirmations:', error.message) }
    }
    startConnWatcher()
}

const ensureCloudHooks = (conn, handleMessage) => {
    if (typeof handleMessage === 'function') handleMessageFn = handleMessage
    if (!handleMessageFn) {
        try { handleMessageFn = require('../../Handler').handleMessage } catch {}
    }
    onDbReady()
    if (conn) {
        registerSocket(conn)
        if (conn.user?.id && !openedSockets.has(conn)) {
            openedSockets.add(conn)
            startLoops(conn)
        }
    }
}

module.exports = {
    ensureCloudHooks,
    onDbReady,
    startConnWatcher,
    registerSocket,
    startLoops,
    syncLegacySettings,
    _handleAppendUpsert: handleAppendUpsert,
    _setHandleMessage: (fn) => { handleMessageFn = fn },
}
