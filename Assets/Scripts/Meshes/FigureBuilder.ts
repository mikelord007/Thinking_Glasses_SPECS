/**
 * FigureBuilder - articulated miniature figure (code-authored MeshBuilder).
 *
 * Chunky figure with two legs, a rounded torso, a large round head and two
 * arms on shoulder pivots. Optional hard hat (worker), sash and halo ring
 * (parent agent).
 *
 * Local space: origin between the feet on the ground, +Y up, facing +Z
 * (toward the user). Units are centimeters. "left" / "right" are the
 * figure's own sides: left arm is at +X, right arm at -X.
 *
 * Hierarchy created by buildFigure():
 *   <name>                 root (origin on the ground)
 *   ├─ Legs                stays planted                       (1 mesh)
 *   └─ Body                pivot at the hips - lean / bob this
 *      ├─ Torso            torso (+ sash)                      (1 mesh)
 *      ├─ Head             pivot at the head center            (1 mesh: head, eyes, hat)
 *      ├─ ArmLeft          shoulder pivot, arm hangs along -Y  (1 mesh)
 *      ├─ ArmRight         shoulder pivot                      (1 mesh)
 *      └─ Halo             optional ring above the head        (1 mesh)
 *
 * Usage:
 *   const worker = buildWorkerFigure(cityRoot, vertexColorMaterial);
 *   worker.setArmRaise("right", 1);          // hand up
 *   worker.setArmSwing("left", 0.5);         // radians forward
 */

import {
  MeshPart, Palette, RGBA, STRIDE, makeChild,
  roundedCylinderProfile, sphereProfile, torusProfile, LathePoint,
} from "./MeshKit";

export type ArmSide = "left" | "right";

export interface FigureOptions {
  name?: string;
  /** Total standing height in cm (hat / halo included). */
  height?: number;
  /**
   * Exact rest-pose width (x) / depth (z) in cm. When given, the parts are
   * fitted so the standing figure's bounds match exactly.
   */
  width?: number;
  depth?: number;
  torsoColor?: RGBA;
  headColor?: RGBA;
  limbColor?: RGBA;
  handColor?: RGBA;
  eyeColor?: RGBA;
  hat?: boolean;
  hatColor?: RGBA;
  sash?: boolean;
  sashColor?: RGBA;
  halo?: boolean;
  haloColor?: RGBA;
  /** Arm angle from hanging (degrees) at setArmRaise(side, 1). */
  raiseMaxDeg?: number;

  // ---- Theme accessories (all optional; the classic figures use none) ----
  /** Ghost body: no legs, the torso is a sheet flaring down to a scalloped hem on the ground. */
  sheet?: boolean;
  /** Arm length factor (sheet figures have short nub arms). */
  armScale?: number;
  /** Eye size factor. */
  eyeScale?: number;
  /** Small round mouth on the face. */
  mouthColor?: RGBA;
  /** Two cheek dots under the eyes. */
  cheekColor?: RGBA;
  /** Floppy pointed hat with a fur brim and a pompom (Santa). */
  santaHatColor?: RGBA;
  /** Brim, pompom, beard and robe trim colour. */
  trimColor?: RGBA;
  beard?: boolean;
  /** Horizontal belt around the middle of the torso, with a buckle. */
  beltColor?: RGBA;
  buckleColor?: RGBA;
  /** Branching antlers on top of the head. */
  antlerColor?: RGBA;
  /** Snout in front of the face, with a round nose. */
  muzzleColor?: RGBA;
  noseColor?: RGBA;
  /** Pointed hood over the head (spectral worker). */
  hoodColor?: RGBA;
}

export const WORKER_FIGURE: FigureOptions = {
  name: "WorkerFigure",
  height: 4,
  width: 2.2,
  depth: 1.6,
  hat: true,
  hatColor: Palette.amber,
  handColor: Palette.amber,
};

export const PARENT_AGENT: FigureOptions = {
  name: "ParentAgent",
  height: 5.5,
  width: 2.8,
  depth: 2,
  sash: true,
  sashColor: Palette.skyBlue,
  halo: true,
  haloColor: Palette.skyBlue,
  eyeColor: Palette.skyBlue,
};

