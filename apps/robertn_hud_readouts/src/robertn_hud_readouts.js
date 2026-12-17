// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * robertn_hud_readouts - the gear, the car ahead (its time gap big, the
 * speed difference and the distance small), Sport's gauges and the blind
 * spot on the HUD, beside BMW's own speed. Split out of
 * robertn_waze_cluster, which keeps the map and the turn arrow; built as
 * Redline is (cauliflowermossgrape/idrive7-apps): autostart, CPU-drawn image
 * layers, mapped only with the ignition on, a standing app on the shared
 * HUD claim (src/hud.js).
 *
 * One page (Home: HUD readouts): Show on the HUD, Sport gauges in Sport, the
 * status line, then the layout: Test on HUD (made-up values while the page
 * is open), the Element drop-down, its Position, Move left, right, up and
 * down (layout.js STEP, FINE_STEP with Fine steps ticked), Smaller, Bigger,
 * Reset this element and Reset all. Every change is drawn at once and kept
 * (setting.js). The page is in English.
 */
'use strict';

const OnlineApp = require('oap-sdk/src/core/OnlineApp.js');
const logging = require('oap-sdk/src/logging/logging');
const someipBuilders = require('oap-sdk/src/someip/someipBuilders');
const { ClusterRender } = require('./cluster_render_client.js');
const { HudSignals } = require('./signals.js');
const { MirrorLamps } = require('./mirror.js');
const { Hud } = require('./hud.js');
const { HudClaim } = require('./hud_claim.js');
const { Setting } = require('./setting.js');
const layout = require('./layout.js');

const logger = logging.getSDKLogger();
const ID = 'robertn_hud_readouts';

// Keep a bounded, local startup trace even when the SDK log isn't collected.
function trace(stage, err) {
    try {
        const fs = require('fs');
        const file = require('path').join(process.env.HOME || process.cwd(), 'hud-startup.log');
        const line = new Date().toISOString() + ' ' + stage +
            (err ? ' ' + String(err.message || err).replace(/[\r\n]/g, ' ').slice(0, 240) : '') + '\n';
        if (fs.existsSync(file) && fs.statSync(file).size > 16384) fs.writeFileSync(file, line);
        else fs.appendFileSync(file, line);
    } catch (ignored) { /* read-only home must never prevent startup */ }
}

const STATE_NAME = 'ST_OnlineApps_HudReadouts';
const N = {
    on: 'hroOn', sport: 'hroSport', status: 'hroStatus', test: 'hroTest', element: 'hroElement', pos: 'hroPos',
    fine: 'hroFine', left: 'hroLeft', right: 'hroRight', up: 'hroUp', down: 'hroDown', smaller: 'hroSmaller',
    bigger: 'hroBigger', reset: 'hroReset', resetAll: 'hroResetAll',
};
const MOVES = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };
const PRESS_DEDUPE_MS = 400;
const HIDE_SETTLE_MS = 800;

/* the status line's words for hud.js's reasons */
const STATUS = {
    shown: 'On the HUD',
    off: 'Off',
    quarantined: 'Kept off the HUD until the car is next switched on',
    'car off': 'Waiting for the ignition',
    'car starting': 'Waiting for the car to start',
    'waiting for the car': 'Waiting for the car',
    'given way': 'Another app has the HUD',
    'HUD off': 'The HUD is switched off',
};

/* RHMI event values arrive as booleans, or as 1/0 on some HMIs. */
function isTrue(raw) {
    return raw === true || raw === 'true' || raw === 1 || raw === '1';
}

