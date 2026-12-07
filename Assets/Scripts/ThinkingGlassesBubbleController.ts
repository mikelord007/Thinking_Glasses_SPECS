/**
 * ThinkingGlassesBubbleController - the "?" bubbles above asking figures.
 *
 * Owns: one Bubble_<agentId> per asking figure (cloned from the authored,
 * disabled BubbleTemplate), its centred box collider + IK Interactable, the
 * script-drawn Connector line and HoverGlow slab, the yaw billboard toward the
 * camera, and the hover / pinch callbacks.
 *
 * Expects: a plain class (no @component, no @input). Main constructs it inside
 * its OnStartEvent handler with BubblesRoot, BubbleTemplate, the camera object
 * and the vertex-colour material, calls setAnchorWorld() for every bubble each
 * frame and then update(dt).
 *
 * Must not: create text or UIKit elements, hold domain state (which request is
 * pending lives in CityState), outline figures itself (it only reports hover),
 * or build fallback geometry when the template is missing.
 */

import { Interactable } from "InteractionKit.lspkg/Components/Interaction/Interactable/Interactable";
import { BUBBLE_GAP_CM, BUBBLE_SIZE_CM, yawTowardFrontMinusZ } from "./ThinkingGlassesCityLayout";
import { RuntimeNames, bubbleName } from "./ThinkingGlassesSceneContracts";
import { MeshPart, Palette, makeChild } from "./Meshes/MeshKit";

/** Extra collider size on each axis so the bubble is easy to hit. */
const COLLIDER_PAD_CM = 1;
/** Connector line thickness. */
const CONNECTOR_WIDTH_CM = 0.24;
/** Hover glow slab (a rim that shows around the bubble) and its offset behind it. */
const GLOW_SIZE_CM = { x: 8.4, y: 7.9, z: 0.3 };
const GLOW_BEHIND_CM = 0.9;
/** Root scale while hovered, and how fast the pop eases (1 / seconds). */
const HOVER_SCALE = 1.12;
const POP_SPEED = 14;

interface BubbleEntry {
  agentId: string;
  requestId: string;
  root: SceneObject;
  glow: SceneObject;
  baseScale: vec3;
  hovered: boolean;
  /** 0 = rest, 1 = fully popped. */
  pop: number;
  alive: boolean;
}

export class ThinkingGlassesBubbleController {
  onBubblePinched: ((agentId: string, requestId: string) => void) | null = null;
  onBubbleHover: ((agentId: string, hovered: boolean) => void) | null = null;

  private bubblesRoot: SceneObject;
  private template: SceneObject;
  private camera: SceneObject;
  private material: Material;

  /** Creation order. */
  private entries: BubbleEntry[] = [];
  private byAgent: { [agentId: string]: BubbleEntry } = {};
  private templateErrorPrinted: boolean = false;

  constructor(bubblesRoot: SceneObject, template: SceneObject, camera: SceneObject, material: Material) {
    this.bubblesRoot = bubblesRoot;
    this.template = template;
    this.camera = camera;
    this.material = material;
  }

  /** Create Bubble_<agentId> if needed, bind it to `requestId`, enable it. */
  show(agentId: string, requestId: string): void {
    let entry = this.find(agentId);
    if (!entry) {
      entry = this.create(agentId);
      if (!entry) return;
    }
    entry.requestId = requestId;
    entry.root.enabled = true;
  }

  /** Disable the bubble (kept for later). Reports hover-off if it was hovered. */
  hide(agentId: string): void {
    const entry = this.find(agentId);
    if (!entry) return;
    this.setHovered(entry, false);
    this.snapPop(entry);
    entry.root.enabled = false;
  }

  /** Destroy the bubble. Reports hover-off if it was hovered. */
  remove(agentId: string): void {
    const entry = this.byAgent[agentId];
    if (!entry) return;
    delete this.byAgent[agentId];
    const i = this.entries.indexOf(entry);
    if (i >= 0) this.entries.splice(i, 1);
    // Mark dead first so a late IK callback cannot re-raise the hover.
    entry.alive = false;
    if (entry.hovered) {
      entry.hovered = false;
      if (this.onBubbleHover) this.onBubbleHover(entry.agentId, false);
    }
    if (!isNull(entry.root)) entry.root.destroy();
  }

