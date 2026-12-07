// ThinkingGlassesLabelsUI.ts — passive world-space label surfaces for "Thinking Glasses".
//
// ONE component (attached to "BuildingLabel0") that owns FIVE authored scene-root surfaces:
//   BuildingLabel0 / BuildingLabel1 / BuildingLabel2  — 6 x 1.6 cm name plates over the buildings
//   InteriorTagRoot                                   — 14 x 7 cm module/file tag (starts hidden)
//   StandInLabelRoot                                  — 22 x 2.5 cm dim caption (always visible)
//
// Passive view: public setters write plain fields and call render(); render() is a no-op until
// build() has run in OnStartEvent. No buttons, no pinch targets, no events, no UpdateEvent.
// Roots are never created here: a root that cannot be resolved is logged once and its surface
// is skipped (fail closed per surface).

import {CanvasController} from "UIKit.lspkg/Scripts/Utility/CanvasController"
import {Interactable} from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable"
import {
  FlexAlign,
  FlexJustify,
  RoundedRectangle,
  TextRole,
  applyTextRole,
  contentHost,
  dynamicText,
  flexColumn,
  makeCardRect,
  obj
} from "./UIKitHelpers"

// ─── Shared visual language (same values in every module) ───────────────────
const PLATE_FILL = new vec4(0.07, 0.19, 0.4, 0.88)
const PLATE_BORDER = new vec4(0.85, 0.94, 1.0, 0.75)
const TEXT_PRIMARY = new vec4(1, 1, 1, 1)
const TEXT_SECONDARY = new vec4(0.86, 0.93, 1.0, 1)
const ACCENT_AMBER = new vec4(1.0, 0.78, 0.35, 1)
// Stand-in caption is deliberately dimmer than the other plates.
const STANDIN_FILL = new vec4(0.07, 0.19, 0.4, 0.7)
const STANDIN_BORDER = new vec4(0.85, 0.94, 1.0, 0.4)

// ─── Geometry (cm) ──────────────────────────────────────────────────────────
const LABEL_W = 6
const LABEL_H = 1.6
const LABEL_RADIUS = 0.5

const TAG_W = 14
const TAG_H = 7
const TAG_RADIUS = 0.8
const TAG_PAD_X = 0.6
const TAG_PAD_Y = 0.5
const TAG_GAP = 0.12
const TAG_TITLE_H = 1.3
const TAG_ROW_H = 1.0
const TAG_ROW_COUNT = 4
// 2*0.5 + 1.3 + 4*1.0 + 4*0.12 = 6.78 cm <= 7 cm plate.

// District name plates float above each block's skyline (created at runtime, pooled).
const DISTRICT_W = 6.4
const DISTRICT_H = 1.3
const DISTRICT_RADIUS = 0.45
const DISTRICT_ROLE: TextRole = "Subheadline" // 41 * 90/110 = 33.5 -> em ~0.76 cm
const DISTRICT_DIST = 90
const DISTRICT_MAX_CHARS = 14
const DISTRICT_FILL = new vec4(0.07, 0.19, 0.4, 0.78)

const STANDIN_W = 22
const STANDIN_H = 2.5
const STANDIN_RADIUS = 0.6

// ─── Typography: role + focal distance, never a raw number (em cm = size / 43.886) ──
const LABEL_ROLE: TextRole = "Subheadline" // 41 @110 -> em ~0.93 cm
const LABEL_DIST = 110
const TAG_TITLE_ROLE: TextRole = "Body" // 39 * 93/110 = 33.0 -> em ~0.75 cm
const TAG_TITLE_DIST = 93
const TAG_ROW_ROLE: TextRole = "Body" // 39 * 74/110 = 26.2 -> em ~0.60 cm
const TAG_ROW_DIST = 74
const STANDIN_ROLE: TextRole = "Body" // 39 * 87/110 = 30.8 -> em ~0.70 cm
const STANDIN_DIST = 87

// ─── Copy budgets ───────────────────────────────────────────────────────────
const LABEL_MAX_CHARS = 12 // fits 6 cm at em ~0.93; longer names end in "..."
const FILE_MAX_CHARS = 26 // longer file names are cut from the LEFT so the name end stays visible
const TAG_TITLE_MAX_CHARS = 30
const EDITING_PREFIX = "editing: "
const DEFAULT_STANDIN_TEXT = "Stand-in: virtual desk and laptop"
const LOG = "[ThinkingGlassesLabelsUI]"

@component
export class ThinkingGlassesLabelsUI extends BaseScriptComponent {
  @input
  @allowUndefined
  buildingLabel0Root: SceneObject

