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
   modeled at every main, vernier and calf thruster, in the model's own dark metal, sized so the
   game's plume starts at its mouth. The sole jets stay flush under the heels.
5. The Viridian gets fin flares (`FINS` in the script): a blade on the back of each calf, one along
   each forearm and a stabilizer either side of the main jets. They are painted from a patch of the
   wings' own texture, with the wings' pale trim round the free edge.
6. Textures are resized (base color 2K, normal and roughness/metal 1K) and saved as JPEG. The pilot
   also gets an emissive map of its red piping and visor. Each GLB is about 1.6 MB.

**In the game**, `tripo-rig.js` loads the GLB and skins it straight to the rig's own groups: each rig
joint is given a reference frame in the model's T-pose, and the skin follows the joint from there. A
T-pose arm maps to the rig's hanging arm. `tripo-mech.js` reads the rig's proportions (leg lengths,
stance width, standing height) off the model's joints, seats the stock thruster plumes and weapon
mounts at the markers, and on top of the stock motion:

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

`TRIPO_ONLY=gold,pilot` limits the run. `PARAMS` in the script holds what was measured per model:
where the shoulder box ends (`xp`), the arm's pivot (`xc`), where the backpack starts (`back`) and
how far below the waist it hangs (`drop`).

## Files

- `tripo-rig.js`: the GLB loader and the skin-to-rig binding, shared with `js/pilot.js`.
- `tripo-mech.js`: `TripoMech`, the seven frame definitions and `loadTripoFrame()`.
- `preview.html`: open it from the server (`/assets/tripo-frames/preview.html`) to see any frame in
  every stock motion, alone or next to the Vanguard.
- `tools/tests/tripo_preview.js`: contact sheets from the preview page.
- `tools/tests/tripo.js`: runs every frame in the game. It checks that the model loads and is skinned,
  the soles stay on the ground standing and walking, and the weapons mount. It prints each frame's
  `rise`, takes hangar, walk, dash and fire shots, and checks the pilot wears the suit.

## Thrusters, dash and pylons

- Each frame keeps the stock thruster bells at its `thr_main_*` and `thr_vern_*` markers, sized to
  the frame and sunk into the back, and `aimNozzle()` swings them against the direction of flight.
- A dash opens with a kick (a shock ring off the back and a surge in the plumes), then the frame
  leans into it by its weight class, one leg trailing and the off hand thrown back.
- `PYLONS` gives the frames that have no back pylons a pair cut from another frame (`cutPylons`),
  repainted in the frame's own colors (`repaint`) and sprung so they sway with the dash.

