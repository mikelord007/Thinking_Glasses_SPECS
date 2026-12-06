/**
 * ThinkingGlassesAttentionController
 *
 * Owns: attention for a NEW input request, exactly once per requestId:
 *   - one chime on the city's spatial AudioComponent (and the chime play count),
 *   - the out-of-view arrow when the "?" bubble is outside the camera view
 *     (aimed every frame, hidden the moment the bubble comes into view,
 *     faded out after arrowFadeSec).
 *
 * Expects: Main constructs it inside its OnStartEvent handler and calls
 *   update(dt) every frame. The arrow UI module exposes exactly
 *   show / setAngle / setOpacity / hide / isVisible.
 *
 * Must not: create text, colliders or scene objects; play a second chime for
 *   a requestId it has already seen; depend on the UI module for its own
 *   "arrow visible" flag.
 */
import { ThinkingGlassesOffscreenArrowUI } from "./ThinkingGlassesOffscreenArrowUI";

const TAG = "[ThinkingGlassesAttentionController]";
const VIEW_MIN = 0.03;
const VIEW_MAX = 0.97;
const FADE_OUT_SEC = 0.6;
const AIM_EPSILON_CM = 0.0001;

export class ThinkingGlassesAttentionController {
  arrowFadeSec: number = 3;
  chimeVolume: number = 0.6;

  private audio: AudioComponent;
  private arrow: ThinkingGlassesOffscreenArrowUI;
  private camera: Camera;
  private cityRoot: SceneObject;

  private seenIds: { [requestId: string]: boolean } = {};
  private chimePlayCount: number = 0;

  private arrowShown: boolean = false;
  private arrowElapsed: number = 0;
  private arrowAngle: number = 0;
  private targetGetter: (() => vec3 | null) | null = null;
  private audioWarned: boolean = false;

  constructor(
    audio: AudioComponent,
    arrow: ThinkingGlassesOffscreenArrowUI,
    camera: Camera,
    cityRoot: SceneObject
  ) {
    this.audio = audio;
    this.arrow = arrow;
    this.camera = camera;
    this.cityRoot = cityRoot;
  }

  /** True the first time this requestId is seen; false (and nothing happens) ever after. */
  notify(requestId: string, getTargetWorld: () => vec3 | null): boolean {
    if (this.seenIds[requestId] === true) {
      return false;
    }
    this.seenIds[requestId] = true;

    this.playChime();

    const target = this.resolveTarget(getTargetWorld);
    if (target !== null && !this.isInView(target)) {
      this.targetGetter = getTargetWorld;
      this.arrowElapsed = 0;
      this.arrowShown = true;
      if (this.arrow) {
        this.arrow.show();
        this.arrow.setOpacity(1);
      }
      this.aimArrow(target);
    }
    return true;
  }

  update(dt: number): void {
    if (!this.arrowShown) {
      return;
    }

    const target = this.resolveTarget(this.targetGetter);
    if (target === null || this.isInView(target)) {
      this.hideArrow();
      return;
    }

    this.arrowElapsed += dt;
    const fadeSec = Math.max(0, this.arrowFadeSec);
    if (this.arrowElapsed >= fadeSec) {
      this.hideArrow();
      return;
    }

    this.aimArrow(target);

    const remaining = fadeSec - this.arrowElapsed;
    const alpha = remaining >= FADE_OUT_SEC ? 1 : Math.max(0, remaining / FADE_OUT_SEC);
    if (this.arrow) {
      this.arrow.setOpacity(alpha);
    }
  }

  /** Hide the arrow, forget every requestId, chime count back to 0. */
  reset(): void {
    this.hideArrow();
    this.seenIds = {};
    this.chimePlayCount = 0;
  }

  getChimePlayCount(): number {
    return this.chimePlayCount;
  }

  isArrowVisible(): boolean {
    return this.arrowShown;
  }

  // ---------------------------------------------------------------- private

  private playChime(): void {
    // Counted even when the audio component is missing or muted.
    this.chimePlayCount += 1;
    try {
      if (this.audio && !isNull(this.audio)) {
        this.audio.volume = this.chimeVolume;
        this.audio.play(1);
      } else if (!this.audioWarned) {
        this.audioWarned = true;
        print(TAG + " no AudioComponent: chime counted but not played");
      }
    } catch (e) {
      if (!this.audioWarned) {
        this.audioWarned = true;
        print(TAG + " chime failed to play: " + e);
      }
    }
  }

  private hideArrow(): void {
    const wasShown = this.arrowShown;
    this.arrowShown = false;
    this.arrowElapsed = 0;
    this.targetGetter = null;
    if (wasShown && this.arrow) {
      this.arrow.hide();
    }
  }

  /** The "?" bubble centre, or the city root's world position when the getter has none. */
  private resolveTarget(getter: (() => vec3 | null) | null): vec3 | null {
    let p: vec3 | null = null;
    if (getter !== null) {
      try {
        p = getter();
      } catch (e) {
        p = null;
      }
    }
    if (p !== null && p !== undefined) {
      return p;
    }
    if (this.cityRoot && !isNull(this.cityRoot)) {
      return this.cityRoot.getTransform().getWorldPosition();
    }
    return null;
  }

  /** Target position in camera-local space (x right, y up, -z forward), or null. */
  private toCameraLocal(world: vec3): vec3 | null {
    if (!this.camera || isNull(this.camera)) {
      return null;
    }
    try {
      const inv = this.camera.getSceneObject().getTransform().getInvertedWorldTransform();
      return inv.multiplyPoint(world);
    } catch (e) {
      return null;
    }
  }

  private isInView(world: vec3): boolean {
    try {
      const local = this.toCameraLocal(world);
      if (local === null || !(local.z < 0)) {
        return false;
      }
      const s = this.camera.worldSpaceToScreenSpace(world);
      return s.x >= VIEW_MIN && s.x <= VIEW_MAX && s.y >= VIEW_MIN && s.y <= VIEW_MAX;
    } catch (e) {
      return false;
    }
  }

  /** Arrow icon points to +X at angle 0, counter-clockwise positive. */
  private aimArrow(world: vec3): void {
    const local = this.toCameraLocal(world);
    if (local !== null && (Math.abs(local.x) > AIM_EPSILON_CM || Math.abs(local.y) > AIM_EPSILON_CM)) {
      this.arrowAngle = Math.atan2(local.y, local.x);
    }
    // Directly behind the camera (x and y both ~0): keep the last angle.
    if (this.arrow) {
      this.arrow.setAngle(this.arrowAngle);
    }
  }
}
