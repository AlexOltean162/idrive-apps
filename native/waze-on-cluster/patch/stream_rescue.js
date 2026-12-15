// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* stream_rescue — whether to restart CarPlay once because the map missed
 * the start of the phone's cluster stream.
 *
 * The phone sends its only keyframe when the cluster stream starts
 * (PATCH.md, "Keyframe cadence"). Where wireless CarPlay connects while the
 * head unit still starts and the render is not listening yet, the render
 * gets the stream without its keyframe, decodes nothing, and says "Stream
 * lost" until the phone reconnects: the map does not come up with the car.
 * A CarPlay restart starts a new session, whose stream starts with a
 * keyframe again, as unplugging the phone or turning its Wi-Fi off and on
 * does.
 *
 * poll(now, uptimeMs, session, reason) (now: a monotonic clock in ms;
 * uptimeMs: the head unit's time since boot; session: projection.js's,
 * { name, pid } or null; reason: the render's status reason, status.json)
 * answers why to restart CarPlay now, or null. It answers only once
 * (done), and only while all hold:
 *
 *   - a wireless CarPlay session, the same process, has run sessionMs;
 *   - the render has said "Stream lost" for lostMs without a break;
 *   - the head unit started at most windowMs ago: the start of a drive,
 *     never a restart in the middle of one (a call, say).
 *
 * The caller checks that CarPlay may be restarted (patchd restartBlocked)
 * and runs the patch, and marks the rescue done for the boot. Node 8 on
 * the unit. No dependencies. */

var LOST_MS = 20000;
var SESSION_MS = 30000;
var WINDOW_MS = 10 * 60000;
var LOST = 'Stream lost';

function Rescue(opts) {
    opts = opts || {};
    this.lostMs = opts.lostMs || LOST_MS;
    this.sessionMs = opts.sessionMs || SESSION_MS;
    this.windowMs = opts.windowMs || WINDOW_MS;
    this.done = !!opts.done;
    this.lostSince = null;
    this.session = null;        /* 'carplay-<pid>' */
    this.sessionSince = null;
}

Rescue.prototype.poll = function (now, uptimeMs, session, reason) {
    if (this.done)
        return null;
    var key = session && session.name === 'carplay' ? 'carplay-' + session.pid : null;
    if (key !== this.session) {
        this.session = key;
        this.sessionSince = key ? now : null;
        this.lostSince = null;
    }
    if (reason === LOST) {
        if (this.lostSince === null)
            this.lostSince = now;
    } else {
        this.lostSince = null;
    }
    if (!key || this.lostSince === null)
        return null;
    if (!(uptimeMs <= this.windowMs)) {
        /* past the start of the drive: never again this boot */
        this.done = true;
        return null;
    }
    if (now - this.sessionSince < this.sessionMs || now - this.lostSince < this.lostMs)
        return null;
    this.done = true;
    return 'the map missed the start of the CarPlay stream (' + LOST + ' for ' + Math.round((now - this.lostSince) / 1000) +
        ' s, ' + Math.round(uptimeMs / 1000) + ' s after the head unit started)';
};

module.exports = { Rescue: Rescue, LOST: LOST, LOST_MS: LOST_MS, SESSION_MS: SESSION_MS, WINDOW_MS: WINDOW_MS };