  removeAll(): void {
    const ids = this.getAgentIds();
    for (let i = 0; i < ids.length; i++) this.remove(ids[i]);
  }

  has(agentId: string): boolean {
    return this.find(agentId) !== null;
  }

  /** Exists and is enabled. */
  isVisible(agentId: string): boolean {
    const entry = this.find(agentId);
    return entry !== null && entry.root.enabled;
  }

  /** Every bubble that exists (visible or hidden), in creation order. */
  getAgentIds(): string[] {
    const ids: string[] = [];
    for (let i = 0; i < this.entries.length; i++) {
      if (!isNull(this.entries[i].root)) ids.push(this.entries[i].agentId);
    }
    return ids;
  }

  /** Called every frame by Main with the world position of the figure's top. */
  setAnchorWorld(agentId: string, figureTopWorld: vec3): void {
    const entry = this.find(agentId);
    if (!entry) return;
    // The bubble is drawn under BubblesRoot (inside CityRoot): its gap grows with the city's scale.
    const k = isNull(this.bubblesRoot) ? 1 : this.bubblesRoot.getTransform().getWorldScale().y;
    const centre = new vec3(
      figureTopWorld.x,
      figureTopWorld.y + (BUBBLE_GAP_CM + BUBBLE_SIZE_CM.y / 2) * k,
      figureTopWorld.z
    );
    const t = entry.root.getTransform();
    t.setWorldPosition(centre);
    this.faceCamera(t, centre);
  }

  /** World centre of that bubble, null if it does not exist. */
  getCenterWorld(agentId: string): vec3 | null {
    const entry = this.find(agentId);
    if (!entry) return null;
    return entry.root.getTransform().getWorldPosition();
  }

