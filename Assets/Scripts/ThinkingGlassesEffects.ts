/**
 * ThinkingGlassesEffects - short, playful event cues over the toy city.
 *
 * Owns: the "Effects" root under CityRoot, the persistent "RemoteCloud" (with
 * its "RemoteCloudLabel" plate), pooled particle meshes (rain drops, puff bits,
 * bolt segments, toy arrow, exit portal, failure marker) and the effect sounds.
 *
 * Effects (all positions city-local cm):
 * - workerExit success: a toy arrow arcs from the parent to beside the worker,
 *   an exit portal opens there, holds, then closes. failed / cancelled: a grey
 *   and coral puff plus a drooping "X" marker over the spot.
 * - push: a zig-zag bolt from the parent up to the cloud (or a half bolt that
 *   turns coral and drops when the push failed).
 * - pull / clone: rain from the cloud onto a district / over the whole city
 *   (or three drops that stop mid-air when it failed).
 * Reduced effects: every cue becomes a calm static marker held ~1.5 s.
 *
 * Every cue reads in silence. Effects are fire-and-forget, driven by
 * update(dt, cameraWorld); at most MAX_ACTIVE run at once (oldest dropped).
 *
 * Expects: a parent in world space (CityRoot), the vertex-colour material,
 * update(dt, cameraWorld) every frame. Must not: decide when an event happens.
 */

import { CanvasController } from "UIKit.lspkg/Scripts/Utility/CanvasController";
import { FlexAlign, FlexJustify, applyTextRole, contentHost, dynamicText, flexColumn, makeCardRect, obj } from "./UIKitHelpers";
import { MeshPart, Palette, RGBA, makeChild, sphereProfile, torusProfile, roundedCylinderProfile, mixColor } from "./Meshes/MeshKit";
import { cityFootprint } from "./ThinkingGlassesCityLayout";

export type ExitOutcome = "success" | "failed" | "cancelled";
export type SoundMode = "all" | "requests" | "mute";

export type SoundName ="ArrowShot" | "PortalOpen" | "WorkerFizzle" | "PushZap" | "PullRain" | "Bells";

const SFX: { [name: string]: AudioTrackAsset } = {
  ArrowShot: requireAsset("../GeneratedSFX/ArrowShot.wav") as AudioTrackAsset,
  PortalOpen: requireAsset("../GeneratedSFX/PortalOpen.wav") as AudioTrackAsset,
  WorkerFizzle: requireAsset("../GeneratedSFX/WorkerFizzle.wav") as AudioTrackAsset,
  PushZap: requireAsset("../GeneratedSFX/PushZap.wav") as AudioTrackAsset,
  PullRain: requireAsset("../GeneratedSFX/PullRain.wav") as AudioTrackAsset,
  Bells: requireAsset("../GeneratedSFX/Bells.wav") as AudioTrackAsset,
};
const SOUND_VOLUME = 0.5;
const VOICES_PER_SOUND = 2;

const MAX_ACTIVE = 6;
const LOG_CAP = 200;
const REDUCED_HOLD = 1.5;
const CLOUD_LINGER = 4;

// Cloud and its label (city-local cm): high and to the back, clear of question cards.
const CLOUD_POS = new vec3(0, 24, -16);
const CLOUD_BOTTOM = new vec3(0, 22.4, -15.6);
const LABEL_POS = new vec3(0, 20.3, -15.2);
const LABEL_W = 8.4;
const LABEL_H = 1.4;
const LABEL_FILL = new vec4(0.05, 0.14, 0.3, 0.86);
const LABEL_BORDER = new vec4(0.85, 0.94, 1.0, 0.55);
const LABEL_VIEW_DIST = 90;

// Exit
const ARROW_FLIGHT = 0.5;
const PORTAL_OPEN = 0.3;
const PORTAL_HOLD = 1.6;
const PORTAL_CLOSE = 0.3;
const PORTAL_R = 2.2;
const PORTAL_LIFT = 2.5;
const LAND_OFFSET = 2.8;
const FAIL_DURATION = 1.2;
const PUFF_BITS = 8;
const GRAVITY = 32;

// Push
const BOLT_SEGMENTS = 6;
const BOLT_DRAW = 0.25;
const BOLT_HOLD = 0.4;
const BOLT_FADE = 0.15;
const BOLT_JOG = 1.1;

// Rain
const PULL_DROPS = 14;
const PULL_PERIOD = 0.42;
const PULL_WINDOW = 1.2;
const CLONE_DROPS = 24;
const CLONE_PERIOD = 0.5;
const CLONE_WINDOW = 1.6;
const CITY_HALF_X = 16;
const CITY_HALF_Z = 11.5;

const TEAL: RGBA = [0.3, 0.85, 0.85, 1];
const DROP_BLUE: RGBA = [0.5, 0.8, 1.0, 1];

interface Held {
  kind: string;
  obj: SceneObject;
}

