// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
/* stream_rescue.js: CarPlay restarted once, early in a boot, only after a
 * wireless CarPlay session has run sessionMs and the render has said
 * "Stream lost" for lostMs without a break; never for Android Auto, after
 * the start window, twice, or once done. */
var assert = require('assert');
var R = require('../stream_rescue.js');
var Rescue = R.Rescue;

var CP = { name: 'carplay', pid: '100' }, AA = { name: 'aapd', pid: '200' };
var LOST = R.LOST;

function run(r, from, to, step, uptime0, session, reason) {
    var why = null;
    for (var t = from; t <= to && !why; t += step)
        why = r.poll(t, uptime0 + t, session, reason);
    return why;
}

(function () {
    var r = new Rescue();
    assert.strictEqual(r.poll(0, 40000, CP, LOST), null, 'a session just found: no');
    assert.strictEqual(run(r, 5000, 25000, 5000, 40000, CP, LOST), null, 'lost 25 s, session 25 s: not yet');
    var why = r.poll(30000, 70000, CP, LOST);
    assert.ok(why && /missed the start of the CarPlay stream/.test(why) && /30 s/.test(why), why);
    assert.ok(r.done);
    assert.strictEqual(run(r, 35000, 200000, 5000, 40000, CP, LOST), null, 'once only');
    console.log('ok   lost through a CarPlay session\'s start: restarted once');
})();

(function () {
    var r = new Rescue();
    assert.strictEqual(run(r, 0, 60000, 5000, 30000, CP, ''), null, 'a stream that decodes: never');
    assert.strictEqual(run(r, 65000, 80000, 5000, 30000, CP, LOST), null, 'lost 15 s: not yet');
    assert.strictEqual(r.poll(85000, 115000, CP, 'Waiting for the phone\'s map'), null, 'a break');
    assert.strictEqual(run(r, 90000, 105000, 5000, 30000, CP, LOST), null, 'the 20 s start again after a break');
    assert.ok(r.poll(110000, 140000, CP, LOST), '20 s without a break');
    console.log('ok   lost only counts without a break');
})();

(function () {
    var r = new Rescue();
    assert.strictEqual(run(r, 0, 120000, 5000, 30000, AA, LOST), null, 'Android Auto: never');
    assert.strictEqual(run(r, 125000, 240000, 5000, 30000, null, LOST), null, 'no wireless session: never');
    console.log('ok   never for Android Auto or without a wireless CarPlay session');
})();

(function () {
    var r = new Rescue();
    assert.strictEqual(run(r, 0, 25000, 5000, 30000, CP, LOST), null);
    var other = { name: 'carplay', pid: '101' };
    assert.strictEqual(run(r, 30000, 55000, 5000, 30000, other, LOST), null, 'a new CarPlay process: its own 30 s');
    assert.ok(r.poll(60000, 90000, other, LOST), 'then restarted');
    console.log('ok   a new CarPlay process starts the counts again');
})();

(function () {
    var r = new Rescue();
    var start = R.WINDOW_MS - 10000;
    assert.strictEqual(run(r, 0, 60000, 5000, start, CP, LOST), null, 'the window ends mid-wait: never');
    assert.ok(r.done, 'past the window: done for the boot');
    assert.strictEqual(run(r, 65000, 200000, 5000, 0, CP, LOST), null, 'and stays done');
    var late = new Rescue();
    assert.strictEqual(run(late, 0, 120000, 5000, 3600000, CP, LOST), null, 'an hour into the drive: never');
    var unknown = new Rescue();
    assert.strictEqual(run(unknown, 0, 120000, 5000, Infinity, CP, LOST), null, 'uptime not known: never');
    console.log('ok   only in the first 10 minutes after the head unit starts');
})();

(function () {
    var r = new Rescue({ done: true });
    assert.strictEqual(run(r, 0, 200000, 5000, 30000, CP, LOST), null);
    console.log('ok   done already (this boot\'s mark, or stream_rescue = 0): never');
})();

console.log('stream_rescue: all passed');