  @input
  @allowUndefined
  buildingLabel1Root: SceneObject

  @input
  @allowUndefined
  buildingLabel2Root: SceneObject

  @input
  @allowUndefined
  interiorTagRoot: SceneObject

  @input
  @allowUndefined
  standInLabelRoot: SceneObject

  @input
  standInText: string = DEFAULT_STANDIN_TEXT

  // ─── State (source of truth; getters read these, never the widgets) ───────
  private built: boolean = false
  // The three authored facade plates are legacy: districts carry floating plates now.
  private labelNames: string[] = ["", "", ""]

  private tagVisible: boolean = false
  private tagSlot: number = -1
  private tagModule: string = ""
  private tagFiles: string[] = []
  private tagActiveFile: string = ""

  private tagCustomRows: {text: string; accent: boolean}[] | null = null
  private districtItems: {id: string; name: string; world: vec3}[] = []
  private districtHidden: boolean = false
  private districtLookAt: vec3 = vec3.zero()
  private districtPool: {root: SceneObject; text: Text; id: string}[] = []
  /** A district's name plate was pinched: it floats above the skyline, so it is never hidden behind a nearer block. */
  public onDistrictLabelPinched: ((districtId: string) => void) | null = null

  private tagPoseSet: boolean = false
  private tagCenter: vec3 = vec3.zero()
  private tagLookAt: vec3 = vec3.zero()
  private uiScale: number = 1