/** One running effect. `tick` returns nothing; the effect ends when age >= duration. */
class Fx {
  age = 0;
  held: Held[] = [];
  tick: (dt: number, camLocal: vec3) => void = () => {};
  particles: () => number = () => 0;
  constructor(public name: string, public duration: number) {}
}

function clamp01(x: number): number {
  return Math.max(0, Math.min(1, x));
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  const u = t - 1;
  return 1 + c3 * u * u * u + c1 * u * u;
}

function easeOutCubic(t: number): number {
  const u = 1 - t;
  return 1 - u * u * u;
}

function uni(s: number): vec3 {
  return new vec3(s, s, s);
}

export class ThinkingGlassesEffects {
  private root: SceneObject;
  private material: Material;
  private poolHolder: SceneObject;
  private pools: { [kind: string]: SceneObject[] } = {};
  private active: Fx[] = [];

  private soundMode: SoundMode = "all";
  private reduced = false;
  private effectLog: string[] = [];
  private soundLog: string[] = [];
  private voices: { [name: string]: AudioComponent[] } = {};
  private voiceNext: { [name: string]: number } = {};
  private audioWarned = false;

  private cloud: SceneObject;
  private labelRoot: SceneObject;
  private labelText: Text;
  private cloudLabel = "";
  private cloudLinger = 0;
  private cloudScale = 0;
  private cloudBounce = -1;
  private cloudTime = 0;

  constructor(parent: SceneObject, material: Material) {
    this.material = material;
    this.root = makeChild(parent, "Effects");
    this.poolHolder = makeChild(this.root, "EffectsPool");
    this.poolHolder.enabled = false;

    this.cloud = this.buildCloud();
    const label = this.buildLabel();
    this.labelRoot = label.root;
    this.labelText = label.text;
    this.cloud.enabled = false;
    this.labelRoot.enabled = false;

    this.buildAudio();
  }

  // ---- Public API --------------------------------------------------------------

  workerExit(workerPos: vec3, parentPos: vec3, outcome: ExitOutcome): void {
    if (outcome === "success") this.start(this.reduced ? this.exitSuccessReduced(workerPos, parentPos) : this.exitSuccess(workerPos, parentPos));
    else this.start(this.exitFailed(workerPos, outcome));
  }

  push(parentPos: vec3, ok: boolean, remote: string): void {
    const name = remote || "origin";
    if (this.reduced) {
      this.start(new Fx(ok ? "push:ok" : "push:failed", REDUCED_HOLD));
      this.showCloud(ok ? "↑ pushed to " + name : "push failed", REDUCED_HOLD);
      this.playSound(ok ? "PushZap" : "WorkerFizzle");
      return;
    }
    this.start(ok ? this.pushOk(parentPos, name) : this.pushFailed(parentPos));
  }

  pull(targetPos: vec3 | null, ok: boolean, remote: string): void {
    this.rainEffect("pull", targetPos, ok, remote, false);
  }

  clone(ok: boolean, remote: string): void {
    this.rainEffect("clone", null, ok, remote, true);
  }

  setSoundMode(mode: SoundMode): void {
    this.soundMode = mode;
  }

  getSoundMode(): SoundMode {
    return this.soundMode;
  }

  setReducedEffects(reduced: boolean): void {
    this.reduced = reduced;
  }

  isReducedEffects(): boolean {
    return this.reduced;
  }

  /** Plays one of the effect sounds by name (e.g. "Bells" for a theme), following the sound mode. */
  playSound(name: SoundName): void {
    if (this.soundMode !== "all") return;
    this.pushLog(this.soundLog, name);
    const list = this.voices[name];
    if (!list || list.length === 0) return;
    const i = (this.voiceNext[name] || 0) % list.length;
    this.voiceNext[name] = i + 1;
    try {
      const audio = list[i];
      if (audio && !isNull(audio)) {
        audio.volume = SOUND_VOLUME;
        audio.play(1);
      }
    } catch (e) {
      if (!this.audioWarned) {
        this.audioWarned = true;
        print("[ThinkingGlassesEffects] sound failed to play: " + e);
      }
    }
  }

  getEffectLog(): string[] {
    return this.effectLog.slice();
  }

  getSoundLog(): string[] {
    return this.soundLog.slice();
  }

  getParticleCount(): number {
    let n = 0;
    for (let i = 0; i < this.active.length; i++) n += this.active[i].particles();
    return n;
  }

  getCloudLabel(): string {
    return this.cloudLinger > 0 ? this.cloudLabel : "";
  }

  getActiveCount(): number {
    return this.active.length;
  }

  clear(): void {
    while (this.active.length > 0) this.dispose(this.active.shift() as Fx);
    this.cloudLinger = 0;
    this.cloudScale = 0;
    this.cloudBounce = -1;
    this.cloudLabel = "";
    if (!isNull(this.cloud)) this.cloud.enabled = false;
    if (!isNull(this.labelRoot)) this.labelRoot.enabled = false;
  }