const SANTA_RED: RGBA = [0.97, 0.24, 0.26, 1];
const SNOW_WHITE: RGBA = [0.98, 0.98, 1.0, 1];
const CARAMEL: RGBA = [0.9, 0.62, 0.38, 1];
const GHOST_WHITE: RGBA = [0.95, 0.95, 1.0, 1];
const GHOST_FACE: RGBA = [0.3, 0.2, 0.52, 1];
const SPECTRE_MINT: RGBA = [0.56, 1.0, 0.86, 1];

/**
 * Every figure look by name (ThinkingGlassesTheme picks one per role).
 * The parent variants stay taller than the worker variants in every theme, so
 * the roles read apart.
 */
export const FIGURE_VARIANTS: { [variant: string]: FigureOptions } = {
  "classic-parent": PARENT_AGENT,
  "classic-worker": WORKER_FIGURE,
  santa: {
    name: "SantaParent",
    height: 5.5,
    width: 2.8,
    depth: 2.2,
    torsoColor: SANTA_RED,
    limbColor: SANTA_RED,
    handColor: SNOW_WHITE,
    trimColor: SNOW_WHITE,
    santaHatColor: SANTA_RED,
    beard: true,
    beltColor: [0.42, 0.26, 0.2, 1],
    buckleColor: [1.0, 0.85, 0.3, 1],
    eyeColor: [0.3, 0.5, 0.85, 1],
    cheekColor: [1.0, 0.6, 0.6, 1],
  },
  reindeer: {
    name: "ReindeerWorker",
    height: 4,
    width: 2.4,
    depth: 1.8,
    torsoColor: CARAMEL,
    headColor: [0.95, 0.72, 0.5, 1],
    limbColor: [0.8, 0.54, 0.34, 1],
    handColor: [0.6, 0.42, 0.32, 1],
    antlerColor: [1.0, 0.92, 0.74, 1],
    muzzleColor: [1.0, 0.9, 0.78, 1],
    noseColor: [1.0, 0.16, 0.16, 1],
    eyeColor: [0.32, 0.22, 0.2, 1],
    eyeScale: 1.2,
  },
  ghost: {
    name: "GhostParent",
    height: 5.5,
    width: 3.0,
    depth: 2.4,
    sheet: true,
    armScale: 0.8,
    torsoColor: GHOST_WHITE,
    headColor: GHOST_WHITE,
    limbColor: GHOST_WHITE,
    handColor: GHOST_WHITE,
    eyeColor: GHOST_FACE,
    eyeScale: 1.7,
    mouthColor: GHOST_FACE,
    cheekColor: [1.0, 0.7, 0.8, 1],
    sash: true,
    sashColor: [1.0, 0.56, 0.16, 1],
  },
  spectre: {
    name: "SpectreWorker",
    height: 4,
    width: 2.2,
    depth: 1.8,
    sheet: true,
    armScale: 0.75,
    torsoColor: SPECTRE_MINT,
    headColor: SPECTRE_MINT,
    limbColor: SPECTRE_MINT,
    handColor: SPECTRE_MINT,
    hoodColor: [0.46, 0.86, 0.78, 1],
    eyeColor: [1.0, 0.8, 0.28, 1],
    eyeScale: 1.4,
  },
};

/** Pure geometry + layout numbers for one figure (no scene access). */
export interface FigureGeometry {
  /** Root-local. */
  legs: MeshPart;
  /** Body-local (origin at the hips). */
  torso: MeshPart;
  /** Head-local (origin at the head center). */
  head: MeshPart;
  /** Arm-local (origin at the shoulder pivot, arm hangs along -Y). */
  armLeft: MeshPart;
  armRight: MeshPart;
  /** Halo-local (origin at the ring center), or null. */
  halo: MeshPart | null;
  /** Root-local height of the Body pivot. */
  hipY: number;
  /** Body-local positions. */
  headCenter: number[];
  shoulderLeft: number[];
  shoulderRight: number[];
  haloCenter: number[];
  headRadius: number;
  armLength: number;
  /** Rest-pose bounds, root-local: [minX, minY, minZ, maxX, maxY, maxZ]. */
  bounds: number[];
}

