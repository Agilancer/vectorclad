# Tripo frames and the pilot's suit

Seven playable frames and the pilot's suit, each made from one Tripo model. The models are prepared in
Blender by `tools/tripo/build_tripo.py` and worn by the stock rig, so the stock `Mech.animate()` moves
them: the planted-foot gait, leg IK, aiming, recoil, reload, the shield guard, jumps and dashes.

| Frame | Model | Class | File |
|---|---|---|---|
| AU-03 Auric | Gold Light Mech | light | `gold.glb` |
| VR-06 Viridian | Green Light Mech | light | `green.glb` |
| IN-09 Indigo | Purple Light Mech | light | `purple.glb` |
| AZ-04 Azurite | Blue Medium Mech | medium | `bluemed.glb` |
| AL-10 Alabaster | White Medium Heavy Mech | medium heavy | `white.glb` |
| CB-08 Cobalt | Blue Heavy Mech | heavy | `blueheavy.glb` |
| EC-13 Eclipse | Black Heavy Mech with Thrusters | heavy | `blackheavy.glb` |
| Pilot | Black suited character | on foot | `pilot.glb` |

Stats, roles and blurbs are in `js/frames.js`.

## How a model becomes a frame

Each source is a single skinned mesh on a 65-bone Mixamo skeleton, standing in a T-pose, with 4K
textures. The game has its own rig, so the model's bones are never animated. Instead:

1. **Blender** (`tools/tripo/build_tripo.py`) merges the Mixamo bones into the game's joints (pelvis,
   waist, chest, head, shoulder, elbow, hand, fingers, thumb, hip, knee, ankle) and the vertex weights
   with them. It hardens the weights, so armor stays rigid and only a narrow band at each joint flexes.
2. The models have Gundam-style shoulder boxes fused to the arms. The script cuts each bare arm free at
   the end of its box and caps both ends. The box's end becomes a hub (a painted collar, a stepped
   ring and a small raised boss in the box's own shades). The arm then hangs from a pivot inside the box, and the box stays with the chest.
3. Everything behind the arms and above the waist (pods, pylons, wings) is bound to the chest. Parts
   that hang below the waist, like the Viridian's wings and the Eclipse's pods, are followed down
   through the mesh and bound whole, or their lower halves would swing with the hips.
4. Marker bones are added for the thrusters, the back weapon mounts and the leg mounts. They are found
   on the mesh, except the Eclipse's main thrusters, which sit on its pods. A small rocket cone is
   modeled at each calf thruster, in the model's own dark metal, sized so the game's plume starts at
   its mouth. The back thrusters get the game's own nozzle (below), and the sole jets stay flush under
   the heels.
5. The Viridian gets fin flares (`FINS` in the script): a blade on the back of each calf, one along
   each forearm and a stabilizer either side of the main jets. They are painted from a patch of the
   wings' own texture, with the wings' pale trim round the free edge.
6. Textures are resized (base color 2K, normal and roughness/metal 1K) and saved as JPEG. The pilot
   also gets an emissive map of its red piping and visor. Each GLB is about 1.6 MB.

**In the game**, `tripo-rig.js` loads the GLB and skins it straight to the rig's own groups: each rig
joint is given a reference frame in the model's T-pose, and the skin follows the joint from there. A
T-pose arm maps to the rig's hanging arm. `tripo-mech.js` reads the rig's proportions (leg lengths,
stance width, standing height) off the model's joints, seats the nozzles, plumes and weapon mounts at
the markers, and on top of the stock motion:

- stands the frame upright, taking most of the stock hunch out of the spine;
- turns the shoulder boxes part of the way with the arms;
- closes the fingers round a held weapon.

The ink outline is the same skin pushed out along its normals.

A frame's model is fetched the first time the frame is picked (`load` in `js/frames.js`, awaited by
`setFrame()` in `js/main.js`). The pilot's suit loads at boot. If a GLB fails to load, the frame shows
the stock armor and the pilot the old block figure.

`js/mech.js` now reads the standing foot spots from the class (`Mech.IDLE_FEET`), so a frame can
stand as wide as its model.

## Rebuilding the models

The Tripo source GLBs are kept outside the repo. In Blender (the MCP, or `blender -b -P`):

```sh
TRIPO_SRC="<folder with the Tripo GLBs>" TRIPO_EXPORT=1 blender -b -P tools/tripo/build_tripo.py
```

The back nozzle and the back pylon are one small file, `backparts.glb`, modeled by
`tools/tripo/build_backparts.py` (run it in Blender to see the parts; `BACKPARTS_EXPORT=1` writes the GLB).
It needs no source files.