  getVisibleCenters(): vec3[] {
    const out: vec3[] = [];
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (isNull(e.root) || !e.root.enabled) continue;
      out.push(e.root.getTransform().getWorldPosition());
    }
    return out;
  }

  /** Yaw-billboard every visible bubble to the camera and ease the hover pop. */
  update(dt: number): void {
    const k = Math.min(1, Math.max(0, dt) * POP_SPEED);
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (isNull(e.root) || !e.root.enabled) continue;
      const t = e.root.getTransform();
      this.faceCamera(t, t.getWorldPosition());

      const target = e.hovered ? 1 : 0;
      if (e.pop !== target) {
        e.pop += (target - e.pop) * k;
        if (Math.abs(target - e.pop) < 0.01) e.pop = target;
        this.applyPop(e);
      }
    }
  }

  // ---------------------------------------------------------------- private

  /** Live entry for an agent, or null (also when its object was destroyed elsewhere). */
  private find(agentId: string): BubbleEntry | null {
    const entry = this.byAgent[agentId];
    if (!entry) return null;
    if (isNull(entry.root)) {
      // Destroyed behind our back (e.g. the root was cleared): forget it.
      this.remove(agentId);
      return null;
    }
    return entry;
  }

  private create(agentId: string): BubbleEntry | null {
    if (isNull(this.template) || isNull(this.bubblesRoot)) {
      if (!this.templateErrorPrinted) {
        this.templateErrorPrinted = true;
        print(
          "[ThinkingGlassesBubbleController] ERROR: BubbleTemplate or BubblesRoot is missing or destroyed - " +
            "no \"?\" bubble can be shown. Wire the authored BubbleTemplate into ThinkingGlassesMain."
        );
      }
      return null;
    }

    const root = this.bubblesRoot.copyWholeHierarchy(this.template);
    root.name = bubbleName(agentId);
    root.enabled = true;
    this.setLayerDeep(root, this.bubblesRoot.layer);

    // The GLB is grounded (origin at its base). Shift the visuals down once so
    // the clone root is the bubble centre and can carry a centred collider.
    const half = BUBBLE_SIZE_CM.y / 2;
    const childCount = root.getChildrenCount();
    for (let i = 0; i < childCount; i++) {
      const ct = root.getChild(i).getTransform();
      const p = ct.getLocalPosition();
      ct.setLocalPosition(new vec3(p.x, p.y - half, p.z));
    }

    // Connector: thin pale line from the bubble base down to the figure top.
    const connector = makeChild(root, RuntimeNames.bubbleConnector);
    const line = new MeshPart();
    line.shade = false;
    line.box(
      0, -half - BUBBLE_GAP_CM / 2, 0,
      CONNECTOR_WIDTH_CM / 2, BUBBLE_GAP_CM / 2, CONNECTOR_WIDTH_CM / 2,
      Palette.paleGrey
    );
    line.attachTo(connector, this.material);

    // Hover glow: amber slab behind the bubble (front is -Z, so behind is +Z).
    const glow = makeChild(root, RuntimeNames.bubbleGlow);
    const slab = new MeshPart();
    slab.shade = false;
    slab.box(0, 0, GLOW_BEHIND_CM, GLOW_SIZE_CM.x / 2, GLOW_SIZE_CM.y / 2, GLOW_SIZE_CM.z / 2, Palette.amberGlow);
    slab.attachTo(glow, this.material);
    glow.enabled = false;

    const entry: BubbleEntry = {
      agentId: agentId,
      requestId: "",
      root: root,
      glow: glow,
      baseScale: root.getTransform().getLocalScale(),
      hovered: false,
      pop: 0,
      alive: true,
    };

    // Centred pinch target.
    let collider = root.getComponent("Physics.ColliderComponent") as ColliderComponent;
    if (isNull(collider)) {
      collider = root.createComponent("Physics.ColliderComponent") as ColliderComponent;
      const shape = Shape.createBoxShape();
      shape.size = new vec3(
        BUBBLE_SIZE_CM.x + COLLIDER_PAD_CM,
        BUBBLE_SIZE_CM.y + COLLIDER_PAD_CM,
        BUBBLE_SIZE_CM.z + COLLIDER_PAD_CM
      );
      collider.shape = shape;
      collider.fitVisual = false;
    }

    let interactable = root.getComponent(Interactable.getTypeName()) as Interactable;
    if (isNull(interactable)) {
      interactable = root.createComponent(Interactable.getTypeName()) as Interactable;
    }
    interactable.onHoverEnter.add(() => {
      if (entry.alive && !isNull(entry.root) && entry.root.enabled) this.setHovered(entry, true);
    });
    interactable.onHoverExit.add(() => {
      if (entry.alive) this.setHovered(entry, false);
    });
    interactable.onTriggerEnd.add(() => {
      if (!entry.alive || isNull(entry.root) || !entry.root.enabled) return;
      if (this.onBubblePinched) this.onBubblePinched(entry.agentId, entry.requestId);
    });

    this.entries.push(entry);
    this.byAgent[agentId] = entry;
    return entry;
  }

  /** Glow on/off + report the change exactly once per transition. */
  private setHovered(entry: BubbleEntry, hovered: boolean): void {
    if (entry.hovered === hovered) return;
    entry.hovered = hovered;
    if (!isNull(entry.glow)) entry.glow.enabled = hovered;
    if (this.onBubbleHover) this.onBubbleHover(entry.agentId, hovered);
  }

  /** Jump the pop to its target (used when a bubble is hidden mid-animation). */
  private snapPop(entry: BubbleEntry): void {
    entry.pop = entry.hovered ? 1 : 0;
    this.applyPop(entry);
  }

  private applyPop(entry: BubbleEntry): void {
    if (isNull(entry.root)) return;
    const s = 1 + (HOVER_SCALE - 1) * entry.pop;
    entry.root.getTransform().setLocalScale(entry.baseScale.uniformScale(s));
  }

  private faceCamera(t: Transform, centre: vec3): void {
    if (isNull(this.camera)) return;
    const camPos = this.camera.getTransform().getWorldPosition();
    t.setWorldRotation(yawTowardFrontMinusZ(centre, camPos));
  }

  private setLayerDeep(obj: SceneObject, layer: LayerSet): void {
    obj.layer = layer;
    const n = obj.getChildrenCount();
    for (let i = 0; i < n; i++) this.setLayerDeep(obj.getChild(i), layer);
  }
}