  /** 1 normally; 0 holds every effect where it is (used to look at one mid-flight). */
  timeScale: number = 1;

  update(dt: number, cameraWorld: vec3): void {
    if (isNull(this.root)) return;
    const step = Math.max(0, Math.min(dt, 0.1)) * this.timeScale;
    const camLocal = this.root.getTransform().getInvertedWorldTransform().multiplyPoint(cameraWorld);

    for (let i = 0; i < this.active.length; i++) {
      const fx = this.active[i];
      fx.age += step;
      if (fx.age >= fx.duration) {
        this.dispose(fx);
        this.active.splice(i, 1);
        i--;
        continue;
      }
      fx.tick(step, camLocal);
    }
    this.updateCloud(step, cameraWorld);
  }

  destroy(): void {
    this.clear();
    if (!isNull(this.root)) this.root.destroy();
  }

  // ---- Effect builders -----------------------------------------------------------

  private exitSuccess(workerPos: vec3, parentPos: vec3): Fx {
    const fx = new Fx("exit:success", ARROW_FLIGHT + PORTAL_OPEN + PORTAL_HOLD + PORTAL_CLOSE);
    const land = this.landingPoint(workerPos, parentPos);
    const from = parentPos.add(new vec3(0, 3, 0));
    const to = land.add(new vec3(0, 0.4, 0));
    const arcH = 4 + from.distance(to) * 0.15;
    let arrow: SceneObject | null = this.acquire(fx, "arrow");
    let portal: SceneObject | null = null;
    let swirl: SceneObject | null = null;
    this.playSound("ArrowShot");

    const arcAt = (u: number): vec3 => vec3.lerp(from, to, u).add(new vec3(0, arcH * 4 * u * (1 - u), 0));
    fx.tick = (dt, cam) => {
      if (fx.age < ARROW_FLIGHT) {
        if (!arrow) return;
        const u = fx.age / ARROW_FLIGHT;
        const p = arcAt(u);
        const ahead = arcAt(Math.min(1, u + 0.02)).sub(arcAt(Math.max(0, u - 0.02)));
        const tr = arrow.getTransform();
        tr.setLocalPosition(p);
        if (ahead.length > 1e-4) tr.setLocalRotation(quat.rotationFromTo(vec3.up(), ahead.normalize()));
        return;
      }
      if (arrow) {
        this.release(fx, arrow);
        arrow = null;
        portal = this.acquire(fx, "portal");
        portal.getTransform().setLocalPosition(land.add(new vec3(0, PORTAL_LIFT, 0)));
        swirl = portal.getChild(1);
        swirl.enabled = true;
        this.playSound("PortalOpen");
      }
      if (!portal) return;
      const pt = fx.age - ARROW_FLIGHT;
      let s = 1;
      if (pt < PORTAL_OPEN) s = easeOutBack(clamp01(pt / PORTAL_OPEN));
      else if (pt > PORTAL_OPEN + PORTAL_HOLD) s = 1 - clamp01((pt - PORTAL_OPEN - PORTAL_HOLD) / PORTAL_CLOSE);
      const tr = portal.getTransform();
      tr.setLocalScale(uni(Math.max(0.001, s)));
      tr.setLocalRotation(this.yawToward(tr.getLocalPosition(), cam));
      if (swirl) swirl.getTransform().setLocalRotation(quat.angleAxis(-pt * 3.2, vec3.forward()));
    };
    fx.particles = () => (arrow ? 1 : 0) + (portal ? 1 : 0);
    return fx;
  }

  private exitSuccessReduced(workerPos: vec3, parentPos: vec3): Fx {
    const fx = new Fx("exit:success", REDUCED_HOLD);
    const land = this.landingPoint(workerPos, parentPos);
    const portal = this.acquire(fx, "portal");
    const tr = portal.getTransform();
    tr.setLocalPosition(land.add(new vec3(0, PORTAL_LIFT, 0)));
    portal.getChild(1).enabled = false; // no swirl
    this.playSound("PortalOpen");
    fx.tick = (dt, cam) => tr.setLocalRotation(this.yawToward(tr.getLocalPosition(), cam));
    return fx;
  }

