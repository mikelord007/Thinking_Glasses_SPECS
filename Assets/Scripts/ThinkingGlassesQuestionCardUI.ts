// ThinkingGlassesQuestionCardUI.ts — the "an agent is asking you something" card.
//
// Passive view: Main pushes a question + status in, the card reports the pinched
// answer / the close pinch out. It never hides itself and holds no domain state.
//
// Script sits on the authored root "QuestionCardRoot" (world space, ~92 cm from
// the eye, authored ENABLED). The root's enabled flag IS the open state.
//
// Layout (cm), one Column inside a 26 x 22 plate:
//   padY 0.7 + header 3.0 + question 4.0 + 3 x answer 3.2 + status 1.8
//   + 5 gaps x 0.4 + padY 0.7 = 21.8  (<= CARD_H 22)

import Event, {PublicApi} from "InteractionKit.lspkg/Utils/Event"
import {CanvasController} from "UIKit.lspkg/Scripts/Utility/CanvasController"
import {
  Button,
  ElementContent,
  FlexAlign,
  FlexJustify,
  FlexLayout,
  RoundedRectangle,
  addButton,
  addColumnText,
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

type QuestionStatus = "none" | "sending" | "sent" | "terminal" | "offline"
type ReplyChannel = "lens" | "terminal"

interface QuestionData {
  requestId: string
  title: string
  question: string
  options: string[]
  replyChannel: ReplyChannel
}

// ─── Geometry (cm) ──────────────────────────────────────────────────────────
const CARD_W = 26
const CARD_H = 22
const PAD_X = 0.8
const PAD_Y = 0.7
const GAP = 0.4
const INNER_W = CARD_W - PAD_X * 2 // 24.4
const HEADER_H = 3.0 // the close button is 3 cm, so the row is 3 cm
const CLOSE_SIZE = 3.0
const TITLE_W = INNER_W - CLOSE_SIZE - GAP
const QUESTION_H = 4.0
const ANSWER_H = 3.2
const STATUS_H = 1.8
const MAX_ANSWERS = 3
const VIEW_DISTANCE_CM = 85 // type-scale distance for this card (~92 cm authored)
const HIGHLIGHT_Z = 0.2 // ring floats just in front of the button face + label

// ─── Shared palette (additive display — same values in every module) ────────
const PLATE_FILL = new vec4(0.07, 0.19, 0.4, 0.88)
const PLATE_BORDER = new vec4(0.85, 0.94, 1.0, 0.75)
const TEXT_PRIMARY = new vec4(1, 1, 1, 1)
const TEXT_SECONDARY = new vec4(0.86, 0.93, 1.0, 1)
const ACCENT_AMBER = new vec4(1.0, 0.78, 0.35, 1)
const AMBER_WASH = new vec4(1.0, 0.78, 0.35, 0.1)
const MINT = new vec4(0.62, 1.0, 0.8, 1)
const CORAL = new vec4(1.0, 0.62, 0.55, 1)

const STATUS_TEXT: Record<QuestionStatus, string> = {
  none: "",
  sending: "",
  sent: "Sent",
  terminal: "Reply in terminal",
  offline: "Not connected"
}

@component
export class ThinkingGlassesQuestionCardUI extends BaseScriptComponent {
  @input
  @hint("Seconds Main keeps the card on 'Sent' before hiding it. The card itself runs no timer.")
  @widget(new SliderWidget(0.5, 3, 0.1))
  sentHoldSec: number = 1.2

  // ─── Events ───────────────────────────────────────────────────────────────
  private readonly answerEvent = new Event<{requestId: string; answer: string; index: number}>()
  public readonly onAnswer: PublicApi<{requestId: string; answer: string; index: number}> =
    this.answerEvent.publicApi()

  private readonly closeEvent = new Event<{requestId: string}>()
  public readonly onClose: PublicApi<{requestId: string}> = this.closeEvent.publicApi()

  // ─── State (plain fields; getters read these, never the widgets) ──────────
  private open = false
  private requestId = ""
  private titleText = ""
  private questionText = ""
  private options: string[] = []
  private replyChannel: ReplyChannel = "lens"
  private status: QuestionStatus = "none"
  private chosenIndex = -1
  private lastPinchedIndex = -1

  // ─── Widgets ──────────────────────────────────────────────────────────────
  private built = false
  private column: FlexLayout | null = null
  private titleLabel: Text | null = null
  private questionLabel: Text | null = null
  private statusContent: ElementContent | null = null
  private answerCells: SceneObject[] = []
  private answerButtons: Button[] = []
  private answerLabels: ElementContent[] = []
  private answerHighlights: SceneObject[] = []
  private answerVisible: boolean[] = []
  private checkIcon: Texture | null = null
  private terminalIcon: Texture | null = null

  onAwake(): void {
    this.createEvent("OnStartEvent").bind(() => this.build())
  }

  // ─── Public API ───────────────────────────────────────────────────────────

  public showQuestion(data: {
    requestId: string
    title: string
    question: string
    options: string[]
    replyChannel: "lens" | "terminal"
  }): void {
    const d = data as QuestionData
    this.requestId = d.requestId ?? ""
    this.titleText = d.title ?? ""
    this.questionText = d.question ?? ""
    this.options = (d.options ?? []).slice(0, MAX_ANSWERS)
    this.replyChannel = d.replyChannel === "terminal" ? "terminal" : "lens"
    this.status = this.replyChannel === "terminal" ? "terminal" : "none"
    this.chosenIndex = -1
    this.lastPinchedIndex = -1
    this.open = true
    this.render()
  }

  public setStatus(status: "none" | "sending" | "sent" | "terminal" | "offline", chosenAnswer?: string): void {
    this.status = status
    if (status === "sending" || status === "sent") {
      let index = -1
      if (chosenAnswer !== undefined && chosenAnswer !== null) {
        index = this.options.indexOf(chosenAnswer)
      }
      if (index < 0) {
        // No (matching) answer given: keep an earlier choice, else the last pinch.
        index = this.chosenIndex >= 0 ? this.chosenIndex : this.lastPinchedIndex
      }
      this.chosenIndex = index
    } else {
      this.chosenIndex = -1
    }
    this.render()
  }

  /**
   * Places the root so the card's BOTTOM edge centre is at `bottomCenterWorld`
   * and its front face (+Z) looks at `lookAtWorld`. Works hidden and pre-build:
   * it only touches the root transform.
   */
  public setPose(bottomCenterWorld: vec3, lookAtWorld: vec3): void {
    const root = this.sceneObject
    if (!root || isNull(root)) return
    const transform = root.getTransform()

    let rotation = transform.getWorldRotation()
    const toViewer = lookAtWorld.sub(bottomCenterWorld)
    if (toViewer.length > 0.0001) {
      const dir = toViewer.normalize()
      // quat.lookAt degenerates when the forward is parallel to the up hint.
      const up = Math.abs(dir.dot(vec3.up())) > 0.999 ? vec3.forward() : vec3.up()
      rotation = quat.lookAt(dir, up)
    }
    const center = bottomCenterWorld.add(rotation.multiplyVec3(vec3.up()).uniformScale(CARD_H / 2))
    transform.setWorldRotation(rotation)
    transform.setWorldPosition(center)
  }

  /** Closes the card. Does NOT fire onClose. */
  public hide(): void {
    this.open = false
    this.render()
  }

  public isOpen(): boolean {
    return this.open
  }

  public getRequestId(): string {
    return this.requestId
  }

  public getQuestionText(): string {
    return this.questionText
  }

  public getStatusText(): string {
    return STATUS_TEXT[this.status] ?? ""
  }

  public getSentHoldSec(): number {
    return this.sentHoldSec > 0 ? this.sentHoldSec : 1.2
  }

  // ─── Build (once, OnStart) ────────────────────────────────────────────────

  private build(): void {
    if (this.built) return
    const root = this.sceneObject
    if (!root || isNull(root)) {
      print("[ThinkingGlassesQuestionCardUI] missing root SceneObject - card not built")
      return
    }

    // Icons: resolved paths from the icon step, loaded inside build only.
    const closeIcon = requireAsset("../Icons/close_wght700.png") as Texture
    this.checkIcon = requireAsset("../Icons/check_circle.png") as Texture
    this.terminalIcon = requireAsset("../Icons/terminal.png") as Texture

    // Depth by construction: Canvas on the root, plate first at z = 0, then ONE lifted content host.
    new CanvasController(root).ensure(new vec2(CARD_W, CARD_H))

    const plateObject = obj(root, "Plate")
    const plate = makeCardRect(plateObject, CARD_W, CARD_H, {color: PLATE_FILL, border: true, cornerRadius: 1.4})
    plate.borderSize = 0.12
    plate.borderColor = PLATE_BORDER
    plate.initialize()

    const content = contentHost(root)
    const columnObject = flexColumn(content, CARD_W, CARD_H, {
      gap: GAP,
      padX: PAD_X,
      padY: PAD_Y,
      justify: FlexJustify.Start,
      align: FlexAlign.Stretch
    })
    columnObject.name = "QuestionColumn"
    this.column = columnObject.getComponent(FlexLayout.getTypeName()) as FlexLayout

    // 1. Header: title (left) + close button (right).
    const header = flexRow(columnObject, INNER_W, HEADER_H, {
      gap: GAP,
      justify: FlexJustify.Start,
      align: FlexAlign.Center
    })
    header.name = "HeaderRow"

    const title = dynamicText(header, this.titleText, "Caption", TITLE_W, HEADER_H, TEXT_SECONDARY)
    applyTextRole(title, "Caption", 75) // em ~0.6 cm
    title.horizontalAlignment = HorizontalAlignment.Left
    title.horizontalOverflow = HorizontalOverflow.Shrink // a long agent name shrinks, never runs under the close button
    title.getSceneObject().name = "TitleText"
    this.titleLabel = title

    const close = addIconButton(header, closeIcon, CLOSE_SIZE, () => this.handleClose(), {
      variant: {shape: "Round", style: "Ghost"}
    })
    close.button.sceneObject.name = "CloseButton"
    close.button.initialize()

    // 2. Question: wrapped raw Text. 24.4 cm at em ~0.69 cm holds ~70 chars/line, so 160 chars
    //    is 3 lines (~2.5 cm) in a 4 cm row; vertical Shrink is the no-clip backstop.
    const question = dynamicText(columnObject, this.questionText, "Body", INNER_W, QUESTION_H, TEXT_PRIMARY)
    applyTextRole(question, "Body", VIEW_DISTANCE_CM)
    question.horizontalAlignment = HorizontalAlignment.Left
    question.horizontalOverflow = HorizontalOverflow.Wrap
    question.verticalOverflow = VerticalOverflow.Shrink
    question.getSceneObject().name = "QuestionText"
    this.questionLabel = question

    // 3. Answers: three fixed cells, each = Button + amber "chosen" ring drawn over it.
    for (let i = 0; i < MAX_ANSWERS; i++) {
      const index = i
      const cell = flexChild(columnObject, {w: INNER_W, h: ANSWER_H}, (cellObject) => {
        cellObject.name = "AnswerRow" + index
        const made = addButton(cellObject, "", INNER_W, ANSWER_H, () => this.handleAnswer(index), {
          role: "Button",
          variant: {shape: "Rectangle", style: "Secondary"},
          padX: 0.8
        })
        made.button.sceneObject.name = "AnswerButton" + index
        made.content.textSize = roleSize("Button", VIEW_DISTANCE_CM) // ~30 chars = ~10 cm of 24.4
        made.content.useTextColorOverride = true // theme grey is too dim on the deep-blue plate
        made.content.textColorOverride = TEXT_PRIMARY
        made.button.initialize()
        this.answerButtons.push(made.button)
        this.answerLabels.push(made.content)

        // Created AFTER the button so the Canvas paints it on top; no collider, so it never blocks the pinch.
        const ringObject = obj(cellObject, "ChosenHighlight", new vec3(0, 0, HIGHLIGHT_Z))
        const ring: RoundedRectangle = makeCardRect(ringObject, INNER_W, ANSWER_H, {
          color: AMBER_WASH,
          border: true,
          cornerRadius: 0.8
        })
        ring.borderSize = 0.2
        ring.borderColor = ACCENT_AMBER
        ring.initialize()
        ringObject.enabled = false
        this.answerHighlights.push(ringObject)
      })
      this.answerCells.push(cell)
      this.answerVisible.push(true)
    }

    // 4. Status line: icon + text, centered.
    const status = addColumnText(columnObject, "", "Caption", INNER_W, STATUS_H, "center")
    status.textSize = roleSize("Caption", VIEW_DISTANCE_CM)
    status.leadingIconSize = 1.2
    status.useTextColorOverride = true
    status.textColorOverride = TEXT_SECONDARY
    status.sceneObject.name = "StatusLine"
    this.statusContent = status

    this.column.refreshChildren()
    this.inheritLayer(root, root.layer)

    this.built = true
    this.render()
  }

  /** Helper-created objects do not copy the parent layer; make the subtree match the root. */
  private inheritLayer(parent: SceneObject, layer: LayerSet): void {
    const count = parent.getChildrenCount()
    for (let i = 0; i < count; i++) {
      const child = parent.getChild(i)
      child.layer = layer
      this.inheritLayer(child, layer)
    }
  }

  // ─── Intent ───────────────────────────────────────────────────────────────

  private handleAnswer(index: number): void {
    if (!this.open || this.status !== "none" || this.replyChannel !== "lens") return
    if (index < 0 || index >= this.options.length) return
    this.lastPinchedIndex = index
    this.answerEvent.invoke({requestId: this.requestId, answer: this.options[index], index: index})
  }

  private handleClose(): void {
    if (!this.open) return
    this.closeEvent.invoke({requestId: this.requestId})
  }

  // ─── Render (state -> widgets) ────────────────────────────────────────────

  private render(): void {
    if (!this.built) return
    const root = this.sceneObject
    if (!root || isNull(root)) return

    if (this.titleLabel) this.titleLabel.text = this.titleText
    if (this.questionLabel) this.questionLabel.text = this.questionText

    const locked = this.status !== "none"
    const showAnswers = this.status !== "terminal"
    const showChoice = this.status === "sending" || this.status === "sent"
    let layoutChanged = false

    for (let i = 0; i < MAX_ANSWERS; i++) {
      const visible = showAnswers && i < this.options.length
      const button = this.answerButtons[i]
      if (visible) this.answerLabels[i].text = this.options[i]
      button.inactive = locked
      this.answerHighlights[i].enabled = visible && showChoice && i === this.chosenIndex
      if (this.answerVisible[i] !== visible) {
        this.answerVisible[i] = visible
        this.answerCells[i].enabled = visible
        button.sceneObject.enabled = visible
        layoutChanged = true
      }
    }
    if (layoutChanged && this.column) this.column.refreshChildren()

    const status = this.statusContent
    if (status) {
      let color = TEXT_SECONDARY
      let icon: Texture | null = null
      if (this.status === "sent") {
        color = MINT
        icon = this.checkIcon
      } else if (this.status === "terminal") {
        color = ACCENT_AMBER
        icon = this.terminalIcon
      } else if (this.status === "offline") {
        color = CORAL
      }
      status.textColorOverride = color
      status.leadingIcon = icon
      status.text = STATUS_TEXT[this.status] ?? ""
    }

    // Visibility = the one host toggle; the test surface reads QuestionCardRoot.enabled.
    if (root.enabled !== this.open) root.enabled = this.open
  }
}
