# Changelog

## Unreleased

## 0.16.22

Decode observed CarPlay lane groups for diagnostics and capture only candidate
current-lane index/count/visibility scalars for validation against the phone.
Do not display or select a lane until the current index and visibility layout
is verified on the head unit.

Avoid showing the junction map for a road bend or keep instruction with
no junction evidence, an isolated zero distance, or a distance that jumps
back outside the approach. Real junctions and ongoing turns still show.

Magnify the HUD map crop by another 1.6× around the existing video centre,
within its available resolution, keeping its position, mask and size.
Report the bounded viewport for the road label.

## 0.16.21

The junction map treats grouped distances such as 1,000 ft as a thousand
feet, keeping its timing in sync with the HUD countdown.

A bigger HUD map: its corner on the 800×480 HUD is 336×152 (was 288×128),
from the end of BMW's speed column to the right edge, the map 336×148.
The phone's turn holds 20 s between its updates (was 3 s), so the HUD's
arrow and distance no longer drop out on a long road; a reroute, arrival,
cancellation or the phone going still clears it at once as before. An
exit, fork or ramp the phone gives no lanes for now shows its arrow alone
rather than nothing.

## 0.16.20

On the 800×480 HUD, keep map video inside the upper-right viewport, including saved sizes and offsets; report confirmed split geometry so the app retains the guidance alongside it. Other HUD sizes and the cluster map are unchanged.

## 0.16.19

Fix: an unreadable "which app guides" event from the car is ignored again,
as before 0.16.17. Taken as "no app", it made a phone's route read as
BMW's own while BMW's guidance state was active: the map stepped aside on
the cluster (an empty centre) and the HUD got no route arrows until the
route was stopped and started again.

## 0.16.18

Fixes: CarPlay's guidance is no longer lost mid-route. The current turn
stays fresh on updates that carry only its distance (a long road counting
down); a quiet stretch only ages the data, and the next update brings the
turn back, since the phone describes each manoeuvre once and would not
send it again. A reroute that arrives over several updates (descriptions,
then route set, then the list) keeps its new turns. A short video stall no
longer wipes the guidance (the stream still has to be live to claim the
HUD). Android Auto claims the HUD only from its own hook with a live
stream, not from BMW's route box alone. hud_junction_turn_m 0 means turns
never open the HUD map again, complex junctions included, and only a
junction with four or more other roads counts as complex (an ordinary
crossroads reports three).

## 0.16.17

Separate credential-checked CarPlay session and turn freshness. Keep verified calculation and rerouting quiet, clear stale directions and report remaining evidence lifetime. Add opt-in HUDNAV diagnostics.

## 0.16.16

Align the default G Series junction map before positioning it, keeping the top edge at pixel 100 on creation and after moving it back to centre.

## 0.16.15

Use the right half of the G Series navigation area for the default HUD map. Adjust junction distances, leave the preview up for 2.5 seconds after passing and default to 125% zoom unless overridden. Require recent phone guidance for the HUD lease, distinguish empty lists from unresolved events and stop treating a missing turn as straight.

## 0.16.14

Keep the HUD map quiet during long, known-distance instructions even in the ordinary map mode; leave the cluster map unchanged. Use a short eased 240 ms opacity transition for the HUD map when a healthy, supported route deliberately opens or closes its map gate. Lost or frozen pictures, unsupported instructions and factory alerts still yield immediately. The renderer remains the sole map/arrow arbitration authority.

## 0.16.13

Tag the HUD map for the renderer's visual map/arrow handoff. The map no longer contends independently for the HUD slot, and always yields to factory pop-ups. Hide the HUD map during unknown or lane-critical instructions without usable reported lane data (including always-show mode), so the factory fallback is not covered. The cluster map is unchanged. Requires the matching renderer release.

## 0.16.12

Add CarPlay motorway-entry, motorway-change and ferry manoeuvre types. Roundabout entry/exit without a reported exit bearing and unknown instructions no longer imply straight ahead. In junction-only HUD map mode, show the phone map from 180 m at complex turns with reported junction geometry and from 150 m before arrival; retain 400 m for roundabouts and U-turns. Do not linger over a new unknown or motorway instruction. New thresholds are configurable. Raw CarPlay lane memory remains unparsed; no lane guesses are generated.

## 0.16.11

During live guidance the status file refreshes once per second even for an unchanged maneuver, and `nav_live` distinguishes live guidance from the layout/turn-card example. `nav_live` holds for any manoeuvre while the phone guides, so the app keeps BMW's HUD arrows away.

On the 800x480 HUD the map is drawn in the guidance arrow's corner (top right, 336 wide and as high as the video's aspect allows, at most 192) instead of the middle; a size and an offset still apply.