  private exitFailed(workerPos: vec3, outcome: ExitOutcome): Fx {
    const fx = new Fx("exit:" + outcome, this.reduced ? REDUCED_HOLD : FAIL_DURATION);
    const marker = this.acquire(fx, outcome === "cancelled" ? "markerCancelled" : "markerFailed");
    const mt = marker.getTransform();
    const markerPos = workerPos.add(new vec3(0, 5, 0));
    mt.setLocalPosition(markerPos);
    this.playSound("WorkerFizzle");

    if (this.reduced) {
      fx.tick = (dt, cam) => mt.setLocalRotation(this.yawToward(markerPos, cam));
      return fx;
    }

    const center = workerPos.add(new vec3(0, 1.6, 0));
    const bits: { obj: SceneObject; vel: vec3 }[] = [];
    for (let i = 0; i < PUFF_BITS; i++) {
      const o = this.acquire(fx, i % 2 === 0 ? "puffGrey" : "puffCoral");
      const a = (i / PUFF_BITS) * Math.PI * 2 + Math.random() * 0.5;
      const sp = 9 + Math.random() * 4;
      bits.push({ obj: o, vel: new vec3(Math.cos(a) * sp, 8 + Math.random() * 5, Math.sin(a) * sp) });
      o.getTransform().setLocalPosition(center);
    }
    fx.tick = (dt, cam) => {
      const t = fx.age;
      const bs = t < 0.3 ? 1 : 1 - clamp01((t - 0.3) / 0.6);
      for (let i = 0; i < bits.length; i++) {
        const b = bits[i];
        if (!b.obj.enabled) continue;
        if (bs <= 0) {
          b.obj.enabled = false;
          continue;
        }
        b.vel = new vec3(b.vel.x * 0.97, b.vel.y - GRAVITY * dt, b.vel.z * 0.97);
        const tr = b.obj.getTransform();
        tr.setLocalPosition(tr.getLocalPosition().add(b.vel.uniformScale(dt)));
        tr.setLocalScale(uni(Math.max(0.001, bs)));
      }
      // Marker: pop in, then droop and sink, then shrink away.
      let ms = t < 0.2 ? easeOutBack(t / 0.2) : 1;
      if (t > 1.0) ms = 1 - clamp01((t - 1.0) / 0.2);
      const droop = clamp01((t - 0.55) / 0.4);
      mt.setLocalScale(uni(Math.max(0.001, ms)));
      mt.setLocalPosition(markerPos.add(new vec3(0, -0.9 * droop, 0)));
      mt.setLocalRotation(this.yawToward(markerPos, cam).multiply(quat.angleAxis(-0.45 * droop, vec3.forward())));
    };
    fx.particles = () => {
      let n = 0;
      for (let i = 0; i < bits.length; i++) if (bits[i].obj.enabled) n++;
      return n;
    };
    return fx;
  }

  private pushOk(parentPos: vec3, remote: string): Fx {
    const fx = new Fx("push:ok", BOLT_DRAW + BOLT_HOLD + BOLT_FADE);
    const pts = this.boltPoints(parentPos);
    const container = this.acquire(fx, "boltContainer");
    const segs = this.layBolt(fx, container, pts, BOLT_SEGMENTS, (i) => "boltAmber");
    for (let i = 0; i < segs.length; i++) segs[i].obj.enabled = false;
    this.showCloud(remote, fx.duration + CLOUD_LINGER);
    this.playSound("PushZap");
    let bounced = false;
    fx.tick = () => {
      const t = fx.age;
      const fade = t > BOLT_DRAW + BOLT_HOLD ? 1 - clamp01((t - BOLT_DRAW - BOLT_HOLD) / BOLT_FADE) : 1;
      for (let i = 0; i < segs.length; i++) {
        const show = t >= (i / segs.length) * BOLT_DRAW;
        if (segs[i].obj.enabled !== show) segs[i].obj.enabled = show;
        const w = Math.max(0.001, fade);
        segs[i].obj.getTransform().setLocalScale(new vec3(w, segs[i].len, w));
      }
      if (!bounced && t >= BOLT_DRAW) {
        bounced = true;
        this.cloudBounce = 0;
      }
    };
    fx.particles = () => {
      let n = 0;
      for (let i = 0; i < segs.length; i++) if (segs[i].obj.enabled) n++;
      return n;
    };
    return fx;
  }

  private pushFailed(parentPos: vec3): Fx {
    const DRAW = 0.15;
    const HOLD = 0.25;
    const DROP = 0.45;
    const fx = new Fx("push:failed", DRAW + HOLD + DROP);
    const pts = this.boltPoints(parentPos).slice(0, BOLT_SEGMENTS / 2 + 1);
    const container = this.acquire(fx, "boltContainer");
    const segs = this.layBolt(fx, container, pts, pts.length - 1, (i) => (i % 2 === 0 ? "boltCoral" : "boltGrey"));
    for (let i = 0; i < segs.length; i++) segs[i].obj.enabled = false;
    this.showCloud("push failed", fx.duration + CLOUD_LINGER);
    this.playSound("WorkerFizzle");
    const ct = container.getTransform();
    fx.tick = () => {
      const t = fx.age;
      for (let i = 0; i < segs.length; i++) {
        const show = t >= (i / segs.length) * DRAW;
        if (segs[i].obj.enabled !== show) segs[i].obj.enabled = show;
      }
      if (t > DRAW + HOLD) {
        const d = t - DRAW - HOLD;
        ct.setLocalPosition(new vec3(0, -0.5 * GRAVITY * d * d, 0));
        const s = Math.max(0.001, 1 - clamp01(d / DROP));
        for (let i = 0; i < segs.length; i++) segs[i].obj.getTransform().setLocalScale(new vec3(s, segs[i].len * s, s));
      }
    };
    fx.particles = () => {
      let n = 0;
      for (let i = 0; i < segs.length; i++) if (segs[i].obj.enabled) n++;
      return n;
    };
    return fx;
  }