function hatProfile(R: number, steps: number): { profile: LathePoint[]; top: number } {
  const y0 = 0.2 * R;        // underside of the brim, above the head center
  const t = 0.1 * R;         // brim thickness
  const rb = 1.3 * R;        // brim radius
  const rh = 1.06 * R;       // dome radius
  const p: LathePoint[] = [
    { r: 0.9 * R, y: y0, nr: 0, ny: -1 },
    { r: rb, y: y0, nr: 0, ny: -1 },
    { r: rb, y: y0, nr: 1, ny: 0 },
    { r: rb, y: y0 + t, nr: 1, ny: 0 },
    { r: rb, y: y0 + t, nr: 0, ny: 1 },
    { r: rh, y: y0 + t, nr: 0, ny: 1 },
  ];
  for (let k = 0; k <= steps; k++) {
    const a = (k / steps) * (Math.PI / 2);
    p.push({ r: Math.cos(a) * rh, y: y0 + t + Math.sin(a) * rh, nr: Math.cos(a), ny: Math.sin(a) });
  }
  p[p.length - 1].r = 0;
  return { profile: p, top: y0 + t + rh };
}

function addOffsetBounds(total: number[], part: MeshPart, ox: number, oy: number, oz: number): void {
  const b = part.bounds();
  const o = [ox, oy, oz];
  for (let k = 0; k < 3; k++) {
    total[k] = Math.min(total[k], b[k] + o[k]);
    total[k + 3] = Math.max(total[k + 3], b[k + 3] + o[k]);
  }
}