## 0.16.10

Lanes: a manoeuvre can carry its lanes (`Maneuver::lanes`: each lane's
status, arrows and the one taken). The status's `"nav"` has them as
`"lanes":[{"s","a","h"}]`, and the example (`{"cmd":"maneuver"}`) takes
`"lanes":"2:0,45@45;1:0;0:-90"`, for the app to draw them on the HUD.
CarPlay's lane guidance (iAP2 LaneGuidanceInformation) is now passed from
carplay raw, its layout in the Cinemo SDK not known yet, and the first few
of each drive are logged (`guidance: lanes raw ...`) so it can be read from
a saved log; the phone's lanes are drawn once it is.

While the navigation guides, the status (and `status.json`) has `"nav"`:
the manoeuvre the turn card shows, for the app's HUD readouts to draw
their own guidance beside them: its `kind` (as `{"cmd":"maneuver"}` takes
it), `dist`, `road`, a roundabout's `exit` and `cw`, and, where the phone
says them (CarPlay), `angle` (the way out of the junction) and `roads`
(the junction's other roads); the manoeuvre after it as `then`,
`then_exit`, `then_cw` and `then_dist`; and `arrival` and `left`.

## 0.16.9

The HUD map's night background no longer breaks Apple Maps' parks into green
dots: whether a part is green (and kept) is now decided over its
neighbours, so a park keeps its whole shape and lone green specks on the
background turn black (see-through on the HUD).

The HUD map can be zoomed in: `hud_zoom_pct` (100-400, saved through
patchd as the app's other HUD settings, per driver profile), and the
control socket's `{"cmd":"hud","hud_zoom_pct":"..."}`; the status has
`hud_zoom_pct`.

The turn card on the cluster can be moved by pixels and resized:
`{"cmd":"turn_card","x","y","scale_pct"}` on the control socket, kept in
the turn card's state file with its place; the status has `turn_card_x`,
`turn_card_y` and `turn_card_scale_pct`.

## 0.16.8

The status (and `status.json`) has `"guiding":1` while the navigation guides
(a manoeuvre to show), so the app's HUD readouts leave the HUD to BMW's own
guidance then.

When wireless CarPlay connects while the head unit is still starting, the
map could miss the start of the phone's stream and stay off ("Stream lost")
until the phone reconnected. patchd now restarts CarPlay once for it, in the
first 10 minutes after the head unit starts, after 20 s of "Stream lost" in a
session that has run 30 s; the phone reconnects by itself and the map comes
up. Only where the patch's own activation may restart CarPlay, at most once
a boot; `stream_rescue = 0` turns it off.

The HUD map can show near junctions only (`hud_junctions`): it comes up as a
roundabout is close (400 m) and steps aside again a few seconds after it, so
the rest of the time the HUD shows BMW's own turn arrow, lane bar and exit
symbols, as BMW's own navigation does. Motorway exits and forks keep BMW's
exit sign and lanes; `hud_junction_exit_m` (0) shows the map there too. Needs a phone app that sends the car
route guidance (Apple Maps, Google Maps, the Waze beta).

Where traffic keeps left (the UK, Ireland, ...), the turn card draws
roundabouts driven clockwise instead of a plain dot, and a U-turn over the
right.

## 0.16.7

While BMW's navigation guides a route of its own, the map is off on the
cluster and the HUD, so they show BMW's map and route; it comes back once
the route ends. A CarPlay or Android Auto route never hides it.

## 0.16.6

CarPlay and Android Auto maps skip extra picture conversions above 30 fps
by default and ask the renderer to reduce map traffic on the cluster link.

## 0.16.5

Save logs shows whether CarPlay's or Android Auto's audio glitches come with
the cluster map's stream, the car's Wi-Fi or the head unit's CPU:

- `samples.log`: once a second, for the last hour or so, the cluster
  stream's bytes, packets, frames, largest frame, queue wait and losses,
  the map's pictures and cluster-render's upload, each P2P interface's and
  wlan1's traffic and errors, and the CPU time and run-queue wait of
  carplay's, aapd's, the AVB stream handler's, the ALSA routing adapter's
  and the tool's own threads, with which interface CarPlay and Android Auto
  use, the Wi-Fi band, the map's state and every process restart. It is
  kept in RAM only, never on the eMMC.
- `patchd-logs.json` (`audio`): CarPlay's and Android Auto's own lines
  about audio glitches, underruns, lost and late packets and
  retransmissions, with their times.

The head unit's log daemon (DLT) takes a reader only while its tracing is
on, so while a wireless CarPlay or Android Auto session runs the patch
service keeps tracing on and raises only that app's Cinemo log contexts to
INFO; every other app logs as it does. Both go back 25 s after the session
ends. **Start capture** works as it does, also during a session.

## 0.16.4

On iDrive 7, Android Auto's connection to the phone lets its receive
buffer grow with the traffic, so the main and cluster map video and the
audio keep up while the map pans. It takes effect the next time Android
Auto starts.

## 0.16.3

The shutdown checks for CarPlay and Android Auto run together and wait up to half a second for service status. A slow check leaves the other service’s recovery record intact.

## 0.16.2

CarPlay and Android Auto ask the phone to send the cluster map at most 30
frames a second, the most the cluster shows, instead of up to 60, to save
Wi-Fi the phone's audio goes over. Like any change of the patch, it takes
effect when CarPlay or Android Auto next starts. A build where it does not
apply gets the rest of the patch without it.

For the Store's anonymous usage statistics, the tool keeps the patch state
of the CarPlay and Android Auto builds it reads in memory (not on the
eMMC): each build's version, a short fingerprint, whether it can be
patched, and which edits it takes, with why for each one it does not;
for Android Auto also what the patch does to its aapd.conf. It is read
shortly after each head-unit start, so every start reports, whether or
not the app is opened.

## 0.16.1

Reading CarPlay's guidance for the turn card cannot crash CarPlay. On a
CarPlay build where it does not find what it expects, CarPlay runs as it
ships and the turn card shows the navigation's route box.

## 0.16.0

The turn card shows the phone's own next manoeuvre, from CarPlay's and
Android Auto's guidance as carplay and aapd receive it, whatever the
cluster's central display area is set to (Off and Assisted Driving View
included). The patch in memory passes it on to the tool. While the
navigation names no phone as guiding, or that phone's guidance doesn't
come, the card falls back to the navigation's route box, and only then does
the status line name the setting that keeps the card empty.

## 0.15.3

While the turn card is on, its map shows on the cluster and the navigation
guides, the status line names the cluster setting that keeps the card
without manoeuvres: the central display area set to Off or Assisted Driving
View (`"turn_card_blocked":"off"` or `"assisted_driving_view"`).

## 0.15.2

The turn card writes road names in Korean, Japanese, Chinese (Simplified and Traditional), Hebrew, Arabic, Persian, Thai, Georgian and Armenian where it showed question marks: Arabic joined, Hebrew and Arabic right to left. Each script's letters are read from its own file the first time a road name needs them. Their fonts' licence (SIL Open Font License 1.1) is installed with the tool.

## 0.15.1

With the map on both the cluster and the HUD, the moving HUD map goes as packed blocks while the upload to the cluster is short, so the cluster map keeps more of its frame rate: at 2500 KB/s about 7 frames a second instead of about 5, with the HUD at its 10. The HUD alone still goes exact.

## 0.15.0

A turn card shows the next manoeuvre, the arrival time and the time left
over the cluster map while the BMW navigation guides, CarPlay's guidance
included: a turn, a fork, a roundabout's exit or the destination, with the
distance and the road. It is at the top of the map unless the app's Turn
card says Below the arrow or Off; until a place is chosen there, Android
Auto's map, which draws its own turn card, gets none. The card never keeps
the cluster's map slot by itself: it shows only while the map's video does.
The arrival time shows only where it agrees with the car's clock plus the
time left, or as that sum where the phone's is a time zone off; otherwise
the card has none. Its font's licence (Apache-2.0) is installed with the
tool.

Apple Maps, Google Maps, Waze and Yandex Maps put the car's arrow in the
middle of the cluster map: CarPlay's patch gives the phone a narrow safe
area down the middle of the map (8x368 at 534,72) and asks it for the map
alone, without its own turn card or arrival time. On a carplay build where
the patch cannot ask for the map alone, the safe area is 504x368 at 286,72.
An update plans the patch with the safe area for its build; one set with
`--safe` is kept.

## 0.14.33

`kombi-net.txt` is collected when you press Save logs; like the rest of the archive it is gathered in RAM and reaches the head unit's flash only inside the saved archive.
The log file on the head unit's flash takes at most 512 bytes a second (64 KB in reserve), so no run of repeated lines can wear it; the journal still gets every line.

## 0.14.32

Save logs adds `kombi-net.txt`: the head unit's link to the cluster as it was when the Logs page opened (a ping of the cluster, the IPsec associations and counters, the sockets to it and vsomeipd's lines about its services), so a report of the map going with "display service not available" shows whether the cluster still answers.