  private rainEffect(kind: "pull" | "clone", targetPos: vec3 | null, ok: boolean, remote: string, wholeCity: boolean): void {
    const name = remote || "origin";
    const fxName = kind + (ok ? ":ok" : ":failed");
    const failLabel = kind + " failed";
    if (this.reduced) {
      this.start(new Fx(fxName, REDUCED_HOLD));
      this.showCloud(ok ? "↓ pulled from " + name : failLabel, REDUCED_HOLD);
      this.playSound(ok ? "PullRain" : "WorkerFizzle");
      return;
    }
    const to = (targetPos ? targetPos : vec3.zero()).add(new vec3(0, 0.4, 0));
    if (!ok) {
      this.start(this.rainFailed(fxName, to, failLabel));
      return;
    }
    this.start(wholeCity ? this.rainCity(fxName, name) : this.rainOnto(fxName, to, name));
  }

  private rainOnto(fxName: string, to: vec3, remote: string): Fx {
    return this.rain(fxName, remote, PULL_DROPS, PULL_PERIOD, PULL_WINDOW, () => {
      const a = Math.random() * Math.PI * 2;
      const b = Math.random() * Math.PI * 2;
      const ra = Math.random() * 1.8;
      const rb = Math.random() * 1.1;
      return [
        CLOUD_BOTTOM.add(new vec3(Math.cos(a) * ra, 0, Math.sin(a) * ra * 0.5)),
        to.add(new vec3(Math.cos(b) * rb, 0, Math.sin(b) * rb)),
      ];
    });
  }

  private rainCity(fxName: string, remote: string): Fx {
    return this.rain(fxName, remote, CLONE_DROPS, CLONE_PERIOD, CLONE_WINDOW, () => {
      // Over the whole city, Compact or Enlarged (Compact: 16 x 11.5 half-extents, as before).
      const fp = cityFootprint();
      const x = (Math.random() * 2 - 1) * (fp.w / 2 - (17.5 - CITY_HALF_X));
      const z = (Math.random() * 2 - 1) * (fp.d / 2 - (12.5 - CITY_HALF_Z));
      return [new vec3(x, 20, z), new vec3(x, 0.3, z)];
    });
  }

  /** Recycled drops: drop i starts at i * period / count and repeats every `period` while inside `window`. */
  private rain(fxName: string, remote: string, count: number, period: number, window: number, pick: () => vec3[]): Fx {
    const fx = new Fx(fxName, window + period);
    const drops: { obj: SceneObject; cycle: number; from: vec3; to: vec3 }[] = [];
    for (let i = 0; i < count; i++) {
      const o = this.acquire(fx, "drop");
      o.enabled = false;
      drops.push({ obj: o, cycle: -1, from: vec3.zero(), to: vec3.zero() });
    }
    this.showCloud(remote, fx.duration + CLOUD_LINGER);
    this.playSound("PullRain");
    fx.tick = () => {
      for (let i = 0; i < drops.length; i++) {
        const d = drops[i];
        const local = fx.age - (i / count) * period;
        const cycle = local >= 0 ? Math.floor(local / period) : -1;
        const cycleStart = (i / count) * period + cycle * period;
        const alive = cycle >= 0 && cycleStart < window;
        if (d.obj.enabled !== alive) d.obj.enabled = alive;
        if (!alive) continue;
        if (cycle !== d.cycle) {
          d.cycle = cycle;
          const p = pick();
          d.from = p[0];
          d.to = p[1];
        }
        const u = (local - cycle * period) / period;
        const e = 0.5 * u + 0.5 * u * u; // a little acceleration
        d.obj.getTransform().setLocalPosition(vec3.lerp(d.from, d.to, e));
      }
    };
    fx.particles = () => {
      let n = 0;
      for (let i = 0; i < drops.length; i++) if (drops[i].obj.enabled) n++;
      return n;
    };
    return fx;
  }

