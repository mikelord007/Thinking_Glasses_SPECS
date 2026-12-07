/**
 * ThinkingGlassesActivityChips - one small "what it is doing" chip above each
 * working figure ("Editing Form.tsx", "Running tests", "Working…").
 *
 * Owns: the chip objects (plate + text + pinch target + a thin connector down to
 * the figure), the pacing of their text and their receding.
 *
 * Pacing: a burst of activity changes the words at most once per HOLD_SEC (the
 * newest phrase wins), and a chip that has said the same thing for RECEDE_SEC
 * shrinks so it stops competing for attention. The "?" bubble always has
 * priority: the owner suppresses a chip while its agent has a question showing.
 *
 * A chip is also the always-reachable pinch target for its agent (a figure on a
 * roof can sit inside its district's pick box).
 *
 * Expects: a parent in world space, the vertex-colour material for the
 * connector, update(dt, cameraWorld) every frame and anchors from the owner.
 * Must not: decide what the words are, or what a pinch means.
 */

import { CanvasController } from "UIKit.lspkg/Scripts/Utility/CanvasController";
import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import { FlexAlign, FlexJustify, applyTextRole, contentHost, dynamicText, flexColumn, makeCardRect, obj } from "./UIKitHelpers";
import { MeshPart, Palette, makeChild } from "./Meshes/MeshKit";
import { RuntimeNames } from "./ThinkingGlassesSceneContracts";

const CHIP_W = 7.6;
const CHIP_H = 1.35;
const CHIP_RADIUS = 0.6;
const VIEW_DIST = 78;
const HOLD_SEC = 0.9;
const RECEDE_SEC = 5;
const RECEDED_SCALE = 0.62;
const SCALE_EASE = 8;
const CONNECTOR_W = 0.1;
const CHIP_FILL = new vec4(0.05, 0.14, 0.3, 0.86);
const CHIP_BORDER = new vec4(0.85, 0.94, 1.0, 0.55);
const CHIP_TEXT = new vec4(1, 1, 1, 1);

interface Chip {
  agentId: string;
  root: SceneObject;
  text: Text;
  connector: SceneObject;
  shown: string;      // words on the chip now
  wanted: string;     // newest words asked for
  sinceChange: number;
  sinceNew: number;
  suppressed: boolean;
  scale: number;
  anchor: vec3;
  foot: vec3;
  hasAnchor: boolean;
  hovered: boolean;
}

export class ThinkingGlassesActivityChips {
  onChipPinched: ((agentId: string) => void) | null = null;
  onChipHover: ((agentId: string, hovered: boolean) => void) | null = null;

  private parent: SceneObject;
  private material: Material;
  private chips: Chip[] = [];

  constructor(parent: SceneObject, material: Material) {
    this.parent = parent;
    this.material = material;
  }

  /** Newest words for an agent; "" hides its chip. */
  setPhrase(agentId: string, phrase: string): void {
    let chip = this.find(agentId);
    if (!chip) {
      if (!phrase) return;
      chip = this.create(agentId);
    }
    if (chip.wanted === phrase) return;
    chip.wanted = phrase;
    chip.sinceNew = 0;
  }

  /** While true the chip is hidden (its agent has a "?" bubble, or is not in the city). */
  setSuppressed(agentId: string, suppressed: boolean): void {
    const chip = this.find(agentId);
    if (chip) chip.suppressed = suppressed;
  }

  /** `chipWorld`: where the chip floats; `figureTopWorld`: where its connector ends. */
  setAnchorWorld(agentId: string, chipWorld: vec3, figureTopWorld: vec3): void {
    const chip = this.find(agentId);
    if (!chip) return;
    chip.anchor = chipWorld;
    chip.foot = figureTopWorld;
    chip.hasAnchor = true;
  }

  getAgentIds(): string[] {
    return this.chips.map((c) => c.agentId);
  }

  /** The words visible on an agent's chip right now, "" when it shows none. */
  getShownPhrase(agentId: string): string {
    const chip = this.find(agentId);
    return chip && !isNull(chip.root) && chip.root.enabled ? chip.shown : "";
  }

  isReceded(agentId: string): boolean {
    const chip = this.find(agentId);
    return !!chip && chip.sinceNew >= RECEDE_SEC;
  }

  remove(agentId: string): void {
    for (let i = 0; i < this.chips.length; i++) {
      if (this.chips[i].agentId !== agentId) continue;
      const chip = this.chips[i];
      if (!isNull(chip.root)) chip.root.destroy();
      if (!isNull(chip.connector)) chip.connector.destroy();
      this.chips.splice(i, 1);
      return;
    }
  }

  removeAll(): void {
    const ids = this.getAgentIds();
    for (let i = 0; i < ids.length; i++) this.remove(ids[i]);
  }

