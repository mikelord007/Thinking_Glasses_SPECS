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
  MeshPart, Palette, RGBA, makeChild,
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

  const headY = H - headR - topExtra;                 // root-local head center
  const hipY = 0.16 * H;                              // torso bottom = Body pivot
  const torsoTop = headY - headR + 0.42 * headR;      // head sinks into the torso
  const torsoH = torsoTop - hipY;
  const corner = 0.6 * torsoR;

  // ---- Legs (root-local) --------------------------------------------------
  const legs = new MeshPart();
  const legProfile = roundedCylinderProfile(legR, 0.24 * H, 0.35 * legR, 0, 3);
  legs.lathe(legProfile, 10, limbColor, 0.5 * torsoR, 0, 0);
  legs.lathe(legProfile, 10, limbColor, -0.5 * torsoR, 0, 0);

  // ---- Torso (body-local, hips at y = 0) -----------------------------------
  const torso = new MeshPart();
  torso.lathe(roundedCylinderProfile(torsoR, torsoH, corner, corner, 5), 16, torsoColor);
  if (opts.sash) {
    torso.tiltedBand(torsoR + 0.03, Math.tan(Math.PI / 6), 0.055 * H, 24, opts.sashColor ?? Palette.skyBlue, torsoH / 2);
  }

  // ---- Head (head-local) ---------------------------------------------------
  const head = new MeshPart();
  head.lathe(sphereProfile(headR, 10), 16, headColor);
  const eyeR = 0.13 * headR;
  const ex = 0.38, ey = 0.02;
  const ez = Math.sqrt(1 - ex * ex - ey * ey);
  const eyeDist = headR * 0.97;
  head.lathe(sphereProfile(eyeR, 5), 8, eyeColor, ex * eyeDist, ey * eyeDist, ez * eyeDist);
  head.lathe(sphereProfile(eyeR, 5), 8, eyeColor, -ex * eyeDist, ey * eyeDist, ez * eyeDist);
  if (hat) head.lathe(hat.profile, 16, opts.hatColor ?? Palette.amber);

  // ---- Arms (arm-local: shoulder pivot at the origin) -----------------------
  const makeArm = (): MeshPart => {
    const arm = new MeshPart();
    arm.lathe(roundedCylinderProfile(armR, armLen, armR, armR, 4), 10, limbColor, 0, -armLen + armR, 0);
    arm.lathe(sphereProfile(handR, 6), 10, handColor, 0, -armLen + armR, 0);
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
    headRadius: headR, armLength: armLen, bounds,
  };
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
    geo.legs.attachTo(this.legs, material);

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

/** 5.5 cm coordinator: sky-blue sash and a halo ring above the head. */
export function buildParentAgent(parent: SceneObject, material: Material, overrides: FigureOptions = {}): FigureRig {
  return new FigureRig(parent, material, { ...PARENT_AGENT, ...overrides });
}