class HudReadoutsApp extends OnlineApp {
    constructor() {
        super();
        this._state = null;
        this._rhmiReady = false;
        this._entryReady = false;
        this._pendingEntry = null;
        this._hudFailure = false;
        this._components = {};
        this._lastPress = {};
        this._written = {};
        this._visible = false;
        this._hideTimer = null;
        this._at = 0;          /* the element chosen */
        this._fine = false;
        this._testing = false;
        this._shutdownPromise = null;
        this._setting = new Setting({ log: logger });
        const build = (iface, instance) => someipBuilders.buildTypedProxy(iface, instance);
        this._hud = new Hud({
            log: logger,
            id: ID,
            claim: HudClaim,
            signals: new HudSignals({ build: build, log: logger,
                lamps: (onChange) => new MirrorLamps({ build: build, log: logger, onChange: onChange }) }),
            render: () => new ClusterRender(ID),
            layout: this._setting.layout,
            sport: this._setting.sport,
        });
        this._hud.on('state', () => this._render());

        this.on('initialized', () => {
            Promise.resolve().then(() => this._appInitialized()).catch((err) => {
                trace('initialization failed', err);
                logger.error(`${ID} init failed: ${err && err.message}`);
            });
        });
        this.on('shutdown', (reason) => this._handleShutdown(reason));
        this.on('error', (err) => logger.warn(`OnlineApp error: ${err && err.message}`));
        this.on('entryPointExecute', (uuid) => this._onEntryPointExecute(uuid));
        this.on('changeVisibility', (data) => {
            if (data && data.visible === false) this._setVisible(false);
        });
    }

    _enableReadouts(on) {
        this._hudFailure = false;
        try {
            this._hud.setEnabled(on);
        } catch (err) {
            this._hudFailure = true;
            trace('HUD startup failed', err);
            logger.error(`${ID} HUD failed: ${err.message}`);
            // Reset partial subscriptions so toggling the setting retries.
            try { this._hud.setEnabled(false); } catch (cleanup) { trace('cleanup failed', cleanup); }
        }
    }

    _appInitialized() {
        if (this._shutdownPromise) return Promise.resolve();
        trace('SDK initialized');
        this._enableReadouts(this._setting.on);
        if (!this.rhmiApplication) {
            trace('no RHMI application');
            return this.initialized();
        }
        const data = this.getVisibilityData && this.getVisibilityData();
        const foreground = ['ENTRY_POINT', 'LUM', 'BOOKMARK', 'START_WIDGET',
            'TRIGGER_HMI', 'SPEECH_COMMAND'].includes((data && data.reason) || this.startReason);
        return this._setupRhmi()
            .then(() => this._registerEntryPoints())
            .then(() => {
                trace('entry mapped');
                if (foreground || this._pendingEntry) {
                    Promise.resolve(this.registerActive()).catch((err) => trace('active failed', err));
                }
                return this.initialized();
            })
            .then(() => {
                if (this._shutdownPromise) return;
                this._entryReady = true;
                const uuid = this._pendingEntry ||
                    (this.getLastExecutedEntryPointUuid && this.getLastExecutedEntryPointUuid()) ||
                    (foreground && this._mappedUuid);
                this._pendingEntry = null;
                trace('ready');
                if (uuid) return this._onEntryPointExecute(uuid);
            });
    }

    _setupRhmi() {
        const rhmi = this.rhmiApplication;
        this._state = rhmi.getByName(STATE_NAME);
        if (!this._state) return Promise.reject(new Error(`uiDescription has no ${STATE_NAME}`));
        const names = Object.keys(N).map((k) => N[k]);
        names.forEach((name) => { this._components[name] = rhmi.getByName(name); });
        const missing = names.filter((name) => !this._components[name]);
        if (missing.length) return Promise.reject(new Error(`uiDescription lacks ${missing.join(', ')}`));

        this._bind(N.on, () => {
            /* the HMI ticks the box itself; the setting decides what it shows */
            delete this._written[`selected:${N.on}`];
            this._setting.set({ on: !this._setting.on });
            this._enableReadouts(this._setting.on);
            this._render();
        });
        this._bind(N.sport, () => {
            delete this._written[`selected:${N.sport}`];
            this._setting.set({ sport: !this._setting.sport });
            this._hud.setSport(this._setting.sport);
            this._render();
        });
        this._bind(N.test, () => {
            delete this._written[`selected:${N.test}`];
            this._testing = !this._testing;
            this._applyTest();
            this._render();
        });
        this._components[N.element].on('action', (ev) => this._press(N.element, () => {
            delete this._written[`cell:${N.element}:SelectedItem`];
            const at = Number(ev && ev.row);
            if (at >= 0 && at < layout.ELEMENTS.length) this._at = at;
            this._applyTest();
            this._render();
        }));
        Object.keys(MOVES).forEach((dir) => this._bind(N[dir], () => {
            const step = this._fine ? layout.FINE_STEP : layout.STEP;
            this._setLayout(layout.move(this._setting.layout, this._element(), MOVES[dir][0] * step, MOVES[dir][1] * step));
        }));
        this._bind(N.smaller, () => this._setLayout(layout.resize(this._setting.layout, this._element(), -1)));
        this._bind(N.bigger, () => this._setLayout(layout.resize(this._setting.layout, this._element(), 1)));
        this._bind(N.fine, () => {
            delete this._written[`selected:${N.fine}`];
            this._fine = !this._fine;
            this._render();
        });
        this._bind(N.reset, () => this._setLayout(layout.reset(this._setting.layout, this._element())));
        this._bind(N.resetAll, () => this._setLayout(layout.reset(this._setting.layout)));

        rhmi.on('restoreHmi', () => {
            logger.info('RESTORE_HMI: re-pushing page content');
            this._written = {};
            this._render();
        });
        this._state.on('visible', (event) => this._pageVisible(isTrue(event && event.visible)));
        return Promise.resolve(this._state.updateResources()).then(() => {
            logger.info(`page ready: ${names.length} components found`);
            this._rhmiReady = true;
            this._render();
        });
    }