  private rainFailed(fxName: string, to: vec3, label: string): Fx {
    const fx = new Fx(fxName, FAIL_DURATION);
    const drops: { obj: SceneObject; from: vec3; mid: vec3 }[] = [];
    for (let i = 0; i < 3; i++) {
      const o = this.acquire(fx, "drop");
      const from = CLOUD_BOTTOM.add(new vec3((i - 1) * 1.2, 0, 0));
      const end = to.add(new vec3((i - 1) * 1.0, 0, 0));
      drops.push({ obj: o, from: from, mid: vec3.lerp(from, end, 0.5) });
      o.getTransform().setLocalPosition(from);
    }
    this.showCloud(label, fx.duration + CLOUD_LINGER);
    this.playSound("WorkerFizzle");
    fx.tick = () => {
      const t = fx.age;
      for (let i = 0; i < drops.length; i++) {
        const d = drops[i];
        const u = easeOutCubic(clamp01((t - i * 0.08) / 0.6));
        const tr = d.obj.getTransform();
        tr.setLocalPosition(vec3.lerp(d.from, d.mid, u));
        tr.setLocalScale(uni(Math.max(0.001, 1 - clamp01((t - 0.9) / 0.3))));
      }
    };
    fx.particles = () => drops.length;
    return fx;
  }

  // ---- Effect helpers ------------------------------------------------------------

  private start(fx: Fx): void {
    while (this.active.length >= MAX_ACTIVE) this.dispose(this.active.shift() as Fx);
    this.active.push(fx);
    this.pushLog(this.effectLog, fx.name);
  }

  private dispose(fx: Fx): void {
    for (let i = 0; i < fx.held.length; i++) this.returnToPool(fx.held[i]);
    fx.held = [];
  }

  private pushLog(log: string[], entry: string): void {
    log.push(entry);
    if (log.length > LOG_CAP) log.splice(0, log.length - LOG_CAP);
  }

  /** Beside the worker, on the side facing the parent. */
  private landingPoint(workerPos: vec3, parentPos: vec3): vec3 {
    let dir = new vec3(parentPos.x - workerPos.x, 0, parentPos.z - workerPos.z);
    dir = dir.length > 0.01 ? dir.normalize() : new vec3(1, 0, 0);
    return new vec3(workerPos.x + dir.x * LAND_OFFSET, 0, workerPos.z + dir.z * LAND_OFFSET);
  }

  private yawToward(pos: vec3, camLocal: vec3): quat {
    return quat.angleAxis(Math.atan2(camLocal.x - pos.x, camLocal.z - pos.z), vec3.up());
  }

  /** Zig-zag points from above the parent to the bottom of the cloud. */
  private boltPoints(parentPos: vec3): vec3[] {
    const start = parentPos.add(new vec3(0, 4, 0));
    const end = CLOUD_BOTTOM;
    const path = end.sub(start);
    let side = path.cross(vec3.up());
    side = side.length > 0.01 ? side.normalize() : new vec3(1, 0, 0);
    const pts: vec3[] = [];
    for (let i = 0; i <= BOLT_SEGMENTS; i++) {
      const jog = i === 0 || i === BOLT_SEGMENTS ? 0 : (i % 2 === 1 ? 1 : -1) * BOLT_JOG;
      pts.push(vec3.lerp(start, end, i / BOLT_SEGMENTS).add(side.uniformScale(jog)));
    }
    return pts;
  }

  private layBolt(fx: Fx, container: SceneObject, pts: vec3[], count: number, kindAt: (i: number) => string): { obj: SceneObject; len: number }[] {
    const segs: { obj: SceneObject; len: number }[] = [];
    for (let i = 0; i < count; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const d = b.sub(a);
      const len = Math.max(0.05, d.length);
      const o = this.acquire(fx, kindAt(i), container);
      const tr = o.getTransform();
      tr.setLocalPosition(vec3.lerp(a, b, 0.5));
      tr.setLocalRotation(quat.rotationFromTo(vec3.up(), d.normalize()));
      tr.setLocalScale(new vec3(1, len, 1));
      segs.push({ obj: o, len: len });
    }
    return segs;
  }

  // ---- Cloud ---------------------------------------------------------------------

  private showCloud(label: string, holdSec: number): void {
    this.cloudLabel = label;
    this.labelText.text = label;
    this.cloudLinger = Math.max(this.cloudLinger, holdSec);
    if (this.reduced) this.cloudScale = 1;
    this.cloud.enabled = true;
    this.labelRoot.enabled = true;
  }