## 0.14.31

On the F Series HUD (480x240, seen on a Z4 G29 and a 1 Series F40), the HUD map's Standard size is 57 % of the HUD's width, centred with room around it: not cut off at the edges, Position moves it in every direction and Size makes it larger and smaller.

## 0.14.30

Boot recovery's watcher and the journal keeper, which run all the time, are native (Rust): each needs a few MB of memory where it needed about 50, less CPU, and keeps the same files. So are the boot checks that run before CarPlay and Android Auto start, which take milliseconds instead of starting Node.

## 0.14.29

The cluster coding is read as the head unit's own software publishes it, not from a fixed place in the coding data, so cars whose coding data is laid out differently (older software, other coding versions) are recognised as the cluster they are coded with. Save logs names the cluster the same way.

On head-unit software without vsomeip 3 (2019 software), Maps on cluster says Not supported on this head unit and patches nothing.

## 0.14.28

Android Auto started again after a crash keeps touch and iDrive controller input.

## 0.14.27

A patch stays on through normal drives and the Store's restarts: a start in which CarPlay or Android Auto ran its patch healthy for a minute counts as a good start, with or without a shutdown record and whatever the head unit's clock read, unless a crash restarted the head unit, and a restart the Store asks for never counts. Boot recovery turns a patch off after five failed starts (three for a patch not yet proven on the car), and at CarPlay's second crash it sees in one start (the first for a patch not yet proven). Restart loops are caught: crashes, restart records, and starts that reset before the patch ran a healthy minute.

