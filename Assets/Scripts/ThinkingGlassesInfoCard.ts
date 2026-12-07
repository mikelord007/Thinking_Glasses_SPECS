// ThinkingGlassesInfoCard.ts — a small world-space card built at runtime: a title with a
// close button, an optional picture (pinchable, reports where it was pinched), a few lines
// of text, an optional colour swatch, an optional text field (speech or keyboard) and a
// row of buttons.
//
// Used for everything that is "look at one thing and maybe act on it": an agent's card,
// the sampled-colour confirmation, a commit, an architecture link, the settings.
//
// Passive view: the owner pushes content in with show() and listens to onButton / onClose.
// The card never hides itself and holds no domain state. It is a plain class (not a
// @component): the owner creates it after OnStart and keeps the reference.
//
// Layout (cm), one Column hanging from the top of a fixed-size canvas; the plate is only
// as tall as the rows shown. Every text row wraps at one size (never shrinks): a long line
// takes up to `rowLines` lines and the card grows to fit them.

import {CanvasController} from "UIKit.lspkg/Scripts/Utility/CanvasController"
import {TextInputField} from "UIKit.lspkg/Scripts/Components/TextInputField/TextInputField"
import {Interactable} from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable"
import {
  Button,
  ElementContent,
  FlexAlign,
  FlexItem,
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

/** Rough wrapped line count of `text` in a box `widthCm` wide at an em size of `emCm`. */
export function estimateLines(text: string, widthCm: number, emCm: number): number {
  if (!text) return 1
  // Average advance of the system font, slightly generous so a line is never under-counted.
  const advance = (ch: string): number => {
    if (ch === " ") return 0.28
    if ("ilI.,:;'|!".indexOf(ch) >= 0) return 0.3
    if ("mwMW@%".indexOf(ch) >= 0) return 0.86
    if (ch >= "A" && ch <= "Z") return 0.66
    if (ch >= "0" && ch <= "9") return 0.58
    return 0.54
  }
  const words = text.split(" ")
  let lines = 1
  let x = 0
  const space = advance(" ") * emCm
  for (let i = 0; i < words.length; i++) {
    let w = 0
    for (let k = 0; k < words[i].length; k++) w += advance(words[i][k]) * emCm
    const need = x > 0 ? x + space + w : w
    if (need <= widthCm || x === 0) {
      x = need
      // A single word wider than the line breaks across lines.
      while (x > widthCm) {
        lines++
        x -= widthCm
      }
    } else {
      lines++
      x = w
    }
  }
  return lines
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
  /** Picture for the image cell (cards built with `image`); null keeps the placeholder. */
  image?: Texture | null
  /** Width / height of the picture; it is fitted inside the image cell. */
  imageAspect?: number
  /** Where the picture was last pinched (0..1, v up); draws a small ring there, or a box of
   *  w x h (fractions of the picture) when they are given. */
  marker?: {u: number; v: number; w?: number; h?: number} | null
  /** Hide the text field (cards built with `field`); it keeps its text. */
  fieldHidden?: boolean
}

export interface InfoCardOptions {
  width: number
  rows: number
  buttons: number
  viewDistanceCm?: number
  /** Adds an image cell of this height (cm) under the header. */
  image?: {height: number; pinchable?: boolean}
  /** Adds a one-line text field (microphone + keyboard) above the buttons. */
  field?: {placeholder: string}
  /** Most lines one text row wraps onto (default 3); longer text is cut at the last line. */
  rowLines?: number
  /**
   * Default true: the card is posed from the city and is drawn at
   * ThinkingGlassesInfoCard.cityUiScale (1 with the desk city, larger with the
   * floor city). Pass false for a card that is not anchored to the city
   * (e.g. a head-locked menu).
   */
  citySized?: boolean
}

/** Inset of everything from the card's sides, top and bottom edges. */
const PAD_X = 1.2
const PAD_TOP = 0.9
const PAD_BOTTOM = 1.3
const GAP = 0.3
const HEADER_H = 2.6
const CLOSE_SIZE = 2.6
const ROW_H = 1.5
/** Each further wrapped line of a row adds this much (Caption line pitch at reading distance). */
const LINE_H = 0.9
const SWATCH_H = 3.2
const BUTTON_H = 3.0
const FIELD_H = 3.0
const MARKER_SIZE = 1.1
const MARKER_EDGE = 0.14
const IMAGE_EMPTY = new vec4(0.03, 0.09, 0.2, 1)

const PLATE_FILL = new vec4(0.07, 0.19, 0.4, 0.9)
const PLATE_BORDER = new vec4(0.85, 0.94, 1.0, 0.75)
const TEXT_PRIMARY = new vec4(1, 1, 1, 1)
const TEXT_SECONDARY = new vec4(0.78, 0.87, 1.0, 1)
const ACCENT_AMBER = new vec4(1.0, 0.78, 0.35, 1)

export class ThinkingGlassesInfoCard {
  /** Size of every city-sized card, applied at its next setPose (Main sets it per city size). */
  static cityUiScale = 1

  onButton: ((id: string) => void) | null = null
  onClose: (() => void) | null = null
  /** The picture was pinched at (u, v), both 0..1, v up. */
  onImagePinched: ((u: number, v: number) => void) | null = null
  onFieldChanged: ((text: string) => void) | null = null

  readonly root: SceneObject
  private readonly name: string
  private readonly width: number
  private readonly inner: number
  private readonly maxRows: number
  private readonly rowLines: number
  private readonly rowEm: number
  private readonly maxButtons: number
  private readonly maxHeight: number
  private readonly viewDistance: number
  private readonly citySized: boolean

  private open = false
  private content: InfoContent = {title: "", rows: []}

  private column: FlexLayout | null = null
  private plateObject: SceneObject
  private plate: RoundedRectangle
  private titleText: Text
  private rowTexts: Text[] = []
  private rowObjects: SceneObject[] = []
  private rowShown: boolean[] = []
  private rowItems: FlexItem[] = []
  private rowHeights: number[] = []
  private swatchCell: SceneObject
  private swatchRect: RoundedRectangle
  private swatchShown = true
  private buttonRow: SceneObject
  private buttonRowShown = true
  private buttons: Button[] = []
  private buttonLabels: ElementContent[] = []
  private buttonIds: string[] = []
  private buttonShown: boolean[] = []
  private readonly imageH: number
  private imageObject: SceneObject | null = null
  private imageRect: RoundedRectangle | null = null
  private imageSize: vec2 = new vec2(1, 1)
  private shownImage: Texture | null = null
  private markerObject: SceneObject | null = null
  /** Four thin bars (left, right, top, bottom): a fill would hide what was marked. */
  private markerEdges: RoundedRectangle[] = []
  private markerSize: vec2 = new vec2(0, 0)
  private readonly hasField: boolean
  private field: TextInputField | null = null
  private fieldRow: SceneObject | null = null
  private fieldShown = true
  private fieldReady = false
  private fieldText = ""
  private listening = false

  constructor(parent: SceneObject, name: string, opts: InfoCardOptions) {
    this.imageH = opts.image ? opts.image.height : 0
    this.hasField = !!opts.field
    this.name = name
    this.width = opts.width
    this.inner = opts.width - PAD_X * 2
    this.maxRows = Math.max(1, opts.rows)
    this.rowLines = Math.max(1, opts.rowLines ?? 3)
    this.maxButtons = Math.max(0, opts.buttons)
    this.viewDistance = opts.viewDistanceCm ?? 80
    this.citySized = opts.citySized !== false
    this.rowEm = roleSize("Caption", this.viewDistance) / 43.886
    const tallRows: number[] = []
    for (let i = 0; i < this.maxRows; i++) tallRows.push(rowHeight(this.rowLines))
    this.maxHeight = this.heightFor(tallRows, true, this.maxButtons > 0, this.hasField)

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
      padY: PAD_TOP,
      justify: FlexJustify.Start,
      align: FlexAlign.Stretch
    })
    this.column = columnObject.getComponent(FlexLayout.getTypeName()) as FlexLayout
    this.column.paddingBottom = PAD_BOTTOM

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

    // Picture.
    if (opts.image) {
      const pinchable = opts.image.pinchable === true
      flexChild(columnObject, {w: this.inner, h: this.imageH}, (cell) => {
        cell.name = name + "ImageCell"
        const imageObject = obj(cell, name + "Image")
        const rect = makeCardRect(imageObject, this.inner, this.imageH, {color: IMAGE_EMPTY, border: true, cornerRadius: 0.4})
        rect.borderSize = 0.08
        rect.borderColor = PLATE_BORDER
        rect.initialize()
        this.imageObject = imageObject
        this.imageRect = rect
        this.imageSize = new vec2(this.inner, this.imageH)

        const marker = obj(imageObject, name + "Marker", new vec3(0, 0, 0.12))
        for (let e = 0; e < 4; e++) {
          const bar = makeCardRect(obj(marker, name + "MarkerEdge" + e), MARKER_EDGE, MARKER_EDGE, {color: ACCENT_AMBER, cornerRadius: 0})
          bar.initialize()
          this.markerEdges.push(bar)
        }
        marker.enabled = false
        this.markerObject = marker

        if (pinchable) {
          const collider = imageObject.createComponent("Physics.ColliderComponent") as ColliderComponent
          const box = Shape.createBoxShape()
          box.size = new vec3(this.inner, this.imageH, 0.4)
          collider.shape = box
          const interactable = imageObject.createComponent(Interactable.getTypeName()) as Interactable
          interactable.onTriggerEnd.add((e) => {
            if (!this.open || !this.onImagePinched) return
            const interactor: any = e && (e as any).interactor
            const hit: vec3 | null = interactor ? (interactor.targetHitPosition ?? (interactor.targetHitInfo ? interactor.targetHitInfo.hit.position : null)) : null
            if (!hit) return
            const local = imageObject.getTransform().getInvertedWorldTransform().multiplyPoint(hit)
            const u = local.x / this.imageSize.x + 0.5
            const v = local.y / this.imageSize.y + 0.5
            if (u < 0 || u > 1 || v < 0 || v > 1) return
            this.onImagePinched(u, v)
          })
        }
      })
    }

    // Text rows.
    for (let i = 0; i < this.maxRows; i++) {
      const t = dynamicText(columnObject, "", "Caption", this.inner, ROW_H, TEXT_PRIMARY)
      applyTextRole(t, "Caption", this.viewDistance)
      t.horizontalAlignment = HorizontalAlignment.Left
      // Wrap at one size; never shrink a long line into unreadable small print.
      t.horizontalOverflow = HorizontalOverflow.Wrap
      t.verticalOverflow = VerticalOverflow.Truncate
      t.getSceneObject().name = name + "Row" + i
      const item = t.getSceneObject().getComponent(FlexItem.getTypeName()) as FlexItem
      item.flexShrink = 0
      this.rowItems.push(item)
      this.rowHeights.push(ROW_H)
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

    // Text field: the user's own words, spoken (its microphone) or typed.
    if (opts.field) {
      const placeholder = opts.field.placeholder
      const fieldRow = flexRow(columnObject, this.inner, FIELD_H, {gap: GAP, justify: FlexJustify.Start, align: FlexAlign.Center})
      fieldRow.name = name + "FieldRow"
      this.fieldRow = fieldRow
      const fieldObject = obj(fieldRow, name + "Field")
      const field = fieldObject.createComponent(TextInputField.getTypeName()) as TextInputField
      field.actionSlot = "voiceInput"
      field.placeholderText = placeholder
      field.size = new vec3(this.inner, FIELD_H, 1)
      const fieldItem = fieldObject.createComponent(FlexItem.getTypeName()) as FlexItem
      fieldItem.overrideWidth = this.inner
      fieldItem.overrideHeight = FIELD_H
      const rowFlex = fieldRow.getComponent(FlexLayout.getTypeName()) as FlexLayout | null
      if (rowFlex) rowFlex.addItems([fieldItem])
      field.onInitialized.add(() => {
        field.size = new vec3(this.inner, FIELD_H, 1)
        field.onTextChanged.add((text) => this.handleFieldChanged(text))
        field.onVoiceFinalize.add((text) => this.handleFieldChanged(field.text || text))
        field.onVoiceStateChanged.add((on) => {
          this.listening = on
        })
        this.fieldReady = true
        if (this.fieldText && field.text !== this.fieldText) field.text = this.fieldText
      })
      field.initialize()
      this.field = field
    }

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

  /** What the field holds (trimmed, single spaces). */
  getFieldText(): string {
    const raw = this.field && this.fieldReady ? this.field.text || this.fieldText : this.fieldText
    return (raw || "").replace(/\s+/g, " ").trim()
  }

  setFieldText(text: string): void {
    this.fieldText = text
    if (this.field && this.fieldReady && this.field.text !== text) this.field.text = text
  }

  /** The field, for tests that speak into it (`simulateVoiceResult`). */
  getField(): TextInputField | null {
    return this.fieldReady ? this.field : null
  }

  isListening(): boolean {
    return this.listening
  }

  hasImage(): boolean {
    return this.shownImage !== null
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
    // City-sized cards grow with the floor city so they read from standing distance.
    const k = this.citySized ? ThinkingGlassesInfoCard.cityUiScale : 1
    transform.setWorldScale(new vec3(k, k, k))
    const center = bottomCenterWorld.add(rotation.multiplyVec3(vec3.up()).uniformScale((this.currentHeight() - this.maxHeight / 2) * k))
    transform.setWorldRotation(rotation)
    transform.setWorldPosition(center)
  }

  /** Pose in the parent's own frame (facing the parent's +Z): its bottom centre at `bottomCenterLocal`. */
  setLocalPose(bottomCenterLocal: vec3): void {
    if (isNull(this.root)) return
    const transform = this.root.getTransform()
    transform.setLocalRotation(quat.quatIdentity())
    transform.setLocalPosition(bottomCenterLocal.add(new vec3(0, this.currentHeight() - this.maxHeight / 2, 0)))
  }

  destroy(): void {
    if (!isNull(this.root)) this.root.destroy()
  }

  // ─── Private ──────────────────────────────────────────────────────────────

  private handleFieldChanged(text: string): void {
    this.fieldText = text || ""
    if (this.onFieldChanged) this.onFieldChanged(this.getFieldText())
  }

  private heightFor(rowHeights: number[], swatch: boolean, buttons: boolean, field: boolean): number {
    const image = this.imageH > 0
    const rows = rowHeights.length
    let rowsH = 0
    for (let i = 0; i < rows; i++) rowsH += rowHeights[i]
    const cells = 1 + rows + (swatch ? 1 : 0) + (buttons ? 1 : 0) + (image ? 1 : 0) + (field ? 1 : 0)
    return PAD_TOP + PAD_BOTTOM + HEADER_H + rowsH + (swatch ? SWATCH_H : 0) + (buttons ? BUTTON_H : 0) +
      (image ? this.imageH : 0) + (field ? FIELD_H : 0) + GAP * (cells - 1)
  }

  /** Fit the picture inside its cell and place the marker ring. */
  private renderImage(): void {
    const rect = this.imageRect
    if (!rect || !this.imageObject) return
    const c = this.content
    const aspect = c.imageAspect && c.imageAspect > 0 ? c.imageAspect : this.inner / this.imageH
    let w = this.inner
    let h = w / aspect
    if (h > this.imageH) {
      h = this.imageH
      w = h * aspect
    }
    if (Math.abs(w - this.imageSize.x) > 0.001 || Math.abs(h - this.imageSize.y) > 0.001) {
      this.imageSize = new vec2(w, h)
      rect.size = this.imageSize
      const collider = this.imageObject.getComponent("Physics.ColliderComponent") as ColliderComponent | null
      if (collider) {
        const box = Shape.createBoxShape()
        box.size = new vec3(w, h, 0.4)
        collider.shape = box
      }
    }
    const image = c.image ?? null
    if (image && image !== this.shownImage) {
      this.shownImage = image
      rect.backgroundColor = new vec4(1, 1, 1, 1)
      rect.texture = image
      rect.textureMode = "Stretch"
      rect.useTexture = true
    }
    if (this.markerObject) {
      const m = c.marker ?? null
      this.markerObject.enabled = m !== null
      if (m) {
        this.markerObject.getTransform().setLocalPosition(new vec3((m.u - 0.5) * w, (m.v - 0.5) * h, 0.12))
        const box = m.w !== undefined && m.h !== undefined
        const size = box ? new vec2(Math.max(0.4, m.w! * w), Math.max(0.4, m.h! * h)) : new vec2(MARKER_SIZE, MARKER_SIZE)
        if (this.markerEdges.length === 4 && (Math.abs(this.markerSize.x - size.x) > 0.001 || Math.abs(this.markerSize.y - size.y) > 0.001)) {
          this.markerSize = size
          const t = MARKER_EDGE
          const place = (i: number, x: number, y: number, bw: number, bh: number) => {
            this.markerEdges[i].size = new vec2(bw, bh)
            this.markerEdges[i].getSceneObject().getTransform().setLocalPosition(new vec3(x, y, 0))
          }
          place(0, -(size.x - t) / 2, 0, t, size.y)
          place(1, (size.x - t) / 2, 0, t, size.y)
          place(2, 0, (size.y - t) / 2, size.x, t)
          place(3, 0, -(size.y - t) / 2, size.x, t)
        }
      }
    }
  }

  /** Height (world cm) of the card as currently shown, with the city size's scale when city-sized. */
  getHeightCm(): number {
    return this.currentHeight() * (this.citySized ? ThinkingGlassesInfoCard.cityUiScale : 1)
  }

  private currentHeight(): number {
    const rows = Math.min(this.content.rows.length, this.maxRows)
    const buttons = Math.min((this.content.buttons ?? []).length, this.maxButtons) > 0
    return this.heightFor(this.rowHeights.slice(0, rows), !!this.content.swatch, buttons, this.hasField && this.content.fieldHidden !== true)
  }

  /**
   * Lines a row's text takes, capped at the card's row limit: measured from the laid-out text
   * (one highlight rect per visual line) when the text engine has laid it out, else estimated.
   */
  private linesFor(t: Text, text: string): number {
    let measured = 0
    try {
      const rects = text ? t.getHighlightRects(0, text.length) : []
      const ys: number[] = []
      for (let i = 0; i < rects.length; i++) {
        const y = rects[i].getCenter().y
        if (!ys.some((v) => Math.abs(v - y) < LINE_H * 0.3)) ys.push(y)
      }
      measured = ys.length
    } catch (e) {
      measured = 0
    }
    const lines = measured > 0 ? measured : estimateLines(text, this.inner, this.rowEm)
    return Math.min(this.rowLines, Math.max(1, lines))
  }

  /** Test surface: how many lines each shown row was given. */
  getRowLineCounts(): number[] {
    const out: number[] = []
    for (let i = 0; i < Math.min(this.content.rows.length, this.maxRows); i++) out.push(Math.round((this.rowHeights[i] - ROW_H) / LINE_H) + 1)
    return out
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
        // Lay the text out in the tallest box first so every line can be measured.
        const tall = rowHeight(this.rowLines)
        this.rowTexts[i].layoutRect = Rect.create(-this.inner / 2, this.inner / 2, -tall / 2, tall / 2)
        const h = rowHeight(this.linesFor(this.rowTexts[i], row.text))
        this.rowTexts[i].layoutRect = Rect.create(-this.inner / 2, this.inner / 2, -h / 2, h / 2)
        if (Math.abs(h - this.rowHeights[i]) > 0.001) {
          this.rowHeights[i] = h
          this.rowTexts[i].layoutRect = Rect.create(-this.inner / 2, this.inner / 2, -h / 2, h / 2)
          this.rowItems[i].overrideHeight = h
          layoutChanged = true
        }
      }
      if (this.rowShown[i] !== visible) {
        this.rowShown[i] = visible
        this.rowObjects[i].enabled = visible
        layoutChanged = true
      }
    }

    this.renderImage()

    const showSwatch = !!c.swatch
    if (c.swatch) this.swatchRect.backgroundColor = new vec4(c.swatch.x, c.swatch.y, c.swatch.z, 1)
    if (this.swatchShown !== showSwatch) {
      this.swatchShown = showSwatch
      this.swatchCell.enabled = showSwatch
      layoutChanged = true
    }

    const showField = this.hasField && c.fieldHidden !== true
    if (this.fieldRow && this.fieldShown !== showField) {
      this.fieldShown = showField
      this.fieldRow.enabled = showField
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

/** Height of a text row of `lines` lines. */
function rowHeight(lines: number): number {
  return ROW_H + (Math.max(1, lines) - 1) * LINE_H
}