  private updateCloud(dt: number, cameraWorld: vec3): void {
    if (isNull(this.cloud)) return;
    this.cloudTime += dt;
    if (this.cloudLinger > 0) this.cloudLinger = Math.max(0, this.cloudLinger - dt);
    const visible = this.cloudLinger > 0;
    const target = visible ? 1 : 0;
    if (this.reduced) this.cloudScale = target;
    else this.cloudScale += (target - this.cloudScale) * Math.min(1, dt * 6);
    if (!visible && this.cloudScale < 0.02) {
      this.cloudScale = 0;
      if (this.cloud.enabled) this.cloud.enabled = false;
      if (this.labelRoot.enabled) this.labelRoot.enabled = false;
      this.cloudBounce = -1;
      return;
    }
    if (!this.cloud.enabled) this.cloud.enabled = true;
    if (this.labelRoot.enabled !== visible) this.labelRoot.enabled = visible;

    let bounce = 0;
    if (this.cloudBounce >= 0) {
      this.cloudBounce += dt;
      bounce = Math.sin(clamp01(this.cloudBounce / 0.35) * Math.PI) * 0.18;
      if (this.cloudBounce > 0.35) this.cloudBounce = -1;
    }
    const bob = this.reduced ? 0 : Math.sin(this.cloudTime * 1.3) * 0.3;
    const ct = this.cloud.getTransform();
    ct.setLocalPosition(CLOUD_POS.add(new vec3(0, bob + bounce * 2, 0)));
    ct.setLocalScale(new vec3(this.cloudScale * (1 + bounce), this.cloudScale * (1 - bounce * 0.5), this.cloudScale * (1 + bounce)));

    if (visible) {
      const lt = this.labelRoot.getTransform();
      const pos = lt.getWorldPosition();
      const dir = cameraWorld.sub(pos);
      if (dir.length > 0.0001) lt.setWorldRotation(quat.lookAt(dir.normalize(), vec3.up()));
    }
  }

  // ---- Pool ----------------------------------------------------------------------

  private acquire(fx: Fx, kind: string, parent?: SceneObject): SceneObject {
    const pool = this.pools[kind] || (this.pools[kind] = []);
    let o: SceneObject | null = null;
    while (pool.length > 0 && !o) {
      const c = pool.pop() as SceneObject;
      if (!isNull(c)) o = c;
    }
    if (!o) o = this.build(kind);
    o.setParent(parent || this.root);
    const tr = o.getTransform();
    tr.setLocalPosition(vec3.zero());
    tr.setLocalRotation(quat.quatIdentity());
    tr.setLocalScale(vec3.one());
    o.enabled = true;
    fx.held.push({ kind: kind, obj: o });
    return o;
  }

  /** Return one held object to its pool early. */
  private release(fx: Fx, o: SceneObject): void {
    for (let i = 0; i < fx.held.length; i++) {
      if (fx.held[i].obj !== o) continue;
      this.returnToPool(fx.held[i]);
      fx.held.splice(i, 1);
      return;
    }
  }

  private returnToPool(h: Held): void {
    if (isNull(h.obj)) return;
    h.obj.enabled = false;
    if (!isNull(this.poolHolder)) h.obj.setParent(this.poolHolder);
    (this.pools[h.kind] || (this.pools[h.kind] = [])).push(h.obj);
  }

  private build(kind: string): SceneObject {
    switch (kind) {
      case "drop":
        return this.meshObj("RainDrop", (p) => p.box(0, 0, 0, 0.09, 0.26, 0.09, DROP_BLUE));
      case "puffGrey":
        return this.meshObj("PuffBit", (p) => p.box(0, 0, 0, 0.24, 0.24, 0.24, Palette.paleGrey));
      case "puffCoral":
        return this.meshObj("PuffBit", (p) => p.lathe(sphereProfile(0.26, 5), 8, Palette.coral));
      case "boltAmber":
        return this.meshObj("BoltSegment", (p) => { p.shade = false; p.box(0, 0, 0, 0.13, 0.5, 0.13, Palette.amberGlow); });
      case "boltCoral":
        return this.meshObj("BoltSegment", (p) => { p.shade = false; p.box(0, 0, 0, 0.13, 0.5, 0.13, Palette.coral); });
      case "boltGrey":
        return this.meshObj("BoltSegment", (p) => { p.shade = false; p.box(0, 0, 0, 0.13, 0.5, 0.13, Palette.paleGrey); });
      case "boltContainer":
        return makeChild(this.poolHolder, "PushBolt");
      case "arrow":
        return this.buildArrow();
      case "portal":
        return this.buildPortal();
      case "markerFailed":
        return this.buildMarker(Palette.coral);
      case "markerCancelled":
        return this.buildMarker(Palette.paleGrey);
    }
    return makeChild(this.poolHolder, kind);
  }

  private meshObj(name: string, fill: (p: MeshPart) => void, parent?: SceneObject): SceneObject {
    const o = makeChild(parent || this.poolHolder, name);
    const part = new MeshPart();
    fill(part);
    part.attachTo(o, this.material);
    return o;
  }

  /** Suction-cup toy arrow built along +Y (tip at +Y). */
  private buildArrow(): SceneObject {
    return this.meshObj("ToyArrow", (p) => {
      p.box(0, 0, 0, 0.07, 1.4, 0.07, Palette.amber);
      p.lathe(roundedCylinderProfile(0.34, 0.22, 0, 0.1, 3), 12, Palette.coral, 0, 1.38, 0);
      p.box(0, -1.15, 0, 0.32, 0.26, 0.02, Palette.mint);
      p.box(0, -1.15, 0, 0.02, 0.26, 0.32, Palette.mint);
    });
  }

