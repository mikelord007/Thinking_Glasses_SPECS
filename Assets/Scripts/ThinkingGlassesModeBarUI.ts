// ThinkingGlassesModeBarUI.ts — the always-visible mode bar of the "Thinking Glasses" Lens.
//
// Passive view. Sits on the authored root "ModeBarRoot" (world-space, pitched back at the front
// edge of the desk city, ~78 cm from the eye). Renders what is pushed (mode label, active mode)
// and reports intent (Start Replay / Go Live). Holds no domain state.
//
// Surface: one 32 x 6 cm plate, one Row:
//   [ mode label 10 cm ] 0.75 [ Start Replay 9.25 ] 0.75 [ Go Live 9.25 ]   (1 cm padding all round)
// Each button cell is a 9.25 x 4 cm column: the UIKit Button (3.45 cm tall) over a thin amber
// indicator strip that is enabled only under the active mode's button. Both buttons stay
// pinchable in every mode.

import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"
import {CanvasController} from "UIKit.lspkg/Scripts/Utility/CanvasController"
import {createChildSceneObjectWithParentLayer} from "UIKit.lspkg/Scripts/Utility/SceneUtilities"
import {
  Button,
  ElementContent,
  FlexAlign,
  FlexJustify,
  addButton,
  applyTextRole,
  contentHost,
  dynamicText,
  flexChild,
  flexColumn,
  flexRow,
  makeCardRect,
  roleSize
} from "./UIKitHelpers"

// ─── Shared visual language (same values in every Thinking Glasses UI module) ───
const PLATE_FILL = new vec4(0.07, 0.19, 0.4, 0.88)
const PLATE_BORDER = new vec4(0.85, 0.94, 1.0, 0.75)
const TEXT_PRIMARY = new vec4(1, 1, 1, 1)
const TEXT_SECONDARY = new vec4(0.86, 0.93, 1.0, 1)
const ACCENT_AMBER = new vec4(1.0, 0.78, 0.35, 1)
const MINT = new vec4(0.62, 1.0, 0.8, 1)
const CORAL = new vec4(1.0, 0.62, 0.55, 1)

// ─── Geometry (cm) ───
const PLATE_W = 32
const PLATE_H = 6
const PAD = 1
const GAP = 0.75
const INNER_H = PLATE_H - 2 * PAD // 4
const LABEL_W = 10
const BUTTON_W = 9.25 // 2*1 + 10 + 0.75 + 9.25 + 0.75 + 9.25 = 32
const INDICATOR_H = 0.35
const INDICATOR_GAP = 0.2
const BUTTON_H = INNER_H - INDICATOR_H - INDICATOR_GAP // 3.45 (>= 3 cm pinch minimum)
const ICON_SIZE = 1.2

// ─── Typography (role + viewing distance, never raw numbers) ───
const LABEL_DISTANCE_CM = 80 // Callout @ 80 -> em ~0.65 cm; "Live: disconnected" ~6.5 cm in a 10 cm cell
const BUTTON_DISTANCE_CM = 75 // Button @ 75 -> em ~0.61 cm; "Start Replay" + icon ~6.5 cm in 9.25 cm

type Mode = "replay" | "live"

@component
export class ThinkingGlassesModeBarUI extends BaseScriptComponent {
  // ─── Events ───
  private readonly startReplayEvent = new Event<void>()
  public readonly onStartReplay: PublicApi<void> = this.startReplayEvent.publicApi()
  private readonly goLiveEvent = new Event<void>()
  public readonly onGoLive: PublicApi<void> = this.goLiveEvent.publicApi()

  // ─── Pushed state (plain fields; getters never read widgets) ───
  private modeLabel: string = "Replay"
  private activeMode: Mode = "replay"

