// SPDX-License-Identifier: GPL-3.0-or-later
#include "stack.h"
#include <algorithm>
#include <cassert>
#include <cstdio>

using namespace crs;
static bool drawn(const Arrangement &a, uint32_t id)
{
    return std::find(a.drawn.begin(), a.drawn.end(), id) != a.drawn.end();
}

int main()
{
    StackItem map, arrow, distance, lane, gear, blind, claim;
    map.id=1; map.hud_nav_map=true; map.ready=true; map.shown=false;
    arrow.id=2; arrow.hud_nav_arrow=true; arrow.ready=true; arrow.klass=Klass::Overlay;
    distance=arrow; distance.id=3;
    lane.id=4; lane.ready=true; lane.klass=Klass::Overlay;
    gear=lane; gear.id=5;
    blind=lane; blind.id=6; blind.klass=Klass::Alert;
    claim=lane; claim.id=7; claim.hud_nav_claim=true;
    auto frame=[&]() { return arrange({map,arrow,distance,lane,gear,blind,claim}); };
    auto a=frame();
    assert(drawn(a,2) && drawn(a,3) && a.hud_nav_claim);
    map.shown=true; a=frame();
    assert(drawn(a,1) && !drawn(a,2) && !drawn(a,3));
    assert(drawn(a,4) && drawn(a,5) && drawn(a,6) && a.hud_nav_claim);
    map.visible=false; a=frame();
    assert(!drawn(a,1) && drawn(a,2) && drawn(a,3) && a.hud_nav_claim);
    map.visible=true; map.ready=false; a=frame();
    assert(drawn(a,2) && drawn(a,3) && a.hud_nav_claim);
    map.ready=true; map.shown=true; claim.visible=false; a=frame();
    assert(!a.hud_nav_claim); // map cannot create a lease
    claim.visible=true; claim.hud_nav_claim=false; claim.hud_nav_stale=true; a=frame();
    assert(a.hud_nav_stale && !a.hud_nav_claim);
    std::puts("HUD map/arrow handoff: all checks passed");
}
