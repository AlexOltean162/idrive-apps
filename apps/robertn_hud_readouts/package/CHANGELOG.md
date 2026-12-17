# Changelog

## Unreleased

The gear is centred between the speed unit and the car. When no current
distance is available, dim grey placeholders keep the row in place.

The triangle points up when closing and down when pulling away. The time
gap, metres and three bars below the car now share a colour based only on
the time gap, independent of the closing-speed warning. The car stays white.

Readouts reconnect after the HUD was unavailable. Closing speed disappears
when radar updates stop, speed is stale or the car is below 10 km/h.
Mirrored amber car icons show radar waves on the affected side. Both stay
level when they move below the junction map during guidance.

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