  /** Upright ring facing +Z with a swirl child (child 1) that spins around Z. */
  private buildPortal(): SceneObject {
    const portal = makeChild(this.poolHolder, "ExitPortal");
    const ring = this.meshObj("Ring", (p) => {
      p.lathe(torusProfile(PORTAL_R, 0.28, 10), 32, Palette.mint);
      p.lathe(torusProfile(PORTAL_R - 0.42, 0.1, 6), 32, TEAL);
    }, portal);
    ring.getTransform().setLocalRotation(quat.angleAxis(Math.PI / 2, vec3.right()));
    this.meshObj("Swirl", (p) => {
      const cols: RGBA[] = [Palette.mint, TEAL, Palette.white, Palette.skyBlue];
      for (let i = 0; i < 7; i++) {
        const a = i * 1.15;
        const r = 0.35 + i * 0.2;
        const s = 0.1 + i * 0.015;
        p.box(Math.cos(a) * r, Math.sin(a) * r, 0, s, s, s, cols[i % cols.length]);
      }
    }, portal);
    return portal;
  }

  /** A chunky "X" on a short stem, facing +Z. */
  private buildMarker(color: RGBA): SceneObject {
    const marker = makeChild(this.poolHolder, "ExitFailMarker");
    const a = this.meshObj("BarA", (p) => p.box(0, 0, 0, 0.22, 1.0, 0.12, color), marker);
    a.getTransform().setLocalRotation(quat.angleAxis(Math.PI / 4, vec3.forward()));
    const b = this.meshObj("BarB", (p) => p.box(0, 0, 0, 0.22, 1.0, 0.12, color), marker);
    b.getTransform().setLocalRotation(quat.angleAxis(-Math.PI / 4, vec3.forward()));
    this.meshObj("Stem", (p) => p.box(0, -2.0, 0, 0.05, 1.0, 0.05, mixColor(color, Palette.paleGrey, 0.5)), marker);
    return marker;
  }

  private buildCloud(): SceneObject {
    const blobs = [
      [0, 0, 0, 1.9],
      [-1.9, -0.35, 0.2, 1.4],
      [1.95, -0.25, 0, 1.5],
      [-0.9, 0.85, -0.3, 1.3],
      [1.0, 0.95, 0.2, 1.2],
      [0.1, -0.6, 0.8, 1.25],
    ];
    const cloud = this.meshObj("RemoteCloud", (p) => {
      for (let i = 0; i < blobs.length; i++) {
        const b = blobs[i];
        p.lathe(sphereProfile(b[3], 8), 14, Palette.white, b[0], b[1], b[2], (x, y) => (b[1] + y < -0.9 ? Palette.paleGrey : null));
      }
    }, this.root);
    cloud.getTransform().setLocalPosition(CLOUD_POS);
    return cloud;
  }

  private buildLabel(): { root: SceneObject; text: Text } {
    const root = global.scene.createSceneObject("RemoteCloudLabel");
    root.setParent(this.root);
    root.layer = this.root.layer;
    root.getTransform().setLocalPosition(LABEL_POS);
    new CanvasController(root).ensure(new vec2(LABEL_W, LABEL_H));
    const plate = makeCardRect(obj(root, "Plate"), LABEL_W, LABEL_H, { color: LABEL_FILL, border: true, cornerRadius: 0.6 });
    plate.borderSize = 0.07;
    plate.borderColor = LABEL_BORDER;
    plate.initialize();
    const col = flexColumn(contentHost(root), LABEL_W, LABEL_H, { justify: FlexJustify.Center, align: FlexAlign.Center });
    const text = dynamicText(col, "", "Caption", LABEL_W - 0.8, LABEL_H, new vec4(1, 1, 1, 1));
    applyTextRole(text, "Caption", LABEL_VIEW_DIST);
    text.horizontalOverflow = HorizontalOverflow.Shrink;
    this.setLayer(root, root.layer);
    return { root: root, text: text };
  }

  private buildAudio(): void {
    const host = makeChild(this.root, "EffectsAudio");
    const names = Object.keys(SFX);
    for (let n = 0; n < names.length; n++) {
      const list: AudioComponent[] = [];
      for (let v = 0; v < VOICES_PER_SOUND; v++) {
        try {
          const audio = host.createComponent("Component.AudioComponent") as AudioComponent;
          audio.audioTrack = SFX[names[n]];
          audio.volume = SOUND_VOLUME;
          try {
            audio.playbackMode = Audio.PlaybackMode.LowLatency;
          } catch (e) {
            // Not available outside Specs; the default mode is fine.
          }
          list.push(audio);
        } catch (e) {
          print("[ThinkingGlassesEffects] could not create audio for " + names[n] + ": " + e);
        }
      }
      this.voices[names[n]] = list;
    }
  }

  private setLayer(parent: SceneObject, layer: LayerSet): void {
    for (let i = 0; i < parent.getChildrenCount(); i++) {
      const child = parent.getChild(i);
      child.layer = layer;
      this.setLayer(child, layer);
    }
  }
}