export function buildFigureGeometry(opts: FigureOptions = {}): FigureGeometry {
  const H = opts.height ?? 4;
  const torsoColor = opts.torsoColor ?? Palette.white;
  const headColor = opts.headColor ?? Palette.skin;
  const limbColor = opts.limbColor ?? Palette.paleGrey;
  const handColor = opts.handColor ?? Palette.skin;
  const eyeColor = opts.eyeColor ?? ([0.3, 0.5, 0.85, 1] as RGBA);

  // ---- Proportions (all relative to the total height) ---------------------
  const headR = H / 6;                 // head is about a third of the height
  const torsoR = 0.155 * H;
  const armR = 0.06 * H;
  const handR = armR * 1.3;
  const armLen = 0.34 * H;
  const legR = 0.075 * H;
  const haloTube = 0.12 * headR;
  const haloGap = 0.3 * headR;

  const hat = opts.hat ? hatProfile(headR, 5) : null;
  let topExtra = 0;
  if (hat) topExtra = hat.top - headR;
  if (opts.halo) topExtra = Math.max(topExtra, haloGap + haloTube * 2);
  if (opts.santaHatColor) topExtra = Math.max(topExtra, SANTA_HAT_TOP * headR - headR);
  if (opts.antlerColor) topExtra = Math.max(topExtra, ANTLER_TOP * headR - headR);
  if (opts.hoodColor) topExtra = Math.max(topExtra, HOOD_TOP * headR - headR);

  const headY = H - headR - topExtra;                 // root-local head center
  const hipY = 0.16 * H;                              // torso bottom = Body pivot
  const torsoTop = headY - headR + 0.42 * headR;      // head sinks into the torso
  const torsoH = torsoTop - hipY;
  const corner = 0.6 * torsoR;

  // ---- Legs (root-local) --------------------------------------------------
  const legs = new MeshPart();
  if (!opts.sheet) {
    const legProfile = roundedCylinderProfile(legR, 0.24 * H, 0.35 * legR, 0, 3);
    legs.lathe(legProfile, 10, limbColor, 0.5 * torsoR, 0, 0);
    legs.lathe(legProfile, 10, limbColor, -0.5 * torsoR, 0, 0);
  }

  // ---- Torso (body-local, hips at y = 0) -----------------------------------
  const torso = new MeshPart();
  // A sheet reaches the ground and flares out below the hips.
  const flareZone = 2 * hipY;
  const flareAt = (y: number): number => {
    if (!opts.sheet) return 1;
    const t = 1 - Math.max(0, Math.min(1, (y + hipY) / flareZone));
    return 1 + 0.4 * t * t;
  };
  if (opts.sheet) {
    const first = torso.lathe(roundedCylinderProfile(torsoR, torsoH + hipY, 0, corner, 5), 18, torsoColor, 0, -hipY, 0);
    const hem = 0.07 * H;
    for (let v = first; v < torso.vertexCount; v++) {
      const o = v * STRIDE;
      const x = torso.data[o], y = torso.data[o + 1], z = torso.data[o + 2];
      const f = flareAt(y);
      torso.data[o] = x * f;
      torso.data[o + 2] = z * f;
      // Scalloped hem: the bottom ring rises between six soft points.
      if (y <= -hipY + 1e-4 && x * x + z * z > 1e-8) {
        torso.data[o + 1] = y + hem * (0.5 + 0.5 * Math.cos(6 * Math.atan2(z, x)));
      }
    }
  } else {
    torso.lathe(roundedCylinderProfile(torsoR, torsoH, corner, corner, 5), 16, torsoColor);
  }
  if (opts.sash) {
    torso.tiltedBand(torsoR * flareAt(torsoH / 2) + 0.03, Math.tan(Math.PI / 6), 0.055 * H, 24, opts.sashColor ?? Palette.skyBlue, torsoH / 2);
  }
  const trim = opts.trimColor ?? Palette.white;
  if (opts.santaHatColor) {
    // Fur trim at the robe's hem and down the front.
    torso.tiltedBand(torsoR + 0.03, 0, 0.07 * H, 24, trim, corner + 0.035 * H);
    torso.box(0, torsoH * 0.55, torsoR * 0.98, 0.045 * H, torsoH * 0.4, 0.03, trim);
  }
  if (opts.beltColor) {
    torso.tiltedBand(torsoR + 0.045, 0, 0.06 * H, 24, opts.beltColor, torsoH * 0.42);
    torso.box(0, torsoH * 0.42, torsoR + 0.06, 0.05 * H, 0.04 * H, 0.03, opts.buckleColor ?? Palette.amber);
  }

  // ---- Head (head-local) ---------------------------------------------------
  const head = new MeshPart();
  head.lathe(sphereProfile(headR, 10), 16, headColor);
  const eyeR = 0.13 * headR * (opts.eyeScale ?? 1);
  // Under a hood the eyes sit a little lower, where the hood's rim does not hide them.
  const ex = 0.38, ey = opts.hoodColor ? -0.16 : 0.02;
  const ez = Math.sqrt(1 - ex * ex - ey * ey);
  const eyeDist = headR * 0.97;
  const onFace = (fx: number, fy: number): number[] => {
    const fz = Math.sqrt(Math.max(0, 1 - fx * fx - fy * fy));
    return [fx * eyeDist, fy * eyeDist, fz * eyeDist];
  };
  head.lathe(sphereProfile(eyeR, 5), 8, eyeColor, ex * eyeDist, ey * eyeDist, ez * eyeDist);
  head.lathe(sphereProfile(eyeR, 5), 8, eyeColor, -ex * eyeDist, ey * eyeDist, ez * eyeDist);
  if (hat) head.lathe(hat.profile, 16, opts.hatColor ?? Palette.amber);
  if (opts.mouthColor) {
    const m = onFace(0, -0.38);
    const first = head.lathe(sphereProfile(0.16 * headR, 5), 8, opts.mouthColor, m[0], m[1], m[2]);
    stretch(head, first, m, 1, 1.3, 0.6);
  }
  if (opts.cheekColor) {
    for (const s of [1, -1]) {
      const c = onFace(s * 0.58, -0.22);
      const first = head.lathe(sphereProfile(0.13 * headR, 4), 8, opts.cheekColor, c[0], c[1], c[2]);
      stretch(head, first, c, 1.2, 0.8, 0.5);
    }
  }
  if (opts.beard) {
    // A big white beard and moustache under the eyes.
    const first = head.lathe(sphereProfile(0.72 * headR, 6), 12, trim, 0, -0.55 * headR, 0.42 * headR);
    stretch(head, first, [0, -0.55 * headR, 0.42 * headR], 1.05, 1.0, 0.75);
    for (const s of [1, -1]) {
      head.lathe(sphereProfile(0.2 * headR, 4), 8, trim, s * 0.22 * headR, -0.2 * headR, 0.9 * headR);
    }
  }
  if (opts.santaHatColor) addSantaHat(head, headR, opts.santaHatColor, trim);
  if (opts.muzzleColor) {
    const m = onFace(0, -0.3);
    head.lathe(sphereProfile(0.42 * headR, 6), 10, opts.muzzleColor, m[0], m[1], m[2] + 0.1 * headR);
    head.lathe(sphereProfile(0.22 * headR, 5), 8, opts.noseColor ?? Palette.coral, m[0], m[1] + 0.08 * headR, m[2] + 0.5 * headR);
  }
  if (opts.antlerColor) addAntlers(head, headR, opts.antlerColor);
  if (opts.hoodColor) {
    const len = Math.sqrt(1.1 * 1.1 + 1.75 * 1.75);
    const nr = 1.75 / len, ny = 1.1 / len;
    const first = head.lathe([
      { r: 0, y: 0.15 * headR, nr: 0, ny: -1 },
      { r: 1.1 * headR, y: 0.15 * headR, nr: 0, ny: -1 },
      { r: 1.1 * headR, y: 0.15 * headR, nr: nr, ny: ny },
      { r: 0, y: (0.15 + 1.75) * headR, nr: nr, ny: ny },
    ], 14, opts.hoodColor);
    // The tip droops backwards.
    bend(head, first, 0.15 * headR, 0, -0.35);
  }

  // ---- Arms (arm-local: shoulder pivot at the origin) -----------------------
  const armLenUsed = armLen * (opts.armScale ?? 1);
  const makeArm = (): MeshPart => {
    const arm = new MeshPart();
    arm.lathe(roundedCylinderProfile(armR, armLenUsed, armR, armR, 4), 10, limbColor, 0, -armLenUsed + armR, 0);
    arm.lathe(sphereProfile(handR, 6), 10, handColor, 0, -armLenUsed + armR, 0);
    return arm;
  };
  const armLeft = makeArm();
  const armRight = makeArm();

  // ---- Halo (halo-local) -----------------------------------------------------
  let halo: MeshPart | null = null;
  if (opts.halo) {
    halo = new MeshPart();
    halo.shade = false; // emissive look: full brightness all around
    halo.lathe(torusProfile(0.72 * headR, haloTube, 8), 24, opts.haloColor ?? Palette.skyBlue);
  }

  // ---- Layout (body-local) ---------------------------------------------------
  const shoulderX = torsoR + 0.8 * armR;
  const shoulderY = torsoH - corner * 0.9;
  const headCenter = [0, headY - hipY, 0];
  const shoulderLeft = [shoulderX, shoulderY, 0];
  const shoulderRight = [-shoulderX, shoulderY, 0];
  const haloCenter = [0, headY - hipY + headR + haloGap + haloTube, 0];

  const measure = (): number[] => {
    const bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    addOffsetBounds(bb, legs, 0, 0, 0);
    addOffsetBounds(bb, torso, 0, hipY, 0);
    addOffsetBounds(bb, head, 0, headY, 0);
    addOffsetBounds(bb, armLeft, shoulderLeft[0], hipY + shoulderY, 0);
    addOffsetBounds(bb, armRight, shoulderRight[0], hipY + shoulderY, 0);
    if (halo) addOffsetBounds(bb, halo, 0, hipY + haloCenter[1], 0);
    return bb;
  };
  let bounds = measure();

  // ---- Fit to an exact width / depth (the figure is symmetric about x = z = 0) ----
  if (opts.width !== undefined || opts.depth !== undefined) {
    const sx = opts.width !== undefined ? opts.width / (bounds[3] - bounds[0]) : 1;
    const sz = opts.depth !== undefined ? opts.depth / (bounds[5] - bounds[2]) : 1;
    const parts: MeshPart[] = [legs, torso, head, armLeft, armRight];
    if (halo) parts.push(halo);
    for (const part of parts) part.scale(sx, 1, sz);
    shoulderLeft[0] *= sx;
    shoulderRight[0] *= sx;
    bounds = measure();
  }

  return {
    legs, torso, head, armLeft, armRight, halo,
    hipY, headCenter, shoulderLeft, shoulderRight, haloCenter,
    headRadius: headR, armLength: armLenUsed, bounds,
  };
}

