# ID7 CarPlay HUD navigation

Reviewed on AlexOltean162/idrive-apps at 53c265460985c82a696ef23dcba7f47bba17c5cf (app 0.7.12, tool 0.16.16). The earlier 1b118dce baseline predates the layout test and aligned map geometry. This is a display change. No vehicle coding, patches to the phone callbacks, service writes or new bus subscriptions.

## Why the factory card could return

Cinemo's iAP2 update and manoeuvre callbacks are copied by libwocpatch and forwarded unchanged. The H.264 stream, the selected BMW provider, individual turn data and the ability to draw a RAMSES scene are separate signals. The previous status relied on a drawable turn or an explicitly empty list, and required state 1 with recent distance text or list traffic. A calculating or rerouting update could therefore release the roadbook. The hook actually omits the array bit when its length is zero. A sent zero count now clears the old turn. An omitted count alone says nothing.

GuidanceLink reads Guidance 0xFB1A events 0x8002 and 0x8015 and GuidanceEventList 0xFB1B event 0x8002. A route box alone cannot authorize CarPlay takeover. The hook socket checks kernel credentials and resolves the CarPlay user cia_13002 on the unit. This verifies a service account, not the identity of an individual handset. The provider can arrive before or after a fresh hook update. Neither source can authorize takeover alone. A BMW-native route or incompatible provider yields.

The code for methods 9, 11 and 13 on ProjectedModeGuiding 0xFB35 is in the Android Auto path. No matching CarPlay method trace or verified CarPlayManager.projectedGuidanceActive binding was available. No assumption about either is used here. No verified HUD-only HMI presentation control was found.

## Decisions and limits

The daemon checks an active provider, fresh hook data and live, unfrozen transport without a reported loss. The connection can be live before the first picture. An example cannot claim. The following phase numbers appear in HUDNAV output.

|Phase|Meaning|HUD decision with verified transport|
|---|---|---|
|0|Idle, no route or hook|Release|
|1|Calculating, state 3|Silent lease|
|2|Acquiring, states 4 or 6 or waiting for the first usable list or index|Silent lease|
|3|Active, state 1 and a fresh resolved turn|Check instruction and lane support. Unsupported guidance yields. Distant instructions can stay visually quiet.|
|4|Quiet, fresh explicit empty list|Silent lease|
|5|Rerouting, state 5|Clear old directions and keep a silent lease|
|6|Arrival, state 2|Release|
|7|Unavailable or stale|Release|
|8|Factory fallback, mismatched provider|Release|

Session and turn clocks have separate 3000 ms limits. A state-only update cannot refresh a displayed turn. Missing first lists and unresolved indices get at most 3000 ms from the first miss, even if the same index keeps arriving. Disconnection, source changes and terminal transitions invalidate cached data. A lifetime in status.json bounds the last snapshot if the daemon stops. Claim transitions are written without waiting for the normal one-second heartbeat. The JS client polls every 250 ms, subject to scheduling and I/O. The independent renderer deadline stays 3500 ms from the last successful renewal. This is not a guaranteed end-to-end delay. Short gaps with no credible phone evidence deliberately return control to the factory display.

Maps, lane strips, names and visible arrows do not create the lease. A live, ready claim layer does. The renderer still yields to warnings and locks. The stock speed display and vehicle alert sources are untouched. A missing lane recommendation at a lane-critical fork is a reason to fall back.

## What is known about the scenes

The HmiMain3D roadbook identification in native/cluster-render/src/slots.cpp names 0x01000200, 0x01000201, 0x01000210 and 0x01000211 on the HUD. settings.cpp restricts replacement to those four. The ID7 configuration and holds.cpp constrain the G HUD to 0x323 and custom content 0x01000400. The popup slots are 0x321 and 0x322. The general is_guidance function includes other cluster content, including 0x01000314, a documented seat-belt warning panel. It is never a takeover list.

No stationary G20 M View capture links either “Calculating route” or “Route guidance” to one exclusive ID. A scene may carry multiple messages. An unknown ID, a popup, or a message embedded in shared safety content must remain visible. Missing display correlation means elimination of either message is unconfirmed.

## Stationary diagnostic procedure

1. Use a supervised bench or a parked vehicle only. Record firmware version, M View selection and the time of each observation. Leave hud_take_over_stock at 0 and the popup slots unchanged. On the matching builds only, add the temporary startup option `-s hud_nav_trace=1` to each service's normal invocation. Use the existing service manager in a maintenance session. Do not start a second instance. The map daemon ignores its legacy local.conf.
2. Collect only lines containing `HUDNAV ms=` from the two existing logs. Do not share full logs, status.json, lane dumps, images of road names or phone traces. The tagged lines use monotonic milliseconds from the same boot. A read-only extraction after capture is

   ```sh
   grep -h 'HUDNAV ms=' /var/opt/cluster-render/log/cluster-render.log /var/opt/waze-on-cluster/log/waze-on-cluster.log | sed 's/^.*HUDNAV ms=//' | sort -n
   ```

3. Compare idle, Google Maps route start, calculation, quiet route, a route change, cancellation, phone disconnect and intentional native BMW navigation. Mark the exact start and end of each unwanted label against the same boot's monotonic clock. Repeat. Check line-of-sight speed and normal display restoration. Do not induce warnings or drive to test. Use recorded or simulated warning traces for priority tests.
4. Correlate route, provider, guidance, phase, session_fresh, turn_fresh, transport, picture (0 none, 1 blank, 2 shown), lease and reason with the renderer's claim, slot, content, class, mapping and transition records. The daemon lease field is eligibility. Actual ownership requires a renderer claim and a successful mapping. A missing slot row in a partial report is not an unmap. A recurring unknown content ID needs independent registration evidence of exclusive navigation use before any code change.
5. Remove the temporary trace options. For immediate configuration rollback, set `hud_replace_navigation = 0` in the matching renderer's local configuration and reload through normal maintenance procedures. For full rollback restore the previously verified app, tool and renderer together via the normal deployment rollback mechanism, or revert this change in source and rebuild. Remove any new trace keys before downgrading. Keep the existing factory patch validation and recovery infrastructure intact.

## References

- [Upstream architecture and tests](https://github.com/robertnisipeanu/idrive-apps)
- [Waze HUD, separate G05 firmware example](https://github.com/JustAnotherPU/waze-hud)
- [Discussion of the HUD route box and phone differences](https://github.com/robertnisipeanu/idrive-apps/issues/55)
- [CarPlay build and second-display compatibility](https://github.com/robertnisipeanu/idrive-apps/issues/8)
