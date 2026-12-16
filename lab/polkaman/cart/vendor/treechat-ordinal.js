// treechat-ordinal.js 1.0.0: what an HTML ordinal uses to talk to the Treechat page it runs in.
// Docs: https://treechat.com/treechat-ordinal
//
// Paste this whole file into your ordinal's HTML inside any <script> tag (plain or
// type="module"), before your own code. It declares treechat, createTreechat and
// TreechatError; then, in a module script or an async function:
//
//     const context = await treechat.context() // null outside Treechat
//
// Generated from bsv/ordinalClient/treechat-ordinal.js by build.cjs --paste; edit that file.

const { treechat, createTreechat, TreechatError } = (() => {
const VERSION = '1.0.0'

// How long each kind of call may wait. getViewer waits on the viewer's Connect, and a
// payment may wait on the viewer and then on the network.
const CONTEXT_TIMEOUT_MS = 2500
const VIEWER_TIMEOUT_MS = 10 * 60 * 1000
const LOOKUP_TIMEOUT_MS = 30 * 1000
const ACTION_TIMEOUT_MS = 10 * 1000
const WALLET_TIMEOUT_MS = 75 * 60 * 1000
// Treechat answers at most 50 addresses per getUsers call.
const USERS_PER_CALL = 50
// Calls a Treechat that predates capabilities (context version 1) answers.
const VERSION_1_CAPABILITIES = ['getContext', 'getViewer']
const WALLET_CALLS = [
    'getVersion',
    'getNetwork',
    'isAuthenticated',
    'waitForAuthentication',
    'getPublicKey',
    'createAction',
    'signAction',
    'abortAction',
]

/** An error from the embedding page, with the BRC-100 error code when it sent one. */
class TreechatError extends Error {
    constructor(message, code) {
        super(message)
        this.name = 'TreechatError'
        this.code = code
    }
}

/**
 * A client for the page embedding `self`. Ordinals use the `treechat` export; this is for
 * tests and for pages that embed more than one level deep.
 * @param {{ self?: Window, target?: Window | null }} options
 */
function createTreechat({ self = globalThis.window, target } = {}) {
    const parent =
        target === undefined ? (self && self.parent !== self ? self.parent : null) : target
    const prefix = `treechat-ordinal-${Math.random().toString(36).slice(2, 10)}`
    const pending = new Map()
    let nextId = 0
    let listening = false
    // The calls this page answers, from its first context. A failed ask is not kept.
    let supported

    function onMessage(event) {
        if (event.source !== parent) return
        const data = event.data
        if (!data || data.isInvocation !== false || !pending.has(data.id)) return
        const { resolve, reject, timer } = pending.get(data.id)
        clearTimeout(timer)
        pending.delete(data.id)
        if (data.status === 'success') resolve(data.result)
        else reject(new TreechatError(data.description || 'The call failed', data.code))
    }

    function send(type, call, args, timeoutMs) {
        if (!parent) return Promise.reject(new TreechatError('Not running inside a page'))
        if (!listening) {
            self.addEventListener('message', onMessage)
            listening = true
        }
        return new Promise((resolve, reject) => {
            const id = `${prefix}-${++nextId}`
            const timer = setTimeout(() => {
                pending.delete(id)
                reject(new TreechatError(`No answer to ${call}`))
            }, timeoutMs)
            pending.set(id, { resolve, reject, timer })
            // The embedding page's origin isn't known ahead of time (treechat.com, its app
            // host, a staging host), so the message goes to whichever page embeds the
            // ordinal. Nothing sent here is secret.
            parent.postMessage({ type, isInvocation: true, id, call, args }, '*')
        })
    }

    const treechatCall = (call, args = {}, timeoutMs = ACTION_TIMEOUT_MS) =>
        send('TREECHAT', call, args, timeoutMs)

    function capabilities() {
        if (!supported) {
            supported = api.context().then(found => {
                if (!found) supported = undefined
                else if (Array.isArray(found.capabilities)) return found.capabilities
                else if (found.version === 1) return VERSION_1_CAPABILITIES
                return []
            })
        }
        return supported.then(list => list || [])
    }

    async function requireCapability(name) {
        if (!(await capabilities()).includes(name)) {
            throw new TreechatError(`This page does not support ${name}`, 2)
        }
    }

    const api = {
        version: VERSION,

        /** Whether the ordinal is embedded in a page at all (not whether it is Treechat). */
        get embedded() {
            return !!parent
        },

        /**
         * Where the ordinal runs: { version, capabilities, ordinal, creator, owner,
         * viewerIsOwner, post, theme }, or null outside Treechat. viewerIsOwner is null until
         * the viewer connects; ask again after viewer() to learn it.
         */
        context() {
            return treechatCall('getContext', {}, CONTEXT_TIMEOUT_MS).catch(() => null)
        },

        /** Whether this Treechat answers a call, e.g. supports('getUsers'). */
        async supports(name) {
            return (await capabilities()).includes(name)
        },

        /**
         * The viewer: { username, avatarUrl, identityKey, paymentAddress, ordinalsAddress }.
         * Send sats to paymentAddress and 1-sat ordinals to ordinalsAddress. Treechat asks the
         * viewer to Connect the first time; rejects if they decline.
         */
        async viewer() {
            await requireCapability('getViewer')
            return treechatCall('getViewer', {}, VIEWER_TIMEOUT_MS)
        },

        /**
         * Treechat names behind payment or ordinals addresses: { [address]: { address,
         * username, avatarUrl } }, username and avatarUrl null when no single account claims
         * the address. Needs no Connect. Any number of addresses; they are asked 50 at a time.
         * Treechat allows each ordinal 500 distinct addresses per visit.
         * @param {string[]} addresses
         */
        async users(addresses) {
            if (!Array.isArray(addresses))
                throw new TreechatError('users() takes a list of addresses', 6)
            await requireCapability('getUsers')
            const wanted = [...new Set(addresses)]
            const result = {}
            for (let start = 0; start < wanted.length; start += USERS_PER_CALL) {
                const batch = wanted.slice(start, start + USERS_PER_CALL)
                Object.assign(
                    result,
                    await treechatCall('getUsers', { addresses: batch }, LOOKUP_TIMEOUT_MS),
                )
            }
            return result
        },

        /** Opens a Treechat profile. Only a user this ordinal was shown (by users(), viewer(),
         * or as the context's creator or owner) can be opened. */
        async openProfile(username) {
            await requireCapability('openProfile')
            await treechatCall('openProfile', { username })
        },

        /** Opens the post the ordinal is in. */
        async openPost() {
            await requireCapability('openPost')
            await treechatCall('openPost')
        },

        /**
         * A BRC-100 wallet over the embedding page (getVersion, getNetwork, isAuthenticated,
         * waitForAuthentication, getPublicKey, createAction, signAction, abortAction). Each
         * method takes the BRC-100 args object and resolves to its result.
         */
        wallet() {
            return Object.fromEntries(
                WALLET_CALLS.map(call => [
                    call,
                    (args = {}) => send('CWI', call, args, WALLET_TIMEOUT_MS),
                ]),
            )
        },
    }
    return api
}

const treechat = createTreechat()

return { treechat, createTreechat, TreechatError }
})()
