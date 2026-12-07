/**
 * ThinkingGlassesFrontPlacement - [front-cards] "directly in front of the wearer", and
 * "one card at a time".
 *
 * frontPose(): a world pose taken once when a card opens (it then stays put in the world,
 * it does not follow the head). Upright like a whiteboard: only the camera's yaw is used,
 * so looking down at the desk still puts the card at eye height straight ahead. Centred
 * across the view, a little above its middle so it clears the head-locked menu row at the
 * bottom. The distance grows (60..80 cm) until the given size fits inside the SPECS display
 * with a margin; past 80 cm the pose carries a scale below 1 instead.
 *
 * FrontCardOwner: every card's open path calls opening(id); every other registered card
 * is closed. Closers must be no-ops when their card is already closed.
 *
 * Must not: know any card's content.
 */

import { ThinkingGlassesInfoCard } from "./ThinkingGlassesInfoCard";

/** Preferred distance (cm) and the range it may move in to fit a card. */
export const FRONT_DIST_CM = 65;
const MIN_DIST_CM = 60;
const MAX_DIST_CM = 80;
/** SPECS display half extents as slopes (15.9 cm and 18.2 cm at 55 cm, see ThinkingGlassesRadialMenu). */
const TAN_HALF_W = 15.9 / 55;
/** Usable band, as slopes from the eye: top of the display, and just above the menu launcher (13.5 cm below centre at 55 cm). */
const TAN_TOP = 0.3;
const TAN_BOTTOM = -0.21;
/** Fraction of the usable area a card may take. */
const FIT = 0.88;

export interface FrontPose {
  /** World centre of the card / board. */
  centre: vec3;
  /** Faces the wearer: local +Z toward the eye, +Y world up. */
  rotation: quat;
  /** Horizontal unit vector from the card toward the wearer. */
  toViewer: vec3;
  up: vec3;
  right: vec3;
  distance: number;
  /** <= 1: how much the content must shrink to fit at `distance`. */
  scale: number;
}

/** Largest scale at which w x h cm fits the usable view at distance d. */
export function frontFitScale(widthCm: number, heightCm: number, d: number): number {
  const maxW = 2 * TAN_HALF_W * FIT * d;
  const maxH = (TAN_TOP - TAN_BOTTOM) * FIT * d;
  return Math.min(1, widthCm > 0 ? maxW / widthCm : 1, heightCm > 0 ? maxH / heightCm : 1);
}

/** The pose in front of the wearer for content of widthCm x heightCm (taken now, fixed after). */
export function frontPose(camera: SceneObject, widthCm: number, heightCm: number): FrontPose {
  const t = camera.getTransform();
  const eye = t.getWorldPosition();
  const rot = t.getWorldRotation();
  const look = rot.multiplyVec3(new vec3(0, 0, -1));
  let fwd = new vec3(look.x, 0, look.z);
  if (fwd.length < 0.2) {
    // Looking (almost) straight down or up: the head's up vector points ahead (down) or behind (up).
    const headUp = rot.multiplyVec3(vec3.up());
    fwd = look.y < 0 ? new vec3(headUp.x, 0, headUp.z) : new vec3(-headUp.x, 0, -headUp.z);
  }
  fwd = fwd.length > 1e-4 ? fwd.normalize() : new vec3(0, 0, -1);
  const needW = widthCm / (2 * TAN_HALF_W * FIT);
  const needH = heightCm / ((TAN_TOP - TAN_BOTTOM) * FIT);
  const d = Math.min(MAX_DIST_CM, Math.max(MIN_DIST_CM, FRONT_DIST_CM, needW, needH));
  const up = vec3.up();
  const toViewer = fwd.uniformScale(-1);
  const centre = eye.add(fwd.uniformScale(d)).add(up.uniformScale(((TAN_TOP + TAN_BOTTOM) / 2) * d));
  return {
    centre: centre,
    rotation: quat.lookAt(toViewer, up),
    toViewer: toViewer,
    up: up,
    right: up.cross(toViewer).normalize(),
    distance: d,
    scale: frontFitScale(widthCm, heightCm, d),
  };
}

/** Bottom-centre point for a card of heightCm centred on the pose, `nearerCm` toward the wearer. */
export function frontBottom(pose: FrontPose, heightCm: number, nearerCm: number = 0): vec3 {
  return pose.centre.add(pose.toViewer.uniformScale(nearerCm)).sub(pose.up.uniformScale(heightCm / 2));
}

/** A point level with `p`, straight toward the wearer: InfoCard.setPose with it keeps the card upright. */
export function frontLookAt(pose: FrontPose, p: vec3): vec3 {
  return p.add(pose.toViewer.uniformScale(100));
}

/** Pose an (already shown) InfoCard in front of the wearer, centred on its current height. */
export function placeCardInFront(card: ThinkingGlassesInfoCard, camera: SceneObject, widthCm: number, heightCm?: number): FrontPose {
  const h = heightCm ?? card.getHeightCm();
  const pose = frontPose(camera, widthCm, h);
  const bottom = frontBottom(pose, h);
  card.setPose(bottom, frontLookAt(pose, bottom));
  return pose;
}

/** One card at a time: opening one closes every other registered card. */
export class FrontCardOwner {
  private closers: { [id: string]: () => void } = {};
  private order: string[] = [];
  private busy = false;
  private last = "";

  register(id: string, close: () => void): void {
    if (!this.closers[id]) this.order.push(id);
    this.closers[id] = close;
  }

  /** `id` is opening: close all the others. */
  opening(id: string): void {
    this.last = id;
    if (this.busy) return;
    this.busy = true;
    try {
      for (let i = 0; i < this.order.length; i++) {
        const k = this.order[i];
        if (k === id) continue;
        try {
          this.closers[k]();
        } catch (e) {
          print("[ThinkingGlasses] closing card " + k + " failed: " + e);
        }
      }
    } finally {
      this.busy = false;
    }
  }

  /** The card that opened last (test surface; it may have closed since). */
  getLastOpened(): string {
    return this.last;
  }
}
