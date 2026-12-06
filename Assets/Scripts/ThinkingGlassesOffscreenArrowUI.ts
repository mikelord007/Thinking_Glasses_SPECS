// ThinkingGlassesOffscreenArrowUI.ts — Thinking Glasses: off-screen target arrow.
//
// Passive view. Sits on the authored root "OffscreenArrowRoot", a child of the
// Camera at camera-local (21, -40, -110) — the lower-right edge of the display.
// 5 x 5 cm, not interactive. STARTS HIDDEN: the root is authored enabled and
// this module writes `root.enabled = visible` at the end of build and on every
// show()/hide() (the test surface reads OffscreenArrowRoot.enabled).
//
// Hierarchy built under the root (every object inherits the Camera layer):
//   OffscreenArrowRoot            Canvas (Hierarchy sorting)
//     Pivot                       rotated in-plane about local +Z by setAngle()
//       Plate   (z = 0)           RoundedRectangle 5 x 5, r 2.5, pale fill, amber border
//       Content (z = +lift)       standalone icon-only ElementContent (arrow_forward)
//
// The glyph points toward +X at angle 0. setAngle(radians) rotates the Pivot
// counter-clockwise about +Z as seen from the camera: 0 = right, -PI/2 = down.

import {CanvasController} from "UIKit.lspkg/Scripts/Utility/CanvasController"
import {createChildSceneObjectWithParentLayer} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"
import {
  ElementContent,
  PANEL_CONTENT_Z_LIFT,
  RoundedRectangle,
  addContentToElement,
  makeCardRect
} from "./UIKitHelpers"

const SURFACE_SIZE_CM = 5
const PLATE_CORNER_RADIUS_CM = 2.5
const ICON_SIZE_CM = 3.6
const PLATE_BORDER_SIZE_CM = 0.15
/** Shared plate fill (pale sky), softened to ~0.25 alpha for this round light plate. */
const PLATE_FILL = new vec4(0.07, 0.19, 0.4, 0.88)
/** Shared accent amber — this surface is an attention cue. */
const ACCENT_AMBER = new vec4(1.0, 0.78, 0.35, 1)
/** setOpacity() is called per frame during a fade: ignore sub-threshold changes. */
const OPACITY_EPSILON = 0.01

@component
export class ThinkingGlassesOffscreenArrowUI extends BaseScriptComponent {
  // ─── State (source of truth; widgets are never read back) ────────────────
  private visible: boolean = false
  private angleRad: number = 0
  private opacity: number = 1

  // ─── Built widgets ───────────────────────────────────────────────────────
  private built: boolean = false
  private pivotTransform: Transform | null = null
  private plate: RoundedRectangle | null = null
  private icon: ElementContent | null = null

  // What the widgets currently show, so render() writes only what changed.
  private appliedAngleRad: number = Number.NaN
  private appliedOpacity: number = Number.NaN

  onAwake(): void {
    // IK/UIKit are not ready in onAwake — build once in OnStart.
    this.createEvent("OnStartEvent").bind(() => this.build())
  }

  // ─── Public API ──────────────────────────────────────────────────────────

  /** Show the arrow at full opacity. */
  public show(): void {
    this.visible = true
    this.opacity = 1
    this.render()
  }

  /** In-plane direction, radians, counter-clockwise from +X as seen from the camera. */
  public setAngle(radians: number): void {
    if (!isFinite(radians)) return
    this.angleRad = radians
    this.render()
  }

  /** Fade factor, clamped to 0..1. Cheap enough to call every frame. */
  public setOpacity(alpha: number): void {
    if (!isFinite(alpha)) return
    const clamped = Math.min(1, Math.max(0, alpha))
    // Skip sub-threshold steps, but always let the exact end points (0 and 1) land.
    const atEndPoint = clamped === 0 || clamped === 1
    if (Math.abs(clamped - this.opacity) < OPACITY_EPSILON && !(atEndPoint && clamped !== this.opacity)) {
      return
    }
    this.opacity = clamped
    this.render()
  }

  public hide(): void {
    this.visible = false
    this.render()
  }

  public isVisible(): boolean {
    return this.visible
  }

  // ─── Build ───────────────────────────────────────────────────────────────

  private build(): void {
    if (this.built) return
    const root = this.sceneObject
    if (!root || isNull(root)) {
      print("[ThinkingGlassesOffscreenArrowUI] root SceneObject missing - not building.")
      return
    }

    // Loaded here (never at module top level) so a missing asset cannot take the component down at import.
    const arrowTexture = requireAsset("../Icons/arrow_forward.png") as Texture
    if (!arrowTexture) {
      print("[ThinkingGlassesOffscreenArrowUI] arrow_forward icon missing - not building.")
      return
    }

    // Depth by construction: one Canvas on the surface root, plate at z = 0, content on one +Z lift.
    new CanvasController(root).ensure(new vec2(SURFACE_SIZE_CM, SURFACE_SIZE_CM))

    const pivot = createChildSceneObjectWithParentLayer("Pivot", root)
    this.pivotTransform = pivot.getTransform()

    // Backing plate — created FIRST so the Canvas hierarchy paints the content after it.
    const plateObject = createChildSceneObjectWithParentLayer("Plate", pivot)
    const plate = makeCardRect(plateObject, SURFACE_SIZE_CM, SURFACE_SIZE_CM, {
      cornerRadius: PLATE_CORNER_RADIUS_CM,
      color: PLATE_FILL,
      border: true
    })
    plate.borderSize = PLATE_BORDER_SIZE_CM
    plate.borderColor = ACCENT_AMBER
    plate.initialize()
    this.plate = plate

    // The single content host, lifted once in +Z.
    const contentObject = createChildSceneObjectWithParentLayer("Content", pivot)
    contentObject.getTransform().setLocalPosition(new vec3(0, 0, PANEL_CONTENT_Z_LIFT))

    // Icon-only standalone ElementContent; it copies this host's layer onto what it creates.
    const icon = addContentToElement(contentObject, {
      leadingIcon: arrowTexture,
      sizeOverride: new vec2(SURFACE_SIZE_CM, SURFACE_SIZE_CM)
    })
    icon.leadingIconSize = ICON_SIZE_CM
    icon.paddingLeft = 0
    icon.paddingRight = 0
    icon.paddingTop = 0
    icon.paddingBottom = 0
    // Icon tint comes from the resolved content colors (ElementContent.applyResolvedColors), not from
    // textColorOverride. The theme fallback is a 0.85 grey; the manual palette's default icon tint is
    // pure white, which is the bright reading wanted on the additive display.
    icon.useThemeColors = false
    this.icon = icon

    this.built = true
    this.render()
  }

  // ─── Render (state -> widgets) ───────────────────────────────────────────

  private render(): void {
    if (!this.built) return

    if (this.pivotTransform && this.angleRad !== this.appliedAngleRad) {
      this.pivotTransform.setLocalRotation(quat.angleAxis(this.angleRad, vec3.forward()))
      this.appliedAngleRad = this.angleRad
    }

    if (this.opacity !== this.appliedOpacity) {
      if (this.icon && !isNull(this.icon)) this.icon.opacity = this.opacity
      if (this.plate && !isNull(this.plate)) this.plate.opacity = this.opacity
      this.appliedOpacity = this.opacity
    }

    // Visibility = one host toggle.
    const root = this.sceneObject
    if (root.enabled !== this.visible) root.enabled = this.visible
  }
}
