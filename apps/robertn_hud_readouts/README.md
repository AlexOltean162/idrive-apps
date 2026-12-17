# HUD readouts

The gear, the car ahead and the blind-spot warnings on the head-up display
of a BMW with iDrive 7, beside what BMW draws there itself. They moved
here from Maps on cluster (`robertn_waze_cluster`), which now draws only
the route on the HUD. The two apps share the HUD without overlapping. Needs
cluster-render.

[Interactive HUD preview](preview.html) — download and open locally to see sample junctions, gap colours and blind-spot warnings.

## What it shows

In a row under BMW's speed line:

- **Gear** centred between the speed unit and car icon by default. `D3`, `S4`, `M2`, `P`, `R`, `N`. In D the gear shows too, not
  only in manual.
- **Car ahead**, whenever the radar sees one, with or without cruise
  control:
  - The car icon stays white. The time gap, distance in metres and three bars beneath it are
    green from 1.5 s, yellow from 1.0 s to under 1.5 s and red below 1.0 s.
    Without a current time gap the distance and bars are neutral.
  - Beside it, small: how fast the gap closes or opens in km/h (a triangle
    up is closing, down is pulling away), and the distance in metres.
  - Closing speed has its own warning colour, amber from 5 km/h and red from 15 km/h.
  - Under 10 km/h only the distance shows. With no fresh speed the distance
    is the big number, and the closing speed still shows with its colour.
  - A dim grey car and dashes mean no car ahead (or no radar data). A car
    the radar loses for less than 2 s stays exactly as it was, so the row
    doesn't flick to dashes and back.
  - With the car still reported but the radar quiet, the gap reads steady
    (`0 km/h`) rather than going blank.
- **Blind spot:** an amber car with radar waves on the affected side, shown
  at once. Both icons sit level at the HUD's edges, under the height of the
  junction map and above the readouts' row, in the same place whether or
  not a route guides, so a lit warning never jumps.
- **Sport** (if ticked): a rev band, the gear big, a g-force circle, the
  car ahead in one line, and oil and coolant temperatures. Only while
  nothing else uses the top of the HUD (the HUD map or a route); otherwise
  the row above shows.

It comes up with the car: it waits for the ignition, then shows, and lets
go of the HUD when the car is switched off. Each readout fades in and out
in about a quarter of a second.

**Start check:** the first time it shows after the ignition, with the car
standing, everything lights for 2 seconds, both blind-spot icons and the
car-ahead row included, the way the cluster lights its warning lamps. It
doesn't run while the car moves, and stops if the car moves off.

## The app's page

- **Show on the HUD:** on by default.
- **Sport gauges in Sport mode.**
- **Status:** what it is doing (on the HUD, waiting for the car, HUD off,
  another app has the HUD).
- **Test on HUD (made-up values)** shows every readout with values that
  change, parked or not, for as long as the page is open.
- **Element**, **Move left / right / up / down** (10 px, or 1 px with
  **Fine steps**), **Smaller / Bigger**, **Reset this element** and
  **Reset all** place each readout. A move shows at once and is kept.

The page is in English only for now.

## Not yet seen on a car

The signals' names and scaling come from other iDrive 7 apps that read
them. The second car-ahead source's scaling is an assumption: every
minute while both report, the log has a `HUD readouts: gap sources` line
comparing them. If a reading is wrong, save the logs (Maps on cluster's
Logs page) and report it.

## For developers

```sh
node tools/test_hud.js   # decoders, the model, drawing against a fake renderer, layout, setting, page and packaging
node tools/build.js      # the package
```

`src/hud_claim.js` is Redline's HUD claim (MIT, attribution in the file),
so standing HUD apps give way to each other. `src/cluster_render_client.js`
is a copy of `native/cluster-render/js/`.
