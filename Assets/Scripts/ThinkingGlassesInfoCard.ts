// ThinkingGlassesInfoCard.ts — a small world-space card built at runtime: a title with a
// close button, a few lines of text, an optional colour swatch and a row of buttons.
//
// Used for everything that is "look at one thing and maybe act on it": an agent's card,
// the sampled-colour confirmation, a commit, an architecture link, the settings.
//
// Passive view: the owner pushes content in with show() and listens to onButton / onClose.
// The card never hides itself and holds no domain state. It is a plain class (not a
// @component): the owner creates it after OnStart and keeps the reference.
//
// Layout (cm), one Column hanging from the top of a fixed-size canvas; the plate is only
// as tall as the rows shown.

import {CanvasController} from "UIKit.lspkg/Scripts/Utility/CanvasController"
import {
  Button,
  ElementContent,
  FlexAlign,
  FlexJustify,
  FlexLayout,
  RoundedRectangle,
  addButton,
  addIconButton,
  applyTextRole,
  contentHost,
  dynamicText,
  flexChild,
  flexColumn,
  flexRow,
  makeCardRect,
  obj,
  roleSize
} from "./UIKitHelpers"

export interface InfoRow {
  text: string
  /** Amber: the line that says what is happening now. */
  accent?: boolean
  /** Dimmer: secondary detail. */
  dim?: boolean
}

export interface InfoButton {
  id: string
  label: string
  /** Shown but not pinchable. */
  disabled?: boolean
}

export interface InfoContent {
  title: string
  rows: InfoRow[]
  buttons?: InfoButton[]
  /** RGB 0..1; shown as a wide swatch under the rows. */
  swatch?: vec3 | null
}

const PAD_X = 0.8
const PAD_Y = 0.6
const GAP = 0.3
const HEADER_H = 2.6
const CLOSE_SIZE = 2.6
const ROW_H = 1.5
const SWATCH_H = 3.2
const BUTTON_H = 3.0

const PLATE_FILL = new vec4(0.07, 0.19, 0.4, 0.9)
const PLATE_BORDER = new vec4(0.85, 0.94, 1.0, 0.75)
const TEXT_PRIMARY = new vec4(1, 1, 1, 1)
const TEXT_SECONDARY = new vec4(0.78, 0.87, 1.0, 1)
const ACCENT_AMBER = new vec4(1.0, 0.78, 0.35, 1)

export class ThinkingGlassesInfoCard {
  onButton: ((id: string) => void) | null = null
  onClose: (() => void) | null = null

  readonly root: SceneObject
  private readonly name: string
  private readonly width: number
  private readonly inner: number
  private readonly maxRows: number
  private readonly maxButtons: number
  private readonly maxHeight: number
  private readonly viewDistance: number

  private open = false
  private content: InfoContent = {title: "", rows: []}

  private column: FlexLayout | null = null
  private plateObject: SceneObject
  private plate: RoundedRectangle
  private titleText: Text
  private rowTexts: Text[] = []
  private rowObjects: SceneObject[] = []
  private rowShown: boolean[] = []
  private swatchCell: SceneObject
  private swatchRect: RoundedRectangle
  private swatchShown = true
  private buttonRow: SceneObject
  private buttonRowShown = true
  private buttons: Button[] = []
  private buttonLabels: ElementContent[] = []
  private buttonIds: string[] = []
  private buttonShown: boolean[] = []