  // ─── Widgets ───
  private built: boolean = false
  private labelText: Text | null = null
  private replayContent: ElementContent | null = null
  private liveContent: ElementContent | null = null
  private replayIndicator: SceneObject | null = null
  private liveIndicator: SceneObject | null = null

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => this.build())
  }

  // ─── Public API ───

  public setModeLabel(text: string): void {
    this.modeLabel = text === undefined || text === null ? "" : String(text)
    this.render()
  }

  public getModeLabelText(): string {
    return this.modeLabel
  }

  public setActiveMode(mode: "replay" | "live"): void {
    this.activeMode = mode === "live" ? "live" : "replay"
    this.render()
  }

  // ─── Build (once, OnStart) ───

  private build(): void {
    if (this.built) return
    const root = this.sceneObject
    if (!root || isNull(root)) {
      print("[ThinkingGlassesModeBarUI] root SceneObject missing; mode bar not built.")
      return
    }

    // Icons — resolved inside build only (never at module top level).
    const replayIcon = requireAsset("../Icons/replay.png") as Texture
    const sensorsIcon = requireAsset("../Icons/sensors.png") as Texture

    // Depth by construction: Canvas on the root, plate first at z = 0, one lifted content host after it.
    new CanvasController(root).ensure(new vec2(PLATE_W, PLATE_H))

    const plateObject = createChildSceneObjectWithParentLayer("Plate", root)
    const plate = makeCardRect(plateObject, PLATE_W, PLATE_H, {
      color: PLATE_FILL,
      border: true,
      cornerRadius: 1.2
    })
    plate.borderColor = PLATE_BORDER
    plate.initialize()

    const content = contentHost(root)
    const row = flexRow(content, PLATE_W, PLATE_H, {
      gap: GAP,
      padX: PAD,
      padY: PAD,
      justify: FlexJustify.Start,
      align: FlexAlign.Center
    })

    // Mode label — raw dynamic Text (live string + explicit color), left aligned.
    const label = dynamicText(row, this.modeLabel, "Callout", LABEL_W, INNER_H, TEXT_PRIMARY)
    applyTextRole(label, "Callout", LABEL_DISTANCE_CM)
    label.horizontalAlignment = HorizontalAlignment.Left
    label.verticalAlignment = VerticalAlignment.Center
    label.horizontalOverflow = HorizontalOverflow.Shrink // never clip; shrinks only if a string outgrows the cell
    label.getSceneObject().name = "ModeLabel"
    this.labelText = label

    const replay = this.buildModeButton(row, "Start Replay", "StartReplayButton", replayIcon, () =>
      this.startReplayEvent.invoke()
    )
    this.replayContent = replay.content
    this.replayIndicator = replay.indicator

    const live = this.buildModeButton(row, "Go Live", "GoLiveButton", sensorsIcon, () => this.goLiveEvent.invoke())
    this.liveContent = live.content
    this.liveIndicator = live.indicator

    this.built = true
    this.render()
  }

  /** One 9.25 x 4 cm column cell: UIKit Button on top, thin active-mode indicator strip below. */
  private buildModeButton(
    row: SceneObject,
    labelValue: string,
    objectName: string,
    icon: Texture,
    onClick: () => void
  ): {button: Button; content: ElementContent; indicator: SceneObject} {
    const cell = flexColumn(row, BUTTON_W, INNER_H, {
      gap: INDICATOR_GAP,
      justify: FlexJustify.Start,
      align: FlexAlign.Center
    })
    cell.name = objectName + "Cell"

    const made = addButton(cell, labelValue, BUTTON_W, BUTTON_H, onClick, {
      role: "Button",
      variant: {shape: "Rectangle", style: "Secondary"},
      leadingIcon: icon,
      align: "center"
    })
    made.button.sceneObject.name = objectName // test contract
    made.content.textSize = roleSize("Button", BUTTON_DISTANCE_CM)
    made.content.leadingIconSize = ICON_SIZE
    made.content.textColorOverride = ACCENT_AMBER
    made.button.initialize() // same-frame init (idempotent); onTriggerUp already wired by addButton

    let indicator: SceneObject | null = null
    flexChild(cell, {w: BUTTON_W, h: INDICATOR_H}, (slot) => {
      slot.name = "IndicatorSlot"
      // The indicator is a CHILD of the laid-out slot, so toggling it never reflows the column.
      const host = createChildSceneObjectWithParentLayer("ActiveIndicator", slot)
      const strip = makeCardRect(host, BUTTON_W, INDICATOR_H, {
        color: ACCENT_AMBER,
        border: false,
        cornerRadius: INDICATOR_H / 2
      })
      strip.initialize()
      indicator = host
    })

    return {button: made.button, content: made.content, indicator: indicator as unknown as SceneObject}
  }

  // ─── Render (state -> widgets) ───

  private render(): void {
    if (!this.built) return

    const label = this.labelText
    if (label && !isNull(label)) {
      label.text = this.modeLabel
      label.textFill.color = this.labelColorFor(this.modeLabel)
    }

    const replayActive = this.activeMode === "replay"
    this.applyActive(this.replayContent, this.replayIndicator, replayActive)
    this.applyActive(this.liveContent, this.liveIndicator, !replayActive)
  }

  /** Visual emphasis only — never touches Button.inactive or toggle state. */
  private applyActive(content: ElementContent | null, indicator: SceneObject | null, active: boolean): void {
    if (indicator && !isNull(indicator)) indicator.enabled = active
    if (content && !isNull(content)) {
      content.useTextColorOverride = true
      content.textColorOverride = active ? ACCENT_AMBER : TEXT_PRIMARY
    }
  }

  private labelColorFor(text: string): vec4 {
    const lower = text.toLowerCase()
    if (lower.indexOf("disconnected") >= 0) return CORAL
    if (text === "Live") return MINT
    if (lower.indexOf("connecting") >= 0) return TEXT_SECONDARY
    return TEXT_PRIMARY
  }
}