  update(dt: number, cameraWorld: vec3): void {
    const step = Math.max(0, Math.min(dt, 0.1));
    for (let i = 0; i < this.chips.length; i++) {
      const chip = this.chips[i];
      if (isNull(chip.root)) continue;
      chip.sinceChange += step;
      chip.sinceNew += step;

      // The newest phrase replaces the shown one, but not more often than HOLD_SEC.
      if (chip.wanted !== chip.shown && (chip.shown === "" || chip.sinceChange >= HOLD_SEC)) {
        chip.shown = chip.wanted;
        chip.sinceChange = 0;
        if (chip.shown) chip.text.text = chip.shown;
      }

      const visible = chip.shown !== "" && !chip.suppressed && chip.hasAnchor;
      if (chip.root.enabled !== visible) chip.root.enabled = visible;
      if (chip.connector.enabled !== visible) chip.connector.enabled = visible;
      if (!visible) continue;

      const target = chip.hovered ? 1.08 : chip.sinceNew >= RECEDE_SEC ? RECEDED_SCALE : 1;
      chip.scale += (target - chip.scale) * Math.min(1, step * SCALE_EASE);
      const tr = chip.root.getTransform();
      tr.setWorldPosition(chip.anchor);
      tr.setLocalScale(new vec3(chip.scale, chip.scale, chip.scale));
      const dir = cameraWorld.sub(chip.anchor);
      if (dir.length > 0.0001) tr.setWorldRotation(quat.lookAt(dir.normalize(), vec3.up()));

      // Connector: a thin post from the figure's head up to the chip's lower edge.
      // The parent (BubblesRoot, inside CityRoot) may be scaled (the floor city): lengths are world cm.
      const k = isNull(this.parent) ? 1 : Math.max(1e-4, this.parent.getTransform().getWorldScale().y);
      const top = chip.anchor.y - (CHIP_H / 2) * chip.scale * k;
      const length = Math.max(0.05, top - chip.foot.y);
      const ct = chip.connector.getTransform();
      ct.setWorldPosition(new vec3(chip.foot.x, chip.foot.y + length / 2, chip.foot.z));
      ct.setLocalScale(new vec3(1, length / k, 1));
    }
  }

  // ---- Private ---------------------------------------------------------------

  private find(agentId: string): Chip | null {
    for (let i = 0; i < this.chips.length; i++) if (this.chips[i].agentId === agentId) return this.chips[i];
    return null;
  }

  private create(agentId: string): Chip {
    const root = global.scene.createSceneObject(RuntimeNames.chipPrefix + agentId);
    root.setParent(this.parent);
    root.layer = this.parent.layer;
    new CanvasController(root).ensure(new vec2(CHIP_W, CHIP_H));
    const plate = makeCardRect(obj(root, "Plate"), CHIP_W, CHIP_H, { color: CHIP_FILL, border: true, cornerRadius: CHIP_RADIUS });
    plate.borderSize = 0.07;
    plate.borderColor = CHIP_BORDER;
    plate.initialize();
    const col = flexColumn(contentHost(root), CHIP_W, CHIP_H, { justify: FlexJustify.Center, align: FlexAlign.Center });
    const text = dynamicText(col, "", "Caption", CHIP_W - 0.8, CHIP_H, CHIP_TEXT);
    applyTextRole(text, "Caption", VIEW_DIST);
    text.horizontalOverflow = HorizontalOverflow.Shrink;
    this.setLayer(root, root.layer);

    // Pinch target: a little taller than the plate.
    const collider = root.createComponent("Physics.ColliderComponent") as ColliderComponent;
    const box = Shape.createBoxShape();
    box.size = new vec3(CHIP_W, CHIP_H + 0.8, 0.5);
    collider.shape = box;
    const interactable = root.createComponent(Interactable.getTypeName()) as Interactable;

    const connector = makeChild(this.parent, RuntimeNames.chipPrefix + agentId + "_Post");
    const part = new MeshPart();
    part.shade = false;
    part.box(0, 0, 0, CONNECTOR_W / 2, 0.5, CONNECTOR_W / 2, Palette.amberGlow);
    part.attachTo(connector, this.material);
    connector.enabled = false;

    const chip: Chip = {
      agentId: agentId, root: root, text: text, connector: connector,
      shown: "", wanted: "", sinceChange: 0, sinceNew: 0, suppressed: false, scale: 1,
      anchor: vec3.zero(), foot: vec3.zero(), hasAnchor: false, hovered: false,
    };
    interactable.onTriggerEnd.add(() => {
      if (this.onChipPinched) this.onChipPinched(agentId);
    });
    interactable.onHoverEnter.add(() => {
      chip.hovered = true;
      if (this.onChipHover) this.onChipHover(agentId, true);
    });
    interactable.onHoverExit.add(() => {
      chip.hovered = false;
      if (this.onChipHover) this.onChipHover(agentId, false);
    });
    root.enabled = false;
    this.chips.push(chip);
    return chip;
  }

  private setLayer(parent: SceneObject, layer: LayerSet): void {
    for (let i = 0; i < parent.getChildrenCount(); i++) {
      const child = parent.getChild(i);
      child.layer = layer;
      this.setLayer(child, layer);
    }
  }
}