// Heights of the head accessories' tops, in head radii above the head centre.
const SANTA_HAT_TOP = 2.06;
const ANTLER_TOP = 1.75;
const HOOD_TOP = 1.9;

/** Scale the vertices added since `first` about `c`. */
function stretch(part: MeshPart, first: number, c: number[], sx: number, sy: number, sz: number): void {
  for (let v = first; v < part.vertexCount; v++) {
    const o = v * STRIDE;
    part.data[o] = c[0] + (part.data[o] - c[0]) * sx;
    part.data[o + 1] = c[1] + (part.data[o + 1] - c[1]) * sy;
    part.data[o + 2] = c[2] + (part.data[o + 2] - c[2]) * sz;
  }
}

/** Shear the vertices added since `first`: x / z move by k per cm above `baseY`. */
function bend(part: MeshPart, first: number, baseY: number, kx: number, kz: number): void {
  for (let v = first; v < part.vertexCount; v++) {
    const o = v * STRIDE;
    const d = Math.max(0, part.data[o + 1] - baseY);
    part.data[o] += kx * d;
    part.data[o + 2] += kz * d;
  }
}

/** Floppy pointed hat: fur brim, a cone leaning to one side and back, a pompom. Head-local. */
function addSantaHat(head: MeshPart, R: number, color: RGBA, trim: RGBA): void {
  const base = 0.5 * R, h = 1.3 * R, r = 0.9 * R;
  const len = Math.sqrt(r * r + h * h);
  const nr = h / len, ny = r / len;
  const kx = 0.4, kz = -0.15;
  const first = head.lathe([
    { r: 0, y: base, nr: 0, ny: -1 },
    { r: r, y: base, nr: 0, ny: -1 },
    { r: r, y: base, nr: nr, ny: ny },
    { r: 0, y: base + h, nr: nr, ny: ny },
  ], 14, color);
  bend(head, first, base, kx, kz);
  head.lathe(torusProfile(0.88 * R, 0.21 * R, 8), 18, trim, 0, base, 0);
  head.lathe(sphereProfile(0.26 * R, 5), 8, trim, kx * h, base + h, kz * h);
}