`TRIPO_ONLY=gold,pilot` limits the run. `PARAMS` in the script holds what was measured per model:
where the shoulder box ends (`xp`), the arm's pivot (`xc`), where the backpack starts (`back`) and
how far below the waist it hangs (`drop`).

## Files

- `tripo-rig.js`: the GLB loader and the skin-to-rig binding, shared with `js/pilot.js`.
- `tripo-mech.js`: `TripoMech`, the seven frame definitions and `loadTripoFrame()`.
- `backparts.glb`: the back nozzle (mount, petal bell, flame holder and inner heat glow) and the back
  pylon, shared by every frame and painted in JS. Colors are vertex colors; the GLB carries no images.
- `pylon_wear.png`, `pylon_orm.png`: the pylon's wear, baked in Blender off its own shape (crevice grime,
  chipped edges, grunge, panel seams) and its roughness (green) and metalness (blue).
- `preview.html`: open it from the server (`/assets/tripo-frames/preview.html`) to see any frame in
  every stock motion, alone or next to the Vanguard.
- `tools/tests/tripo_preview.js`: contact sheets from the preview page.
- `tools/tests/tripo.js`: runs every frame in the game. It checks that the model loads and is skinned,
  the soles stay on the ground standing and walking, and the weapons mount. It prints each frame's
  `rise`, takes hangar, walk, dash and fire shots, and checks the pilot wears the suit.

## Thrusters, dash and pylons