## 0.14.26

The HUD map fits the F Series HUD (480x240) once the cluster renderer finds it: the map is placed again for the HUD size the renderer reports when it reconnects.

## 0.14.25

When the car's clock is behind the time the deploy tool last wrote the head unit's restart list (the clock was set back, or reset by a battery disconnect), CarPlay starts again after something other than the tool killed it (such as running out of memory), and Android Auto after it ends, instead of staying off until the next start.

## 0.14.24

On cold starts where the head unit's wall clock is set a few seconds into boot, boot recovery waits briefly for the clock before counting the previous start and arming the patch, so normal parked stops with no shutdown record stay recognised and do not remove a working CarPlay or Android Auto patch.

## 0.14.23

The cluster and HUD map flush late paced frames and idle frames on time on iDrive 7 instead of waiting for the next packet to arrive.

## 0.14.22

Maps on the cluster and HUD use less CPU, memory, and flash wear while streaming and idling, with faster HUD and hosted-map scaling, smaller installed binaries, and fixes for mismatched-size frames, hosted-map scaling warnings, and Save logs memory spikes.

## 0.14.21

The cluster and HUD map update with lower latency and less CPU and flash wear, and installing or updating patches runs faster and handles clock jumps more reliably.

## 0.14.20

Android Auto reads the copy of aapd.conf with the cluster geometry in
place of `/etc/aapd.conf` without a change to aapd's code, so an aapd
build whose path to that file looks different is no longer refused.
Android Auto is refused only where a part the map needs is not found;
an aapd build whose place to ask for the map again on reconnect is in a
form the patch does not know is patched without it. A downgrade to an
earlier release leaves Android Auto as it ships until that release plans
its own patch.

## 0.14.19

A car whose cluster coding cannot be read is patched as a car coded 7,
on trial. A car coded otherwise is not patched and its Status says why:
on a cluster coded 9 or 10 CarPlay and Android Auto show the map
themselves (`Built in`; an earlier patch of ours goes back so theirs
takes over), a car coded 0 has no cluster display, and on any other
cluster the map's slot, made for the one coded 7, does not fit. A patch
made for another coding than the car now reads is planned again at the
next head-unit start, and on such a car it goes. After a car software
update replaces CarPlay or aapd, they run as they ship until the next
install or Patch, which drops an earlier release's backup of the
replaced build and patches the new one.

Android Auto is patched on aapd builds without the place where the map
is asked for as the phone sets the cluster display up. There, the map
does not come back after the phone reconnects until a route starts it.

## 0.14.18

On a car not coded for the CarPlay cluster map, a map patch that CarPlay's
Patch button applied with a release before 0.11.0 stays on after updating;
it showed `Not supported on this car` until Patch was pressed again.

A patch stays on when the head unit goes off with no shutdown record (a
power cut, or a switch-off whose record was lost) and stays off 3 minutes
or more, also after a short drive; a patch that keeps the head unit
restarting is still removed. Save logs includes a log of how
each head-unit start was counted, kept across restarts.

## 0.14.17