  // ─── Widgets ──────────────────────────────────────────────────────────────
  private labelPanels: (SceneObject | null)[] = [null, null, null]
  private labelTexts: (Text | null)[] = [null, null, null]
  private tagRoot: SceneObject | null = null
  private tagTitle: Text | null = null
  private tagRows: Text[] = []
  private standInTextComp: Text | null = null
  // Held so the canvases stay managed for the lifetime of the component.
  private canvases: CanvasController[] = []

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => this.build())
  }

  // ─── Public API ───────────────────────────────────────────────────────────

  /** slot 0..2; null or '' hides that label; out-of-range slot ignored. */
  public setBuildingLabel(slot: number, name: string | null): void {
    if (!this.isValidSlot(slot)) return
    this.labelNames[slot] = name === null || name === undefined ? "" : String(name)
    this.render()
  }

  public showInteriorTag(data: {slot: number; module: string; files: string[]; activeFile: string | null}): void {
    if (!data) return
    this.tagSlot = typeof data.slot === "number" ? data.slot : -1
    this.tagModule = data.module ? String(data.module) : ""
    const files: string[] = []
    if (data.files) {
      for (let i = 0; i < data.files.length; i++) {
        const f = data.files[i]
        if (f !== null && f !== undefined && String(f).length > 0) files.push(String(f))
      }
    }
    this.tagFiles = files
    this.tagActiveFile = data.activeFile ? String(data.activeFile) : ""
    this.tagCustomRows = null
    this.tagVisible = true
    this.render()
  }

  /** The same tag surface with free rows (up to four): the open district and the file pointed at. */
  public showFileTag(data: {title: string; rows: {text: string; accent: boolean}[]; activeFile: string}): void {
    if (!data) return
    this.tagModule = data.title ? String(data.title) : ""
    this.tagCustomRows = data.rows ? data.rows.slice(0, TAG_ROW_COUNT) : []
    this.tagActiveFile = data.activeFile ? String(data.activeFile) : ""
    this.tagFiles = []
    this.tagVisible = true
    this.render()
  }

  /**
   * One name plate per item at its world position, turned to face lookAtWorld.
   * Plates are pooled; items beyond the list are hidden. Safe before build.
   */
  public setDistrictLabels(items: {id: string; name: string; world: vec3}[], lookAtWorld: vec3): void {
    this.districtItems = items ? items.slice(0) : []
    if (lookAtWorld) this.districtLookAt = new vec3(lookAtWorld.x, lookAtWorld.y, lookAtWorld.z)
    this.renderDistrictLabels()
  }

  /** Hide or show every district name plate (they keep their places). */
  public setDistrictLabelsHidden(hidden: boolean): void {
    this.districtHidden = hidden
    this.renderDistrictLabels()
  }

  /** Test getter: the names currently shown on district plates. */
  public getDistrictLabelTexts(): string[] {
    const out: string[] = []
    for (let i = 0; i < this.districtItems.length; i++) out.push(this.districtItems[i].name)
    return out
  }

  /** Root world position = centerWorld; front (+Z) faces lookAtWorld, yaw only. Safe while hidden / before build. */
  public setInteriorTagPose(centerWorld: vec3, lookAtWorld: vec3): void {
    if (!centerWorld || !lookAtWorld) return
    this.tagCenter = new vec3(centerWorld.x, centerWorld.y, centerWorld.z)
    this.tagLookAt = new vec3(lookAtWorld.x, lookAtWorld.y, lookAtWorld.z)
    this.tagPoseSet = true
    this.applyTagPose()
  }

  /**
   * Size of the district name plates and the interior tag (1 = as designed for
   * the desk city; larger for the floor city, read from ~2 m). Applied now and at
   * every later pose.
   */
  public setUiScale(scale: number): void {
    this.uiScale = scale > 0 ? scale : 1
    this.renderDistrictLabels()
    this.applyTagPose()
  }

  public getUiScale(): number {
    return this.uiScale
  }

  public hideInteriorTag(): void {
    this.tagVisible = false
    this.render()
  }

  public isInteriorTagVisible(): boolean {
    return this.tagVisible
  }

  /** Test getter: the name pushed for a slot ('' when hidden or out of range). */
  public getBuildingLabelText(slot: number): string {
    if (!this.isValidSlot(slot)) return ""
    return this.labelNames[slot]
  }

  /** Test getter: the active file last pushed ('' when none). */
  public getInteriorTagActiveFile(): string {
    return this.tagActiveFile
  }

  // ─── Build (once, OnStartEvent) ───────────────────────────────────────────

  private build(): void {
    if (this.built) return

    const labelInputs = [this.buildingLabel0Root, this.buildingLabel1Root, this.buildingLabel2Root]
    for (let i = 0; i < 3; i++) {
      const root = this.resolveRoot(labelInputs[i], "BuildingLabel" + i)
      if (root) this.buildBuildingLabel(i, root)
    }

    const tagRoot = this.resolveRoot(this.interiorTagRoot, "InteriorTagRoot")
    if (tagRoot) this.buildInteriorTag(tagRoot)

    const standInRoot = this.resolveRoot(this.standInLabelRoot, "StandInLabelRoot")
    // The "Stand-in: virtual desk and laptop" caption is gone: the desk and laptop show uncaptioned.
    if (standInRoot) standInRoot.enabled = false

    this.built = true
    this.applyTagPose()
    this.render()
    this.renderDistrictLabels()
  }

  private renderDistrictLabels(): void {
    if (!this.built) return
    while (this.districtPool.length < this.districtItems.length) {
      const root = global.scene.createSceneObject("DistrictLabel" + this.districtPool.length)
      root.layer = this.getSceneObject().layer
      this.canvases.push(this.ensureCanvas(root, DISTRICT_W, DISTRICT_H))
      this.makePlate(root, DISTRICT_W, DISTRICT_H, DISTRICT_RADIUS, DISTRICT_FILL, PLATE_BORDER)
      const content = contentHost(root)
      const col = flexColumn(content, DISTRICT_W, DISTRICT_H, {justify: FlexJustify.Center, align: FlexAlign.Center})
      const t = dynamicText(col, "", DISTRICT_ROLE, DISTRICT_W, DISTRICT_H, TEXT_PRIMARY)
      applyTextRole(t, DISTRICT_ROLE, DISTRICT_DIST)
      // The plate is a pinch target too (a little taller than it looks).
      const slot = {root: root, text: t, id: ""}
      const collider = root.createComponent("Physics.ColliderComponent") as ColliderComponent
      const box = Shape.createBoxShape()
      box.size = new vec3(DISTRICT_W, DISTRICT_H + 0.7, 0.5)
      collider.shape = box
      const interactable = root.createComponent(Interactable.getTypeName()) as Interactable
      interactable.onTriggerEnd.add(() => {
        if (slot.id && this.onDistrictLabelPinched) this.onDistrictLabelPinched(slot.id)
      })
      this.districtPool.push(slot)
    }
    for (let i = 0; i < this.districtPool.length; i++) {
      const slot = this.districtPool[i]
      if (isNull(slot.root)) continue
      const item = i < this.districtItems.length && !this.districtHidden ? this.districtItems[i] : null
      if (!item) {
        slot.id = ""
        if (slot.root.enabled) slot.root.enabled = false
        continue
      }
      slot.id = item.id
      slot.text.text = item.name.indexOf("/") >= 0 ? this.truncateLeft(item.name, DISTRICT_MAX_CHARS) : this.truncateRight(item.name, DISTRICT_MAX_CHARS)
      const tr = slot.root.getTransform()
      tr.setWorldScale(new vec3(this.uiScale, this.uiScale, this.uiScale))
      tr.setWorldPosition(item.world)
      // Face the viewer fully (pitch too): seen from a seat the plates are looked down on.
      const dir = this.districtLookAt.sub(item.world)
      if (dir.length > 0.0001) tr.setWorldRotation(quat.lookAt(dir.normalize(), vec3.up()))
      if (!slot.root.enabled) slot.root.enabled = true
    }
  }

  private buildBuildingLabel(slot: number, root: SceneObject): void {
    this.canvases.push(this.ensureCanvas(root, LABEL_W, LABEL_H))
    // Everything lives under this child host; hiding a label toggles IT, never the root
    // (this script component sits on BuildingLabel0).
    const panel = obj(root, "LabelPanel")
    this.makePlate(panel, LABEL_W, LABEL_H, LABEL_RADIUS, PLATE_FILL, PLATE_BORDER)
    const content = contentHost(panel)
    const col = flexColumn(content, LABEL_W, LABEL_H, {justify: FlexJustify.Center, align: FlexAlign.Center})
    const t = dynamicText(col, "", LABEL_ROLE, LABEL_W, LABEL_H, TEXT_PRIMARY)
    applyTextRole(t, LABEL_ROLE, LABEL_DIST)
    this.labelPanels[slot] = panel
    this.labelTexts[slot] = t
  }

  private buildInteriorTag(root: SceneObject): void {
    this.canvases.push(this.ensureCanvas(root, TAG_W, TAG_H))
    this.makePlate(root, TAG_W, TAG_H, TAG_RADIUS, PLATE_FILL, PLATE_BORDER)
    const content = contentHost(root)
    const innerW = TAG_W - 2 * TAG_PAD_X
    const col = flexColumn(content, TAG_W, TAG_H, {
      gap: TAG_GAP,
      padX: TAG_PAD_X,
      padY: TAG_PAD_Y,
      justify: FlexJustify.Start,
      align: FlexAlign.Start
    })

    const title = dynamicText(col, "", TAG_TITLE_ROLE, innerW, TAG_TITLE_H, TEXT_PRIMARY)
    applyTextRole(title, TAG_TITLE_ROLE, TAG_TITLE_DIST)
    title.horizontalAlignment = HorizontalAlignment.Left
    this.tagTitle = title

    // The four file rows are created once and keep their slots; unused rows show empty text.
    for (let i = 0; i < TAG_ROW_COUNT; i++) {
      const row = dynamicText(col, "", TAG_ROW_ROLE, innerW, TAG_ROW_H, TEXT_SECONDARY)
      applyTextRole(row, TAG_ROW_ROLE, TAG_ROW_DIST)
      row.horizontalAlignment = HorizontalAlignment.Left
      this.tagRows.push(row)
    }
    this.tagRoot = root
  }

  private buildStandIn(root: SceneObject): void {
    this.canvases.push(this.ensureCanvas(root, STANDIN_W, STANDIN_H))
    this.makePlate(root, STANDIN_W, STANDIN_H, STANDIN_RADIUS, STANDIN_FILL, STANDIN_BORDER)
    const content = contentHost(root)
    const col = flexColumn(content, STANDIN_W, STANDIN_H, {justify: FlexJustify.Center, align: FlexAlign.Center})
    const t = dynamicText(col, "", STANDIN_ROLE, STANDIN_W - 1, STANDIN_H, TEXT_SECONDARY)
    applyTextRole(t, STANDIN_ROLE, STANDIN_DIST)
    this.standInTextComp = t
  }

  private ensureCanvas(root: SceneObject, w: number, h: number): CanvasController {
    const canvas = new CanvasController(root)
    canvas.ensure(new vec2(w, h))
    return canvas
  }

  /** Backing plate on a "Plate" child at z = 0, created BEFORE the content host. */
  private makePlate(
    host: SceneObject,
    w: number,
    h: number,
    radius: number,
    fill: vec4,
    borderColor: vec4
  ): RoundedRectangle {
    const plateObj = obj(host, "Plate")
    const plate = makeCardRect(plateObj, w, h, {color: fill, border: true, cornerRadius: radius})
    plate.borderColor = borderColor
    plate.initialize()
    return plate
  }

  // ─── Render (state -> widgets) ────────────────────────────────────────────

  private render(): void {
    if (!this.built) return

    for (let i = 0; i < 3; i++) {
      const panel = this.labelPanels[i]
      const t = this.labelTexts[i]
      if (!panel || !t) continue
      const name = this.labelNames[i]
      const visible = name.length > 0
      if (visible) t.text = this.truncateRight(name, LABEL_MAX_CHARS)
      if (panel.enabled !== visible) panel.enabled = visible
    }

    if (this.standInTextComp) {
      const s = this.standInText && this.standInText.length > 0 ? this.standInText : DEFAULT_STANDIN_TEXT
      this.standInTextComp.text = s
    }

    if (this.tagRoot) {
      if (this.tagTitle) this.tagTitle.text = this.truncateRight(this.tagModule, TAG_TITLE_MAX_CHARS)
      const rows = this.computeTagRows()
      const custom = this.tagCustomRows
      for (let i = 0; i < this.tagRows.length; i++) {
        const t = this.tagRows[i]
        if (custom) {
          t.text = i < custom.length ? this.truncateLeft(custom[i].text, FILE_MAX_CHARS + 9) : ""
          t.textFill.color = i < custom.length && custom[i].accent ? ACCENT_AMBER : TEXT_SECONDARY
        } else if (i < rows.length) {
          const file = this.truncateLeft(rows[i].file, FILE_MAX_CHARS)
          t.text = rows[i].active ? EDITING_PREFIX + file : file
          t.textFill.color = rows[i].active ? ACCENT_AMBER : TEXT_SECONDARY
        } else {
          t.text = ""
        }
      }
      // Test surface: InteriorTagRoot is enabled iff the tag is shown.
      if (this.tagRoot.enabled !== this.tagVisible) this.tagRoot.enabled = this.tagVisible
    }
  }

  /** Up to 4 rows; the active file is always among them (extra first row when it is not in files). */
  private computeTagRows(): {file: string; active: boolean}[] {
    const rows: {file: string; active: boolean}[] = []
    const active = this.tagActiveFile
    const activeIndex = active.length > 0 ? this.tagFiles.indexOf(active) : -1

    if (active.length > 0 && activeIndex < 0) {
      rows.push({file: active, active: true})
    }
    for (let i = 0; i < this.tagFiles.length && rows.length < TAG_ROW_COUNT; i++) {
      rows.push({file: this.tagFiles[i], active: i === activeIndex})
    }
    // Active file sits beyond the row budget: it takes the last row so it is never dropped.
    if (activeIndex >= TAG_ROW_COUNT && rows.length === TAG_ROW_COUNT) {
      rows[TAG_ROW_COUNT - 1] = {file: active, active: true}
    }
    return rows
  }

  private applyTagPose(): void {
    if (!this.tagPoseSet) return
    let root = this.tagRoot
    if (!root) {
      // Before build (or while hidden): the pose still lands on the authored root if it is wired.
      root = this.interiorTagRoot && !isNull(this.interiorTagRoot) ? this.interiorTagRoot : null
    }
    if (!root) return
    const tr = root.getTransform()
    tr.setWorldScale(new vec3(this.uiScale, this.uiScale, this.uiScale))
    tr.setWorldPosition(this.tagCenter)
    // Yaw only: flatten the direction before lookAt so the tag stays upright.
    const dir = new vec3(this.tagLookAt.x - this.tagCenter.x, 0, this.tagLookAt.z - this.tagCenter.z)
    if (dir.length < 0.0001) return
    tr.setWorldRotation(quat.lookAt(dir.normalize(), vec3.up()))
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private isValidSlot(slot: number): boolean {
    return slot === 0 || slot === 1 || slot === 2
  }

  private truncateRight(s: string, max: number): string {
    if (s.length <= max) return s
    return s.substring(0, max - 3) + "..."
  }

  /** Keep the END of a long file name visible: "...long/path/file.service.ts". */
  private truncateLeft(s: string, max: number): string {
    if (s.length <= max) return s
    return "..." + s.substring(s.length - (max - 3))
  }

  /** Wired input first, else a recursive name search over the scene roots. Never creates a root. */
  private resolveRoot(wired: SceneObject, name: string): SceneObject | null {
    if (wired && !isNull(wired)) return wired
    const count = global.scene.getRootObjectsCount()
    for (let i = 0; i < count; i++) {
      const found = this.findByName(global.scene.getRootObject(i), name)
      if (found) return found
    }
    print(LOG + " root '" + name + "' not wired and not found in scene - surface skipped")
    return null
  }

  private findByName(node: SceneObject, name: string): SceneObject | null {
    if (!node || isNull(node)) return null
    if (node.name === name) return node
    const count = node.getChildrenCount()
    for (let i = 0; i < count; i++) {
      const found = this.findByName(node.getChild(i), name)
      if (found) return found
    }
    return null
  }
}