- The main and vernier thrusters are the nozzle from `backparts.glb`: a collar and hinge ring on the
  armor, a bell of twelve overlapping petals that turn back in a little at the mouth, heat-tinted to a
  blued lip, and a flame holder closing the throat. They are sized to the frame (`seatNozzle`; a
  heavy's are a little broader), far smaller than the stock lathe bells they replace, and
  `aimNozzle()` swings the bell against the direction of flight. Each plume starts at the petals' tips,
  and the flame holder burns with the thrust.
- The collar is painted in the frame's own armor (`COLLARS`, measured off each texture), so it reads as
  a housing of the frame's rather than a grey part bolted on; the bell is satin metal, not chrome.
  `JET_SHIFT` moves a frame's main jets off the model's marker where the collar would run into its own
  armor (Viridian's brackets).
- A dash opens with a kick (a shock ring off the back and a surge in the plumes), then the frame
  leans into it by its weight class, one leg trailing. The arms stay at the ready (below).
- `PYLONS` gives the frames that have no back pylons (Auric, Alabaster) a pair of the Blender pylon,
  with the vernier riding in its root socket. The plate's color, roughness and metalness are the body's
  own armor as measured off its texture, worn by the baked maps. They spread out like wings rather
  than up like ears, and are sprung so they sweep back and flare in a dash and flatten in the air;
  they are counter-raked by the chest's dash lean, so it can't stand them up into a V.

## Aiming

`Mech.aimArms()` (in `js/mech.js`, for every frame) turns each shoulder after the frame's own posture
so the gun's barrel line passes through the aim point: it solves for the barrel's offset from the
shoulder, not just the direction to the target, so a near target is hit as squarely as a far one. In
flight the arms hold a ready pose, guns forward under the lean, instead of trailing back. A target
closer than the guns are long (a wall in the mech's face) is aimed at down the crosshair line instead
(`ARM_NEAR` in `js/main.js`).

A shot's recoil folds the elbow and breaks the wrist before the solve, so the solve slides the gun back
along its own line; only a small lift is left on top (`RECOIL_LIFT`, about 2.3 degrees for a beam rifle
shot, scaled down against a near target). Under sustained fire the lift rides on the kick's running
level, so a machine gun or a held beam shakes about the line instead of sitting above it.

The weapons update after the pose (`js/main.js`), so rounds, rockets and beams leave the muzzle where
that frame draws it, even in a dash; a shot's kick shows from the next frame. Muzzle flashes ride the
frame's velocity (`weapons.carrier`), so they stay on the muzzle instead of being left behind.

The chase camera looks over the right shoulder, further out and higher on a bigger frame (`rise`). A
wall on that side pulls the offset in, and then the camera sits straight behind the backpack, where a
heavy frame's back pylons hide the gun arm. So whatever of the frame stands between the camera and its
right gun is dithered thin (`js/backFade.js`): only in the gun's footprint on screen (from just behind
the hand out to the muzzle, about a gun's width either side, softening out to twice that) and only where
it is nearer the camera than the gun there, so a gun already in view thins nothing. From a fifth of the
offset lost to three fifths, up to 70% of those pixels drop out, and the gun and its hand show through
the pylons. The gun arm itself stays solid: a zone round the shoulder, the arm and the gun never thins
(in 3D, so a Tripo frame's one skinned mesh splits along it). The fade comes on quickly; once the offset
is back it holds for 0.3 s (`FADE_HOLD` in `main.js`), so running past an alley mouth can't strobe it,
then goes off as quickly. It eases off while the gun arm is swung up out of a wall (`w.raise`), clear of
the pack. With the full offset (the open ground) nothing fades. Raising the camera instead pushes the
frame off the bottom of the screen (its pitch is the aim), and on the left shoulder the body hides the
right hand. A frame walked nose-first into a wall still has its gun inside the wall, where no camera can
show it.

`tools/tests/aim.js` measures each barrel against the aim point on every frame of a burst (the shot's own
frame included) and after it, and fires Vanguard, Auric and Cobalt (`CHASE`) at the real crosshair
standing, dashing forward and sideways, and in the air with the barrels drawn in the game view. Partway
through each burst something crosses the crosshair 2 units in front of the frame for 0.1 s, so the arms
fire through the `ARM_NEAR` stand-in too; the barrels are measured against the point the arms were given
(the crosshair's hit, or that stand-in), not the raw hit. As it goes it checks every round's spawn
point against its muzzle as drawn (within 0.1) and records the pylon blades' angle off the vertical (at
least 50 degrees in a dash). Auric, Viridian and Alabaster
(`HEAVY`) also fire a bazooka and a hand-held mega beam at it.

A frame pressed up to a building can hold its gun inside it: aimed down the crosshair line or at the
ready, the gun is longer than the gap, and turned at an angle to the wall its shoulder can be nearer the
wall than its hand is wide of the shoulder. So after the aim and the kick, `Mech.guardArms()` tests each
gun arm against the buildings and the ground, from the frame's centreline at shoulder height (so it sees
a wall the shoulder is already in) out to the hand, the middle of the gun and the muzzle. Only a gun
that is actually inside something moves its arm. A wall alongside the barrel brings the arm in toward
the body, up to 40 degrees (`GUARD_IN`); a wall ahead, or one the tuck can't clear, brings it up into a
high carry: the shoulder swings up about the wall's level line, up to 75 degrees (`GUARD_UP`), and the
elbow folds the forearm by up to 0.6 of that (`GUARD_BEND`) toward the vertical leaned 30 degrees back
from the wall (`GUARD_BACK`), so the gun rides up and back by the head, muzzle up. A tucked arm's wrist
turns the gun back as far, so its barrel stays on the shot's line. Up or in is picked again whenever the
hold is back to nothing, and while held when the wall's face turns well past the line between them (a
frame that went up nose first and turns to slide along the wall comes down and in). Once it has moved,
the arm keeps the gun half a unit clear (`GUARD_PAD`) and lets go only when the gun would be that clear
at rest; it follows a bigger angle at once but a smaller one only past about 9 degrees (`GUARD_DEAD`),
so the walk's sway can't bob it. It eases out at 12 a second and back at 6 (at once when the frame is
moved: `resetFeet()`). Walking along a building with the gun clear of it moves nothing.

Shots still leave the drawn muzzle wherever they can (`Weapons.muzzleRay()`): a free arm fires from it
as before, whatever is in the way (the crosshair can see over a ledge that a gun lower down hits). Only
when the muzzle is inside a wall, or the arm is held out of one and its line to the aim point is blocked
within 8 (or, with the aim point outside its cone, its barrel is turned more than about 15 degrees off
the crosshair line), does the gun fire point-blank (`Weapons.pointBlank()`): the round, rocket or beam
starts 0.4 in front of whatever is between the shoulder and the aim point, on that line, no further out
than the gun reaches, with a small flash there and another at the muzzle. Before the guard, a round
fired from a muzzle inside a building went through it (a ray that starts inside a box doesn't hit it).
`tools/tests/wallguard.js` stands each frame nose first into a facade at an angle, with the facade on
its right at 1.55 and 2.2, walking along it while firing, and in the open. It checks that the gun is out
of the wall and in view, that every round starts in the open (at the muzzle wherever the gun is clear),
that nose-first rounds hit the wall, that the nose-first arm is carried (at most 75 degrees up, the
elbow folded, the barrel up and the muzzle near the shoulder), that a tucked barrel lines up with its
rounds, that turning from nose first to the wall alongside brings the arm down, and that walking along
the facade and the open move no arm.