/** Two branching antlers standing on the head. Head-local. */
function addAntlers(head: MeshPart, R: number, c: RGBA): void {
  const t = 0.11 * R;
  for (const s of [1, -1]) {
    head.box(s * 0.5 * R, 1.15 * R, -0.05 * R, t, 0.5 * R, t, c);        // beam
    head.box(s * 0.8 * R, 1.2 * R, -0.05 * R, 0.3 * R, t, t, c);         // tine out
    head.box(s * 1.05 * R, 1.45 * R, -0.05 * R, t, 0.3 * R, t, c);       // tip up
    head.box(s * 0.32 * R, 1.55 * R, -0.05 * R, 0.17 * R, t, t, c);      // tine in
  }
}

/** Scene handles and pose controls for one built figure. */
export class FigureRig {
  readonly root: SceneObject;
  readonly legs: SceneObject;
  /** Pivot at the hips; torso, head, arms and halo follow it. */
  readonly body: SceneObject;
  /** Pivot at the head center. */
  readonly head: SceneObject;
  /** Shoulder pivots. Driven by setArmPose / setArmRaise / setArmSwing. */
  readonly armLeft: SceneObject;
  readonly armRight: SceneObject;
  /** Ring above the head, or null. Spin it about Y or scale it to pulse. */
  readonly halo: SceneObject | null;
  /** Rest-pose size in cm (x, y, z). */
  readonly sizeCm: vec3;
  /** Rest-pose bounds center in root-local space (collider / outline center). */
  readonly centerLocal: vec3;
  /** Root-local height of the top of the figure (anchor for a bubble). */
  readonly topY: number;
  /** Root-local height of the hips (rest position of `body`). */
  readonly hipY: number;
  readonly raiseMaxDeg: number;

  private raise: { [side: string]: number } = { left: 0, right: 0 };
  private swing: { [side: string]: number } = { left: 0, right: 0 };