  constructor(
    parent: SceneObject,
    name: string,
    opts: {width: number; rows: number; buttons: number; viewDistanceCm?: number}
  ) {
    this.name = name
    this.width = opts.width
    this.inner = opts.width - PAD_X * 2
    this.maxRows = Math.max(1, opts.rows)
    this.maxButtons = Math.max(0, opts.buttons)
    this.viewDistance = opts.viewDistanceCm ?? 80
    this.maxHeight = this.heightFor(this.maxRows, true, this.maxButtons > 0)

    const root = global.scene.createSceneObject(name)
    root.setParent(parent)
    root.layer = parent.layer
    this.root = root

    const closeIcon = requireAsset("../Icons/close_wght700.png") as Texture
    new CanvasController(root).ensure(new vec2(this.width, this.maxHeight))

    this.plateObject = obj(root, "Plate")
    this.plate = makeCardRect(this.plateObject, this.width, this.maxHeight, {color: PLATE_FILL, border: true, cornerRadius: 1.1})
    this.plate.borderSize = 0.1
    this.plate.borderColor = PLATE_BORDER
    this.plate.initialize()

    const host = contentHost(root)
    const columnObject = flexColumn(host, this.width, this.maxHeight, {
      gap: GAP,
      padX: PAD_X,
      padY: PAD_Y,
      justify: FlexJustify.Start,
      align: FlexAlign.Stretch
    })
    this.column = columnObject.getComponent(FlexLayout.getTypeName()) as FlexLayout

    // Header: title + close.
    const header = flexRow(columnObject, this.inner, HEADER_H, {gap: GAP, justify: FlexJustify.Start, align: FlexAlign.Center})
    const titleW = this.inner - CLOSE_SIZE - GAP
    this.titleText = dynamicText(header, "", "Body", titleW, HEADER_H, TEXT_PRIMARY)
    applyTextRole(this.titleText, "Body", this.viewDistance)
    this.titleText.horizontalAlignment = HorizontalAlignment.Left
    this.titleText.horizontalOverflow = HorizontalOverflow.Wrap
    this.titleText.verticalOverflow = VerticalOverflow.Shrink
    this.titleText.getSceneObject().name = name + "Title"
    const close = addIconButton(header, closeIcon, CLOSE_SIZE, () => {
      if (this.open && this.onClose) this.onClose()
    }, {variant: {shape: "Round", style: "Ghost"}})
    close.button.sceneObject.name = name + "Close"
    close.button.initialize()

    // Text rows.
    for (let i = 0; i < this.maxRows; i++) {
      const t = dynamicText(columnObject, "", "Caption", this.inner, ROW_H, TEXT_PRIMARY)
      applyTextRole(t, "Caption", this.viewDistance)
      t.horizontalAlignment = HorizontalAlignment.Left
      t.horizontalOverflow = HorizontalOverflow.Shrink
      t.getSceneObject().name = name + "Row" + i
      this.rowTexts.push(t)
      this.rowObjects.push(t.getSceneObject())
      this.rowShown.push(true)
    }

    // Swatch.
    let swatchRect: RoundedRectangle | null = null
    this.swatchCell = flexChild(columnObject, {w: this.inner, h: SWATCH_H}, (cell) => {
      cell.name = name + "Swatch"
      const rectObject = obj(cell, "Fill")
      swatchRect = makeCardRect(rectObject, this.inner, SWATCH_H, {color: new vec4(1, 1, 1, 1), border: true, cornerRadius: 0.6})
      swatchRect.borderSize = 0.1
      swatchRect.borderColor = PLATE_BORDER
      swatchRect.initialize()
    })
    this.swatchRect = swatchRect as unknown as RoundedRectangle

    // Buttons.
    this.buttonRow = flexRow(columnObject, this.inner, BUTTON_H, {gap: GAP, justify: FlexJustify.Start, align: FlexAlign.Center})
    this.buttonRow.name = name + "Buttons"
    const count = Math.max(1, this.maxButtons)
    const buttonW = (this.inner - GAP * (count - 1)) / count
    for (let i = 0; i < this.maxButtons; i++) {
      const index = i
      const made = addButton(this.buttonRow, "", buttonW, BUTTON_H, () => {
        const id = this.buttonIds[index]
        if (this.open && id && this.onButton) this.onButton(id)
      }, {role: "Button", variant: {shape: "Rectangle", style: "Secondary"}, padX: 0.4})
      made.button.sceneObject.name = name + "Button" + index
      made.content.textSize = roleSize("Button", this.viewDistance)
      made.content.useTextColorOverride = true
      made.content.textColorOverride = TEXT_PRIMARY
      made.button.initialize()
      this.buttons.push(made.button)
      this.buttonLabels.push(made.content)
      this.buttonIds.push("")
      this.buttonShown.push(true)
    }

    this.column.refreshChildren()
    this.inheritLayer(root, root.layer)
    root.enabled = false
  }

  // ─── Public API ───────────────────────────────────────────────────────────

  show(content: InfoContent): void {
    this.content = content
    this.open = true
    this.render()
  }

  hide(): void {
    if (!this.open) return
    this.open = false
    this.render()
  }

  isOpen(): boolean {
    return this.open
  }