    _bind(name, handler) {
        this._components[name].on('action', () => this._press(name, handler));
    }

    _press(name, handler) {
        const now = Date.now();
        if (now - (this._lastPress[name] || 0) < PRESS_DEDUPE_MS) return;
        this._lastPress[name] = now;
        logger.info(`BUTTON ACTION ${name}`);
        try {
            handler();
        } catch (err) {
            logger.warn(`${name} failed: ${err && err.message}`);
        }
    }

    /* The app manager inserts the tile from application.json and hands it over at start. */
    _registerEntryPoints() {
        const descriptions = (this.appDescription && this.appDescription.application.entryPoints) || [];
        const ours = this.getEntryPoints().find((ep) => descriptions.some((d) => d.uuid === ep.getDescription().uuid));
        if (!ours) return Promise.reject(new Error('no entry point handed over by the manager'));
        const description = ours.getDescription();
        this._mappedUuid = description.uuid;
        return ours.init()
            .then(() => this.rhmiApplication.mapEntryState(description.uuid, this._state))
            .then(() => ours.setAvailability('ENABLED'))
            .then(() => logger.info(`entry point ${description.name} ENABLED`));
    }

    _onEntryPointExecute(uuid) {
        if (this._shutdownPromise || !uuid) return Promise.resolve();
        if (!this._entryReady) {
            this._pendingEntry = uuid;
            return Promise.resolve();
        }
        this._setVisible(true);
        return Promise.resolve().then(() => this.rhmiApplication.openEntryState(uuid))
            .catch((err) => logger.warn(`openEntryState failed: ${err && err.message}`));
    }

    _pageVisible(visible) {
        if (this._shutdownPromise) return;
        clearTimeout(this._hideTimer);
        this._hideTimer = null;
        if (visible) {
            this._setVisible(true);
            this._render();
        } else {
            this._hideTimer = setTimeout(() => {
                this._hideTimer = null;
                this._setVisible(false);
            }, HIDE_SETTLE_MS);
        }
    }

    _setVisible(visible) {
        if (!visible && this._testing) {
            /* the test is for the page: leaving it ends it */
            this._testing = false;
            this._applyTest();
        }
        if (this._shutdownPromise || this._visible === visible) return;
        this._visible = visible;
        logger.info(`page ${visible ? 'visible' : 'hidden'}`);
        if (!this._initialized || !this._appStatusService) return;
        const reports = visible ? [this.registerActive(), this.registerHmiVisible()]
            : [this.unregisterHmiVisible(), this.registerInactive()];
        reports.forEach((r) => Promise.resolve(r).catch((err) => logger.warn(`app status report failed: ${err && err.message}`)));
    }

    _element() {
        return (layout.ELEMENTS[this._at] || layout.ELEMENTS[0])[0];
    }

    _applyTest() {
        this._hud.setTest(this._testing ? layout.testMode(this._element()) : null);
    }

