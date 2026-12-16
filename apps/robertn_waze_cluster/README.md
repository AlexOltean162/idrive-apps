# Maps on cluster

Shows your phone's navigation map on the instrument cluster of a BMW with
iDrive 7. It can also show it on the head-up display (experimental).

- **CarPlay:** Waze, Apple Maps, Google Maps or Yandex Maps.
- **Android Auto:** Google Maps.

Whether your car and its software are supported can differ for CarPlay and
Android Auto. The app's **Status** for each tells you.

![The map on the cluster](../../docs/hud/cluster-map.jpg)

## Install

1. In the [mgu Store](https://github.com/robertnisipeanu/mgu-store), install
   **Maps on cluster** from the `robertnisipeanu/idrive-apps` source (add the
   source if your Store doesn't list it). The Store installs everything it
   needs with it.
2. Restart the head unit when the Store asks.
3. In the car's settings, set **Instrument cluster > Central display area**
   to **Map view**.
4. Connect your phone and start navigation.

## What happens automatically

- Installing the app turns the map on for CarPlay and for Android Auto,
  each where your car supports it. You don't need to press anything.
- If a **Status** isn't `Patched` after the restart, see
  [If the map doesn't show](#if-the-map-doesnt-show).
- Updates keep it on.
- The map shows whenever your phone sends it. The app doesn't need to be
  open.
- The app starts with the head unit, so the [HUD readouts](#hud-readouts)
  show without opening it.

### Do I need to press Patch or Remove patch?

No. Leave them alone unless something is wrong.

- Press **Patch** when that phone type's **Status** says `Not patched`,
  `Removed`, `Update needed`, `Removed — head unit kept restarting` or
  `Removed — Android Auto crashed`. For any other Status, see
  [If the map doesn't show](#if-the-map-doesnt-show).
- **Remove patch** turns the map off for that phone type. Use it only if
  you want the map off, or to troubleshoot. It stays off, also after
  updates, until you press **Patch**.
- CarPlay and Android Auto are separate. If you only use CarPlay, leave
  Android Auto's buttons alone, and the other way round. Neither one
  affects the other.

![CarPlay's section: Status: Patched](docs/main-carplay.png)

## Settings

The app is in the head unit's display language.

**General**

- **Show on:** where the map shows: **Cluster** (the default), **HUD
  (experimental)**, **Cluster and HUD (experimental)** or **Off**. The
  change is immediate. **Off** shows BMW's own content on both.
- **Own settings for this driver:** ticked, the current driver profile
  keeps its own Show on, HUD size and HUD position.
  Show on and the HUD settings are greyed for a moment while the page loads
  the current driver's settings. Once any driver has own settings, they are
  also greyed for a moment after a driver change and while this checkbox's
  change is saved, and if the driver profile can't be read, they stay
  greyed and the page says `Driver profile can't be read`.
- **Hide BMW's turn box:** ticked (the default), BMW's turn-by-turn box on
  the cluster is hidden while the map shows.
- **Turn card:** the next manoeuvre (arrow, distance, road), the arrival
  time and the time left drawn over the cluster map during a route: **At the top** (the
  default), **Below the arrow** or **Off**. With CarPlay, your phone draws no
  turn card or arrival time of its own on the cluster map. Android Auto draws
  its own, so ours shows over it only once you choose a place.
- **Show an example:** an example turn card on the cluster for 10 seconds,
  to see where it sits.
- **Turn card position**, **Move left / Move right / Move up / Move down:**
  moves the turn card on the cluster 10 px a press from its usual place
  (held inside the map); **Turn card size**, **Smaller / Bigger:** 10 % a
  press, 50 to 200 %; **Reset turn card** puts it back. Each press shows the
  example card where it lands.
- While the turn card is on and the navigation guides with the map on the
  cluster, the cluster's central display area set to Off or Assisted
  Driving View leaves the card without manoeuvres; a line under these then
  says what to set: `Instrument cluster › Central display area: Map view or
  Route preview`.
- **Logs:** opens the Logs page (see below).

**HUD**

- **HUD map:** what the HUD map is doing.
- **Keep HUD map over BMW's pop-ups:** unticked (the default), the map steps
  aside while BMW's pop-ups and lists show on the HUD (calls, Traffic
  Camera Information, the media source list). Ticked, it
  stays.
- **HUD map near junctions only:** unticked (the default), the map shows
  on the HUD whenever it shows. Ticked, it shows near a roundabout or U-turn
  (400 m), a complex junction with reported road geometry (180 m), or the
  destination (150 m), and for four seconds after a junction. At exits,
  forks and motorway changes with missing lane data, the HUD yields to
  BMW's factory guidance. These are configurable approximation thresholds,
  not BMW's proprietary junction-view algorithm. **HUD map** then
  says `Waiting for a junction`. It needs a phone app that sends the car
  turn-by-turn guidance (Apple Maps, Google Maps, the Waze beta): with one
  that doesn't, the HUD keeps BMW's content.
- **Gear, car ahead and Sport gauges on the HUD:** ticked (the default),
  the [HUD readouts](#hud-readouts) below show. Unticked, the HUD shows
  BMW's content alone. One setting for every driver.
- **HUD layout:** opens the page that moves each readout, with a test
  that shows them all (see [HUD readouts](#hud-readouts)).
- **Size:** how wide the map is on the HUD.
- **Move left / Move right / Move up / Move down** and **Centre:** where the
  map sits on the HUD.
- **HUD map zoom**, **Zoom out / Zoom in:** 25 % a press, from 100 % (the
  whole picture from the phone) to 400 %: the middle of the picture, shown
  bigger. Held where the part shown would be smaller than the map on the
  HUD.

**CarPlay** and **Android Auto**

- **Status:** whether the map is on for that phone type.
- **Patch** and **Remove patch:** see
  [above](#do-i-need-to-press-patch-or-remove-patch).
- **CarPlay Wi-Fi** (CarPlay only): the Wi-Fi band your iPhone uses.
- **Zoom out / Zoom in** (Android Auto only): out shows more map, in shows
  bigger text.
- **Hide phone's turn card** (Android Auto only): hides Google Maps' own
  turn card at the top of the map.

**Restart head unit** shows when a change needs a restart. Press it to
apply the change. Android Auto's changes all wait for it: set what you
want first, then restart once.

## HUD readouts

![The HUD readouts, rendered from the app's own layout, shaders and font](docs/hud-readouts-preview.png)

They sit around what BMW draws on the HUD itself: its speed, speed limit,
cruise control and lane assistant (in grey above, where BMW draws them).
While a route guides they draw their own guidance (below) in place of
BMW's arrows.

- **Every drive mode but Sport:** the gear beside BMW's speed (`D4`, `P`,
  `R`, `N`), and the car ahead whenever the radar sees one, with or without
  cruise control: a small car seen from behind, its distance (`35 m`, to
  a tenth under 10 m) and, under it, how fast the gap changes: a chevron
  up and `7 km/h` is closing, amber from 5 km/h and red from 15 km/h, the
  car and the distance with it; a chevron down is pulling away, `=`
  steady. The speed is fitted over the last 1.6 s of radar samples, so it
  holds steady, and a car the radar loses for a moment stays 1.5 s
  instead of blinking out.
- **Sport:** a rev band across the top (to 7,000 rpm, red from 6,000),
  the gear big, rpm, a g-force circle with its value, the car ahead in one
  line, and oil and coolant temperatures (amber while the oil is under
  70 °C, red when hot).
- **Blind spot:** a car in the blind spot lights a red bar at that side
  of the HUD, in every mode. It comes from the lane-change warning's
  signals where the car offers them, and otherwise from the mirror
  warning lamps themselves (the body controller's diagnostic read D347,
  asked about three times a second, only while the engine runs), as
  Raslin777's HUD Blindspot app does.
- **Fades:** every readout fades in and out (about a quarter of a second)
  and changes colour smoothly, instead of appearing and vanishing at once.
- **Type:** Inter (Regular and Medium), laid out on shared baselines so the
  gear, the distance and the route line up. Units (the distance's m, the
  time gap's s) are smaller, the distance's in the route's glacier blue.
- **While a route guides**, the readouts stay and the next manoeuvre
  shows above them (a preview, BMW's speed in grey:
  [docs/hud-route-guidance-preview.png](docs/hud-route-guidance-preview.png)): a rounded glacier-blue arrow, the distance in large type, the road it
  leads to (accents included, `Sráid Mhór`) and, from 800 m out, a thin bar under the road that fills as the turn nears. No secondary turn row. Each manoeuvre has its own shape: straight on;
  slight, normal and sharp turns either way, drawn at the junction's real
  angle with its other roads in grey (where the phone says them: Apple
  Maps through CarPlay); U-turns over the left or the right; a fork's two
  branches, the one to take white; a motorway exit leaving the motorway's
  side; a roundabout with its exits, driven clockwise as in Ireland (or
  anticlockwise where traffic keeps right) up to the exit taken, all the
  way round for a U-turn; and arrival ahead, on the left or on the right.
  In Sport the guidance takes the rev band's place, smaller: the arrow,
  the distance (rpm stays as a number). The custom navigation overlay only
  requests ownership for supported live phone guidance. It releases it
  for unknown instructions, native BMW routes and motorway manoeuvres
  without usable lane data. At a roundabout
  with **HUD map** on, the map shows in the arrow's corner (top right,
  336x192 on the 800x480 HUD) and the gear and the car ahead stay beside
  and under it.
- **Lanes:** a row of lanes left of the arrow, above BMW's speed, each
  with its own arrows (straight on, slight, normal and sharp turns either
  way, U-turns, several to a lane): the preferred lanes bright with an underline,
  the others you could use softer, the ones to avoid faint, the arrow the
  route takes brighter than a lane's others, with dashed lane lines between
  them. Up to 12 lanes; in Sport too. Lanes are drawn when the phone sends
  them: CarPlay does (Apple Maps), but how carplay holds them in memory
  isn't known yet, so for now waze-on-cluster writes the first few of each
  drive to its log. After a drive with Apple Maps through a few junctions
  with lanes, **Save logs** (Logs page) and share the log: the lanes in it
  show their layout, and the next version draws them. The layout page's
  test shows them already. With a waze-on-cluster before 0.16.10, which doesn't
  say the manoeuvre, the readouts step aside for BMW's guidance as
  before.

**HUD layout** (on the app's page, under the readouts' checkbox) moves
each readout to where it suits your seat and your HUD:

- **Test on HUD** shows the readouts with made-up values that change,
  as long as the page is open: the car ahead closing (amber, red) and
  pulling away, the rpm sweeping into the red, the g dot going round, the
  oil cold, warm and hot, and the blind spot on one side, then the other.
  It shows in a parked car, the readouts switched off or a route guiding,
  with made-up route guidance going through every kind of manoeuvre, 3 s
  each, and ends when you leave the page (or after 10 minutes).
- **Element** picks what to move: Gear, Car ahead, Rev band, Gear and rpm
  (Sport), G-forces, Car ahead (Sport), Oil and coolant, Blind-spot
  glows, or Route guidance. The test shows the drive mode it belongs to.
- **Move left, right, up, down** move it 10 px, or 2 px with **Fine
  steps** ticked, up to 300 px sideways and 200 px up or down (on the
  800x480 HUD; scaled on a smaller one). For the blind-spot glows, right
  moves them apart and left closer together.
- **Reset this element** and **Reset all** put them back.

Every move shows on the HUD at once and is kept for the next start, for
every driver.

Not yet seen on a car. The signals' names and scaling come from other
iDrive 7 apps that read them (the gap's scaling from one calibrated on a
G20), and the blind-spot source from apps not yet confirmed on a car.
Where BMW draws its own content, and whether it shows beside the app's, is
taken from the HUD Widgets app's measurements. If a reading is wrong or
missing, **Save logs**: its `HUD readouts:` lines say which signals the
car has and the first values it sent for the car ahead, the blind spot,
the drive mode and the gear.

## If the map doesn't show

| If you see | Do this |
|---|---|
| `Status: Not patched` | Press **Patch**. |
| `Status: Update needed` | Press **Patch**. |
| `Status: Patched after restart` or `Removed after restart` | Restart the head unit. If **Restart head unit** shows on the app's page, press it. |
| `Status: Removed — head unit kept restarting` | The patch was removed because the head unit kept restarting. Press **Patch** to try again. If it happens again, [report it](#logs-and-reporting-a-problem). |
| `Status: Removed — Android Auto crashed` | The patch was removed because Android Auto crashed with it. Press **Patch** to try again. If it happens again, [report it](#logs-and-reporting-a-problem). |
| `Status: Removed` | You removed the patch. Press **Patch** to apply it again. |
| `Status: Not supported on this head unit` | Your head unit doesn't support the map. |
| `Status: Not supported — no cluster display` | Your car is coded without a cluster display. |
| `Status: Built in` | Your car's cluster shows the CarPlay or Android Auto map by itself. Nothing to patch. |
| `Status: Not supported — this cluster` | The map is made for another cluster than your car's. |
| `Status: Not supported — this CarPlay version` or `this Android Auto version` | The map can't be added to your car's version of CarPlay or Android Auto. A car software update may change that. [Report it](#logs-and-reporting-a-problem) with your logs. |
| `Status: Unavailable` | If it stays once the head unit has fully started, [report it](#logs-and-reporting-a-problem). |
| `Status: Failed — press Patch to try again` | Press **Patch**. If it fails again, [report it](#logs-and-reporting-a-problem). |
| `Status: Failed`, `Partly patched` or `Changed by another tool` | [Report it](#logs-and-reporting-a-problem). |
| `Cluster map: Off` | Check **Show on**: **Off** and **HUD (experimental)** keep the map off the cluster. Check that CarPlay's or Android Auto's Status is `Patched`. |
| `Cluster map: Waiting for the phone` | Connect your phone. |
| `Cluster map: Waiting for the phone's map` | Start navigation on your phone. |
| `Cluster map: Frozen` or `Stream lost` | Reconnect your phone: unplug it, or turn its Wi-Fi off and on. This can happen after you change the cluster's Central display area. |
| The map never shows on the cluster | Set **Instrument cluster > Central display area** to **Map view**. With Route preview or Assisted Driving View the cluster's own content takes the centre. |
| `Cluster map: Error` or `Unavailable` | [Report it](#logs-and-reporting-a-problem). |
| `HUD map: Disabled after errors` | Update **Cluster renderer** in the Store. The cluster map keeps working. |
| CarPlay audio cuts out and `CarPlay Wi-Fi: 2.4 GHz` | On your iPhone, turn Wi-Fi off and on. |

## Logs and reporting a problem

1. Open **Logs** on the app's page.
2. Press **Save logs**.
3. Turn on the car's Wi-Fi hotspot and connect your phone to it.
4. Scan the QR code on the Logs page, or open the **Address** it shows, and
   download the newest file.
5. Open an issue at
   [github.com/robertnisipeanu/idrive-apps/issues](https://github.com/robertnisipeanu/idrive-apps/issues):
   say what you saw, what you expected, your car model, and attach the file.

The file holds the map's logs and the head unit's recent messages. Your
car's VIN, network and device names and addresses are removed from it.

If you are asked for a capture: press **Start capture**, reconnect your
phone, wait until the problem shows, then press **Save logs**. The capture
stops by itself after 5 minutes.

![The Logs page](docs/logs-page.png)

## Remove

In the Store, remove the **Maps on cluster** app, then the **Maps on
cluster** tool. The original CarPlay and Android Auto come back at the next
head-unit restart.

## For developers

The map service and the patches are in
[waze-on-cluster](../../native/waze-on-cluster).

### Languages

The app is in the head unit's display language, every one the iDrive 7 HMI
offers: English (UK, US), German, Dutch (also Flemish), Danish, Swedish,
Norwegian, Finnish, Polish, Czech, Slovak, Slovenian, Hungarian, Romanian,
French (France, Canada), Italian, Turkish, Spanish (Spain, Latin America),
Portuguese (Portugal, Brazil), Greek, Russian, Ukrainian, Indonesian,
Vietnamese, Japanese, Korean, Simplified Chinese (also Cantonese
simplified), Traditional Chinese (also Cantonese traditional), Arabic,
Hebrew and Thai. A word a language has no translation for is English.

A language is one file, `locales/<code>.json`: the HMI's languages it is
for (`CommonTypes.Language`), its RHMI text files (named as the oap-sdk
names those languages) and its words, each keyed by the English (`{0}`,
`{1}` stand for the values):

```json
{ "hmiLanguages": ["DEUTSCH"], "rhmiTexts": ["de_DE"],
  "words": { "Status: {0}": "Status: {0}", "Save logs": "Logs speichern" } }
```

`node tools/build.js` writes them into the app (`src/locales.js`) and into
the RHMI text files, which hold the tile's name and the Logs page's title.
`node tools/test_i18n.js` checks that every language has every word with
the same `{n}`, and every HMI language its text file.

### Screenshots

| | |
|---|---|
| The top of the page: General | ![](docs/main-general.png) |
| Show on: Cluster (the default) | ![](docs/main-show-on-cluster.png) |
| Own settings for this driver, ticked | ![](docs/main-profile-own.png) |
| Show on, open | ![](docs/main-show-on-open.png) |
| Show on: HUD (experimental) | ![](docs/main-show-on-hud.png) |
| Show on: Cluster and HUD (experimental) | ![](docs/main-show-on-both.png) |
| The HUD map's size, the slider turned | ![](docs/main-hud-size.png) |
| Keep HUD map over BMW's pop-ups: unticked (the default) and ticked | ![](docs/main-hud-keep-off.png) ![](docs/main-hud-keep-on.png) |
| HUD disabled after errors | ![](docs/main-hud-disabled.png) |
| CarPlay | ![](docs/main-carplay.png) |
| Android Auto | ![](docs/main-aa-on.png) |
| Android Auto alone patched, the cluster map showing | ![](docs/main-aa-only.png) ![](docs/main-aa-only-map.png) |
| Android Auto not supported | ![](docs/main-aa-unsupported.png) |
| A change waiting for a restart | ![](docs/main-restart-pending-aa.png) ![](docs/main-restart-pending.png) |
| The Logs page | ![](docs/logs-page.png) |

### Build and test

```sh
node tools/test_control.js           # the socket client against fake sockets
node tools/test_page.js              # the page against a fake SDK and HMI
node tools/test_profiles.js          # the driver profiles against fake sockets and SessionManager
node tools/test_i18n.js              # every language: its words, placeholders, RHMI text files
node tools/test_hud.js               # the HUD readouts: signals, what they show, drawing against a fake renderer
node tools/build.js                  # robertn_waze_cluster@<version>.src.tgz
node tools/build.js --sdk <donor>    # also robertn_waze_cluster@<version>.tgz
```

The app ships as a source package (`mgu-app.json`; `"build": "unit"` in the
catalog). The repository carries no oap-sdk, which is BMW's: the head unit's
deploy tool links the app against the unit's own oap-sdk. To build the OAP
tgz locally, pass a donor bundle with `--sdk` (or `MGU_SDK_DONOR`), for
example the one `mgu-deploy.sh sdk-donor` takes from the unit. The tests
need no donor.

`node tools/fakes.js <render.sock> <patch.sock>` runs both fakes by hand;
Enter starts or stops a fake CarPlay stream.

| Path | |
|---|---|
| `src/robertn_waze_cluster.js` | the app |
| `src/i18n.js`, `src/locales.js` | the words in the display language; the languages, written from `locales/` |
| `locales/<code>.json` | a language's words (Languages) |
| `src/waze_cluster_control.js` | the render and patch socket clients and the status logic |
| `src/logs_control.js` | the logs socket client |
| `src/profile_sync.js` | the driver profile in use and its own map settings |
| `src/qr.js`, `src/qrcodegen.js` | the QR code PNG; Project Nayuki's generator (MIT, `LICENSE-qrcodegen.txt`) |
| `src/hud_signals.js` | the car's signals the HUD readouts show, over SOME/IP (`package/manifest.json`, each interface `"*"`) |
| `src/hud_model.js` | what the HUD readouts show: the layout for the drive mode, the gap's closing speed and colours |
| `src/hud_readouts.js` | the HUD readouts drawn through cluster-render's `hud` target |
| `src/hud_setting.js` | their switch and layout, kept in the app's folder |
| `src/hud_layout.js` | the HUD layout page's elements, their moves, and the test's made-up values |
| `src/hud_font_data.js` | their font, Inter Regular and Medium baked by `tools/hud_font.py` (`LICENSE-Inter.txt`, SIL Open Font License 1.1) |
| `src/cluster_render_client.js`, `src/cluster_render_text.js` | copies of `native/cluster-render/js/` (`test_hud.js` checks they match) |
| `tools/` | build, fakes, tests, icon |
| `package/` | the package tree (manifest, RHMI UI, config, CHANGELOG) |

### License

GPL-3.0-or-later (`LICENSE`). Third-party files keep their own licenses.