  getTitle(): string {
    return this.content.title
  }

  getRowTexts(): string[] {
    return this.content.rows.slice(0, this.maxRows).map((r) => r.text)
  }

  getButtonIds(): string[] {
    return (this.content.buttons ?? []).slice(0, this.maxButtons).map((b) => b.id)
  }

  /** Bottom edge centre at `bottomCenterWorld`, front face toward `lookAtWorld`. */
  setPose(bottomCenterWorld: vec3, lookAtWorld: vec3): void {
    if (isNull(this.root)) return
    const transform = this.root.getTransform()
    let rotation = transform.getWorldRotation()
    const toViewer = lookAtWorld.sub(bottomCenterWorld)
    if (toViewer.length > 0.0001) {
      const dir = toViewer.normalize()
      const up = Math.abs(dir.dot(vec3.up())) > 0.999 ? vec3.forward() : vec3.up()
      rotation = quat.lookAt(dir, up)
    }
    const center = bottomCenterWorld.add(rotation.multiplyVec3(vec3.up()).uniformScale(this.currentHeight() - this.maxHeight / 2))
    transform.setWorldRotation(rotation)
    transform.setWorldPosition(center)
  }

  destroy(): void {
    if (!isNull(this.root)) this.root.destroy()
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private heightFor(rows: number, swatch: boolean, buttons: boolean): number {
    const cells = 1 + rows + (swatch ? 1 : 0) + (buttons ? 1 : 0)
    return PAD_Y * 2 + HEADER_H + rows * ROW_H + (swatch ? SWATCH_H : 0) + (buttons ? BUTTON_H : 0) + GAP * (cells - 1)
  }

  private currentHeight(): number {
    const rows = Math.min(this.content.rows.length, this.maxRows)
    const buttons = Math.min((this.content.buttons ?? []).length, this.maxButtons) > 0
    return this.heightFor(rows, !!this.content.swatch, buttons)
  }

  private inheritLayer(parent: SceneObject, layer: LayerSet): void {
    const count = parent.getChildrenCount()
    for (let i = 0; i < count; i++) {
      const child = parent.getChild(i)
      child.layer = layer
      this.inheritLayer(child, layer)
    }
  }

  private render(): void {
    if (isNull(this.root)) return
    const c = this.content
    let layoutChanged = false

    this.titleText.text = c.title
    for (let i = 0; i < this.maxRows; i++) {
      const row = i < c.rows.length ? c.rows[i] : null
      const visible = row !== null
      if (row) {
        this.rowTexts[i].text = row.text
        this.rowTexts[i].textFill.color = row.accent ? ACCENT_AMBER : row.dim ? TEXT_SECONDARY : TEXT_PRIMARY
      }
      if (this.rowShown[i] !== visible) {
        this.rowShown[i] = visible
        this.rowObjects[i].enabled = visible
        layoutChanged = true
      }
    }

    const showSwatch = !!c.swatch
    if (c.swatch) this.swatchRect.backgroundColor = new vec4(c.swatch.x, c.swatch.y, c.swatch.z, 1)
    if (this.swatchShown !== showSwatch) {
      this.swatchShown = showSwatch
      this.swatchCell.enabled = showSwatch
      layoutChanged = true
    }

    const buttons = (c.buttons ?? []).slice(0, this.maxButtons)
    for (let i = 0; i < this.maxButtons; i++) {
      const b = i < buttons.length ? buttons[i] : null
      const visible = b !== null
      this.buttonIds[i] = b ? b.id : ""
      if (b) {
        this.buttonLabels[i].text = b.label
        this.buttons[i].inactive = b.disabled === true
      }
      if (this.buttonShown[i] !== visible) {
        this.buttonShown[i] = visible
        this.buttons[i].sceneObject.enabled = visible
      }
    }
    const showButtons = buttons.length > 0
    if (this.buttonRowShown !== showButtons) {
      this.buttonRowShown = showButtons
      this.buttonRow.enabled = showButtons
      layoutChanged = true
    }

    if (layoutChanged && this.column) this.column.refreshChildren()

    const height = this.currentHeight()
    this.plate.size = new vec2(this.width, height)
    this.plateObject.getTransform().setLocalPosition(new vec3(0, (this.maxHeight - height) / 2, 0))

    if (this.root.enabled !== this.open) this.root.enabled = this.open
  }
}