  constructor(parent: SceneObject, material: Material, opts: FigureOptions = {}) {
    const geo = buildFigureGeometry(opts);
    const b = geo.bounds;
    this.sizeCm = new vec3(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
    this.centerLocal = new vec3((b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2);
    this.topY = b[4];
    this.hipY = geo.hipY;
    this.raiseMaxDeg = opts.raiseMaxDeg ?? 160;

    this.root = makeChild(parent, opts.name ?? "Figure");

    this.legs = makeChild(this.root, "Legs");
    if (geo.legs.vertexCount > 0) geo.legs.attachTo(this.legs, material);

    this.body = makeChild(this.root, "Body");
    this.body.getTransform().setLocalPosition(new vec3(0, geo.hipY, 0));
    geo.torso.attachTo(makeChild(this.body, "Torso"), material);

    this.head = makeChild(this.body, "Head");
    this.head.getTransform().setLocalPosition(toVec3(geo.headCenter));
    geo.head.attachTo(this.head, material);

    this.armLeft = makeChild(this.body, "ArmLeft");
    this.armLeft.getTransform().setLocalPosition(toVec3(geo.shoulderLeft));
    geo.armLeft.attachTo(this.armLeft, material);

    this.armRight = makeChild(this.body, "ArmRight");
    this.armRight.getTransform().setLocalPosition(toVec3(geo.shoulderRight));
    geo.armRight.attachTo(this.armRight, material);

    if (geo.halo) {
      this.halo = makeChild(this.body, "Halo");
      this.halo.getTransform().setLocalPosition(toVec3(geo.haloCenter));
      geo.halo.attachTo(this.halo, material);
    } else {
      this.halo = null;
    }
  }

  /**
   * Pose one arm.
   * @param raise 0 = hanging at the side, 1 = raised overhead (raiseMaxDeg, out to the side and up).
   * @param swing radians; positive swings the arm forward (toward +Z), negative back.
   */
  setArmPose(side: ArmSide, raise: number, swing: number): void {
    this.raise[side] = raise;
    this.swing[side] = swing;
    const sign = side === "left" ? 1 : -1;
    const raiseRad = sign * raise * this.raiseMaxDeg * (Math.PI / 180);
    const qRaise = quat.angleAxis(raiseRad, vec3.forward());
    const qSwing = quat.angleAxis(-swing, vec3.right());
    const arm = side === "left" ? this.armLeft : this.armRight;
    arm.getTransform().setLocalRotation(qRaise.multiply(qSwing));
  }

  /** 0 = arm down, 1 = hand raised. Keeps the current swing. */
  setArmRaise(side: ArmSide, amount: number): void {
    this.setArmPose(side, amount, this.swing[side]);
  }

  /** Forward (+) / backward (-) swing in radians. Keeps the current raise. */
  setArmSwing(side: ArmSide, radians: number): void {
    this.setArmPose(side, this.raise[side], radians);
  }

  getArmRaise(side: ArmSide): number {
    return this.raise[side];
  }
}

function toVec3(a: number[]): vec3 {
  return new vec3(a[0], a[1], a[2]);
}

export function buildFigure(parent: SceneObject, material: Material, opts: FigureOptions = {}): FigureRig {
  return new FigureRig(parent, material, opts);
}

/** 4 cm worker: white torso, amber hard hat and gloves. */
export function buildWorkerFigure(parent: SceneObject, material: Material, overrides: FigureOptions = {}): FigureRig {
  return new FigureRig(parent, material, { ...WORKER_FIGURE, ...overrides });
}

/** A figure by variant name (see FIGURE_VARIANTS); unknown names fall back to the classic worker. */
export function buildFigureVariant(parent: SceneObject, material: Material, variant: string): FigureRig {
  return new FigureRig(parent, material, FIGURE_VARIANTS[variant] ?? WORKER_FIGURE);
}

/** 5.5 cm coordinator: sky-blue sash and a halo ring above the head. */
export function buildParentAgent(parent: SceneObject, material: Material, overrides: FigureOptions = {}): FigureRig {
  return new FigureRig(parent, material, { ...PARENT_AGENT, ...overrides });
}
