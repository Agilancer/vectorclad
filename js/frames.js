import { Mech } from './mech.js';
import { HeavyMech } from '../assets/heavy-frame/heavy-mech.js';
import { PontifexMech } from '../assets/pontifex-frame/pontifex-mech.js';
import { AmethystMech } from '../assets/amethyst-frame/amethyst-mech.js';
import { tripoFrame, loadTripoFrame, TRIPO_FRAMES } from '../assets/tripo-frames/tripo-mech.js';

// The frames in the hangar. All share the stock rig, its sockets and its thrusters, so weapons
// move across unchanged; the world is always scaled from the Vanguard (js/main.js).
// ap: armor points. walk, dash: top speeds (units/s). boost: how long a full gauge lasts, as a
// share of the Vanguard's. jump: launch speed. paint: whether the hangar's paint schemes apply.
// rise: how much higher the frame's shoulders sit than the Vanguard's, so the lifter's clamps hang it lower.
// load: a frame whose model is fetched when it is first picked (js/main.js awaits it before build).
export const FRAMES = {
  vanguard: {
    id: 'vanguard', code: 'FS-07A', name: 'Vanguard', role: 'Assault prototype',
    ap: 1000, walk: 7.5, dash: 36, boost: 1, jump: 15, paint: true,
    blurb: 'The field-trial frame: a beast head thrust forward on red neck rams, blade knees and talon feet. Quick off the line, and even across the board.',
    build: (mats, glowTex) => new Mech(mats, glowTex).batch(),
  },
  obsidian: {
    id: 'obsidian', code: 'HV-02', name: 'Obsidian', role: 'Heavy assault frame',
    ap: 1450, walk: 6.4, dash: 31, boost: 0.8, jump: 13.5, paint: false,
    blurb: 'Black, ivory and gold heavy armor on the same skeleton: a crested gold helmet, swept wing pylons, long cuirasses and blade shins. Slower and shorter on boost, but it takes nearly half again the punishment.',
    build: (mats, glowTex) => new HeavyMech(mats, glowTex).batch(),
  },
  pontifex: {
    id: 'pontifex', code: 'PX-09', name: 'Pontifex', role: 'Long-limbed skirmisher',
    ap: 880, walk: 8.4, dash: 39, boost: 1.1, jump: 16.5, paint: false, rise: 0.78, // 1.75 at full size; the frame is drawn at PontifexMech.SIZE (0.88)
    blurb: 'White ceramic plate on a dark, sinewy frame: a bow-fronted helm with side eye slits, deep finned pauldrons, swept back wings and the longest legs in the bay. Tall, quick and light on armor.',
    build: (mats, glowTex) => new PontifexMech(mats, glowTex).batch(),
  },
  amethyst: {
    id: 'amethyst', code: 'AM-05', name: 'Amethyst', role: 'Pylon-winged striker',
    ap: 1050, walk: 7.9, dash: 38, boost: 1.05, jump: 16, paint: false, rise: 1.4, // measured by tools/tests/amethyst.js; the frame is drawn at AmethystMech.SIZE (0.84)
    blurb: 'Purple and white plate with copper fittings: a beaked helm with a cyan gem and long swept antennas, emblem pauldrons, and two blade pylons on sprung mounts that trail the frame and flare like air brakes in a fall. Long-legged and quick.',
    build: (mats, glowTex) => new AmethystMech(mats, glowTex).batch(),
  },
};

// The Tripo frames (assets/tripo-frames): one skinned model each, worn by the stock rig. rise is measured by tools/tests/tripo.js
const TRIPO = {
  auric: {
    role: 'Ground runner', ap: 840, walk: 9.2, dash: 38, boost: 0.95, jump: 16, rise: 0.52,
    blurb: 'Gold plate over a black frame: a horned helm, faceted shoulder caps and a compact, sure-footed build. The fastest legs in the bay, with only an average boost behind them.',
  },
  viridian: {
    role: 'Winged interceptor', ap: 760, walk: 8.3, dash: 43, boost: 1.3, jump: 17.5, rise: 0.54,
    blurb: 'Green blade armor with a long V crest, swept shoulder vanes and two tall back wings. The fastest dash and the longest boost in the bay, on the thinnest plate.',
  },
  indigo: {
    role: 'Armored skirmisher', ap: 960, walk: 8.1, dash: 37, boost: 0.9, jump: 15.5, rise: 0.48,
    blurb: 'Slate violet and white: boxed shoulders with twin back packs, a narrow waist and long shins. The light frame that kept its armor, and pays for it in boost.',
  },
  azurite: {
    role: 'Line trooper', ap: 1100, walk: 7.2, dash: 34, boost: 1.0, jump: 14.5, rise: 1.21,
    blurb: 'Steel teal block armor, numbered 01: square shoulders, two back pylons and wheel-jointed ankles. A little more plate than the Vanguard and a little less pace.',
  },
  alabaster: {
    role: 'Assault bulwark', ap: 1300, walk: 6.9, dash: 33, boost: 0.9, jump: 14.2, rise: 1.24,
    blurb: 'White plate with red knee lights and a dark, exposed back: a crested helm, antenna masts on the shoulders and thick shins. Slower than the mediums, close to a heavy in armor.',
  },
  cobalt: {
    role: 'Heavy line breaker', ap: 1550, walk: 6.1, dash: 30, boost: 0.75, jump: 13, rise: 1.84,
    blurb: 'Deep blue heavy plate, numbered 03: wide shoulders, twin back pylons, armored skirts and drum knees. The most armor in the bay, the slowest legs and a short boost.',
  },
  eclipse: {
    role: 'Heavy thruster frame', ap: 1250, walk: 6.2, dash: 36, boost: 0.7, jump: 14.5, rise: 1.43,
    blurb: 'Charcoal armor edged in gold, with two thruster pods the size of its torso on its back. The pods dash it like a medium, and drain the gauge faster than anything else here.',
  },
};
for (const id of Object.keys(TRIPO)) {
  const C = tripoFrame(id);
  FRAMES[id] = {
    id, code: TRIPO_FRAMES[id].code, name: TRIPO_FRAMES[id].name, paint: false, ...TRIPO[id],
    load: () => loadTripoFrame(id),
    build: (mats, glowTex) => new C(mats, glowTex).batch(),
  };
}

export const FRAME_IDS = Object.keys(FRAMES);