    _setLayout(l) {
        this._setting.set({ layout: l });
        this._hud.setLayout(this._setting.layout);
        this._render();
    }

    /* ---- rendering ---- */
    _write(name, text) {
        if (this._written[name] === text) return;
        this._written[name] = text;
        Promise.resolve(this._components[name].setValue(0, 'Text', text, 'Text'))
            .catch((err) => logger.warn(`${name} render failed: ${err && err.message}`));
    }

    _writeCell(name, cell, value, type, row) {
        const key = `cell:${name}:${row == null ? '' : `${row}:`}${cell}`;
        if (this._written[key] === value) return;
        this._written[key] = value;
        const comp = this._components[name];
        Promise.resolve(row == null ? comp.setValue(cell, value, type) : comp.setValue(row, cell, value, type))
            .catch((err) => logger.warn(`${name} ${cell} failed: ${err && err.message}`));
    }

    _setEnabled(name, enabled) {
        const key = `enabled:${name}`;
        if (this._written[key] === enabled) return;
        this._written[key] = enabled;
        const comp = this._components[name];
        Promise.resolve(comp.setEnabled ? comp.setEnabled(enabled) : comp.setProperty('Enabled', enabled ? 1 : 0, 'UInt'))
            .catch((err) => logger.warn(`${name} enable failed: ${err && err.message}`));
    }

    _setSelected(name, selected) {
        const key = `selected:${name}`;
        if (this._written[key] === selected) return;
        this._written[key] = selected;
        Promise.resolve(this._components[name].setValue(0, 'eParam_RowSelected', selected, 'Bool'))
            .catch((err) => logger.warn(`${name} select failed: ${err && err.message}`));
    }

    _render() {
        if (!this._rhmiReady || this._shutdownPromise) return;
        const on = this._setting.on;
        this._write(N.on, 'Show on the HUD');
        this._setSelected(N.on, on);
        this._write(N.sport, 'Sport gauges in Sport mode');
        this._setSelected(N.sport, this._setting.sport);
        this._setEnabled(N.sport, on);
        this._write(N.status, this._hudFailure ? 'HUD failed to start. Switch off and on to retry.' : `Status: ${STATUS[this._hud.state().reason] || this._hud.state().reason}`);
        this._write(N.test, 'Test on HUD (made-up values)');
        this._setSelected(N.test, this._testing);
        this._writeCell(N.element, 'HeaderText', 'Element', 'Text');
        layout.ELEMENTS.forEach((e, row) => this._writeCell(N.element, 'ItemText', e[1], 'Text', row));
        this._writeCell(N.element, 'SelectedItem', this._at, 'UInt');
        const el = this._element();
        this._write(N.pos, `Position: ${layout.describe(this._setting.layout, el)}`);
        this._write(N.left, 'Move left');
        this._write(N.right, 'Move right');
        this._write(N.up, 'Move up');
        this._write(N.down, 'Move down');
        this._write(N.smaller, 'Smaller');
        this._write(N.bigger, 'Bigger');
        this._write(N.fine, 'Fine steps');
        this._setSelected(N.fine, this._fine);
        this._write(N.reset, 'Reset this element');
        this._write(N.resetAll, 'Reset all');
        [N.test, N.element, N.left, N.right, N.up, N.down, N.smaller, N.bigger, N.fine, N.reset, N.resetAll]
            .forEach((name) => this._setEnabled(name, on));
    }

    _handleShutdown(reason) {
        if (this._shutdownPromise) return this._shutdownPromise;
        logger.info(`${ID} shutdown: ${JSON.stringify(reason)}`);
        clearTimeout(this._hideTimer);
        this._hud.setTest(null);
        this._hud.setEnabled(false);
        this._shutdownPromise = Promise.resolve()
            .then(() => this.destroyBundles().catch((err) => logger.info(`destroyBundles: ${err && err.message}`)))
            .then(() => process.exit(0));
        return this._shutdownPromise;
    }
}

trace('starting');
Promise.resolve().then(() => new HudReadoutsApp().start()).catch((err) => {
    trace('start failed', err);
    /* Stays resident so the manager can stop or restart it. */
    logger.error(`${ID} failed to start: ${err && err.message}`);
});