While the map is not seen (the cluster showing other content in its
slot or the slot locked, the HUD giving way to BMW's lists, or the app
hosting it hiding it, also a cluster theme on a page without the map),
the head unit makes one map picture a second instead of one for every
frame and sends none, and the HUD map is not scaled. The phone's stream is
still decoded, so the map is back with its newest picture the moment it
is seen again; with the cluster-render released with it, that picture is
the first one the cluster draws.

## 0.14.16

A map setting the app saves for one driver profile goes into that
profile's settings only; one made for another driver than the one in use
is not saved. While any driver has own settings, a map setting from an
earlier Maps on cluster is not saved either: update the app. Settings
saved by earlier versions stay as they are.

## 0.14.15

The map service runs in the head unit's slice for standard services, level
with the HMI.

## 0.14.14

Android Auto: Patch, Remove patch, Zoom and the turn card take effect at
the next head-unit start (**Restart head unit**), so Android Auto's
touchscreen and iDrive controller keep working after them. Several can be
changed before that restart; changing one back to what already runs leaves
nothing waiting.

## 0.14.13

The patch and recovery services run in the head unit's slice for standard
services, and the journal keeper in its slice for background work, so none
of them takes CPU time ahead of the HMI.

## 0.14.12

The tests build with the cluster renderer's iDrive 7 log-level handling
left out, as the map feed test does not use it. Nothing changes on the car.

## 0.14.11

The map's frames go to the cluster renderer through shared memory where
the renderer takes them, which takes less CPU for each frame. The receive
and decode threads wait without waking while no stream comes.

## 0.14.10

The tests run at once: `make test` takes about a minute and a half instead
of about 18, with the same checks. Nothing changes on the car.

## 0.14.9

Building from source retries a failed package download and shows its
error.

## 0.14.8

The tests remove their temporary files and stop the processes they start
however a run ends, also when it fails or is interrupted.

## 0.14.7

CarPlay's cluster map works on cars where removing or updating
another CarPlay safe-area tool left `Changed by another tool`; restart the
head unit after updating.

## 0.14.6

Uses about 10 MB less of the head unit's memory: the diagnostic DLT
capture now runs inside the patch service instead of a service of its own.
Boot recovery and the journal keeper stay separate.

## 0.14.5

A cluster theme app that draws with layers only can show the map inside its
theme, under its frame and readouts, with a cluster-render release after 0.8.1. The
map goes back to its own place when the theme hides, ends it or exits.
The map's layer says it is the hosted map, so the theme's frame stays over
it. A host whose place the map cannot be drawn in leaves the map in its
own place. Nothing else changes.

## 0.14.4

The rollback and Android Auto tests pass when run side by side or on a busy
machine, and the rollback test also checks this version as the release it
becomes.

## 0.14.3

The patch checks the places it edits, not the whole file: a carplay or
aapd of a known version whose file differs only elsewhere, as on another
firmware image, gets the cluster map like any other. Save logs shows which
part of such a file differs.
A patch you removed with Remove patch stays removed after a car software
update too, until you press Patch. A version whose patch fails its own
check is not tried again at each head-unit start.

## 0.14.2

Installing or updating turns the CarPlay and Android Auto map patches on
by itself for every car software version it can check, with no Patch press
and no more `Untested version`; a version new to your car is removed again
by itself if the head unit then fails to start. A patch you removed stays
removed.

## 0.14.1

The Wi-Fi band test waits for each sample to finish, so it passes on a
busy machine too.

## 0.14.0

Android Auto: the cluster map starts at every connection, also after you
leave the car and get back in, without a route planned.

## 0.13.0

Android Auto's cluster map patch is applied in aapd's memory each time it
starts, as CarPlay's is: `/usr/bin/aapd` and `/etc/aapd.conf` stay as they
ship. Updating from an earlier version puts the original files back and
keeps the map, your zoom and turn-card settings included.

## 0.12.1

The rollback tests treat 0.11.0 and later as releases that patch CarPlay in
memory.
A map shown inside another app's scene on the cluster appears as soon as
its picture is ready, including when that app shows it again while the map
is still.

## 0.12.0

While another app's content on the cluster asks for upload bandwidth
(cluster-render's `others_fps`), the map runs at the lower frame rate it
asks for and makes no more pictures than that, and goes back to its own
rate when that app hides its content or exits.

## 0.11.0

CarPlay's cluster map patch is applied in CarPlay's memory each time it
starts, and `/usr/bin/carplay` stays as it ships: no write of the system
partition to patch, remove or recover it. Updating from an earlier version
puts the original file back and keeps the map, with at most one head-unit
restart; where CarPlay already runs the earlier patch, none.

## 0.10.12

The diagnostic journal is kept in memory and written to storage only around
failures and at shutdown, which greatly reduces writes to the head unit's
storage.

