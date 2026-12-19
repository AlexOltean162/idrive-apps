# Changelog

## Unreleased

## 0.1.3

Ignore the range-limit 252 m reading after a radar target disappears,
and do not revive a lost object from an older fallback sample. Keep the
short existing hold, then show neutral dashes.

## 0.1.2

Fix a startup hang caused by missing SOME/IP platform interfaces used by
the app framework (vehicle units, wake-up, provisioning and the driver
session). Declare them as Maps on Cluster does.

## 0.1.1

Enable SDK screen and entry loading, defer early tile requests until mapping,
report foreground launches and keep settings accessible if HUD startup throws.
Record startup stages in hud-startup.log in the app home.

## 0.1.0

The gear is centred between the speed unit and the car. When no current
distance is available, dim grey placeholders keep the row in place.

The triangle points up when closing and down when pulling away. The time
gap, metres and three bars below the car now share a colour based only on
the time gap, independent of the closing-speed warning. The car stays white.

Readouts reconnect after the HUD was unavailable. Closing speed shows from
10 km/h with a fresh speed; with the car still reported and the radar
quiet, it reads steady (0 km/h) instead of going blank.

A car ahead the radar loses for less than 2 s stays as it was, so the row
no longer flicks to dashes and back; after 2 s it shows the grey dashes.

Mirrored amber car icons show radar waves on the affected side. Both sit
level at the HUD's edges under the height of the junction map, in one place
with or without a route, so a lit warning never jumps.

A start check: the first time the readouts show after the ignition, from a
standstill, every icon lights for 2 seconds.

The gear, the car ahead and the blind spot on the HUD, as an app of their
own (they were part of Maps on cluster, which keeps the map and the turn
arrow):

- The gear shows D in drive (D3, not 3).
- The car ahead shows its time gap big (1.8 s), with the speed difference
  between the two cars and the distance smaller beside it; amber under
  1.5 s, red under 1 s or when the gap closes fast. Below 10 km/h the
  distance is the big number.
- The readouts come up when the ignition comes on, and stay on through a
  route's guidance (they never step aside for the turn arrow).
- Fades and the blind-spot pulse are animated by the app.
- Gives way to Redline while it has the HUD.
- Each readout can be moved and sized from the app's page.

