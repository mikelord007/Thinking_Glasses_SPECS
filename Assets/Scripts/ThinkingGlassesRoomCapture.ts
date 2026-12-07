/**
 * ThinkingGlassesRoomCapture - one frozen look at the room, and what can honestly be
 * measured at the centre of it.
 *
 * Owns: one colour-camera frame (copied, so it no longer changes), the depth frame taken
 * right after it (with its camera and pose), a world-query session for the surface
 * orientation, the measurement at the centre of the picture, and the JPEG encoding of
 * the frame.
 *
 * Sensors, and where they deliver (checked in Lens Studio 5.25 Preview "SPECS 27"):
 *  - colour camera: Preview gives frames of its simulated room; glasses give the real
 *    camera (Left_Color there, the camera the depth is computed from).
 *  - depth (DepthModule): distance to the centre of the picture. Preview: from the simulated room.
 *  - world query: surface normal at the centre of the picture, i.e. its orientation.
 * A value is reported only when it was measured. A sample picture (camera gave nothing,
 * or a test picture) gets nothing measured.
 *
 * Expects: update() every frame while in use (the camera frame is copied there, never
 * inside the camera callback), release() when the picture is no longer needed.
 * Must not: keep the camera or depth running after its frame, or send anything.
 */

import { InstructionAttachment, SurfaceOrientation } from "./ThinkingGlassesProtocol";

const CAMERA_TIMEOUT_SEC = 3;
const DEPTH_TIMEOUT_SEC = 3;
const FRAME_MAX_SIDE = 1024;
/** Base64 length above which the frame is encoded again at a lower quality (~600 KB of JPEG). */
const FRAME_MAX_B64 = 800000;
const HORIZONTAL_COS = Math.cos((20 * Math.PI) / 180);
const VERTICAL_COS = Math.cos((70 * Math.PI) / 180);

export type CaptureSource = "glasses" | "preview";

/** What was measured at the centre of the picture (only what was measured). */
export interface Measurement {
  distanceCm?: number;
  surface?: SurfaceOrientation;
  /** The world query for the surface has not answered yet. */
  surfacePending: boolean;
  notes: string[];
}

interface DepthSnapshot {
  data: Float32Array;
  camera: DeviceCamera;
  /** Device reference -> world. */
  pose: mat4;
}

export class RoomCapture {
  readonly source: CaptureSource = global.deviceInfoSystem.isEditor() ? "preview" : "glasses";
  /** The picture, the depth or the surface of the current measurement changed. */
  onChange: (() => void) | null = null;

  private readonly cameraId: CameraModule.CameraId = global.deviceInfoSystem.isEditor()
    ? CameraModule.CameraId.Default_Color
    : CameraModule.CameraId.Left_Color;
  private cameraTexture: Texture | null = null;
  private cameraRegistration: EventRegistration | null = null;
  private frameArrived: boolean = false;
  private waitingSec: number = -1; // >= 0 while waiting for the camera

  private frozen: Texture | null = null;
  private width: number = 1;
  private height: number = 1;
  private fromCamera: boolean = false;
  private pictureNote: string = "";
  private colorCamera: DeviceCamera | null = null;

  private depthSession: DepthFrameSession | null = null;
  private depthRegistration: EventRegistration | null = null;
  private depth: DepthSnapshot | null = null;
  private depthWaitSec: number = -1; // >= 0 while waiting for the depth frame after the picture
  private depthNote: string = "";

  private hitSession: HitTestSession | null = null;
  private generation: number = 0;
  private surfaceKey: string = "";
  private surface: { orientation?: SurfaceOrientation; note: string; pending: boolean } = { note: "", pending: false };

  /** Take a new picture with the camera; `fallback` stands in, labelled, when the camera gives none. */
  freeze(fallback: Texture): void {
    this.forget();
    this.fallback = fallback;
    try {
      if (!this.cameraTexture) {
        const cameraModule = require("LensStudio:CameraModule") as CameraModule;
        const request = CameraModule.createCameraRequest();
        request.cameraId = this.cameraId;
        this.cameraTexture = cameraModule.requestCamera(request);
      }
      const provider = this.cameraTexture.control as CameraTextureProvider;
      this.frameArrived = false;
      this.cameraRegistration = provider.onNewFrame.add(() => {
        this.frameArrived = true;
      });
      this.waitingSec = 0;
      this.startDepth();
      this.startHitSession();
    } catch (err) {
      print("[ThinkingGlasses] camera unavailable: " + err);
      this.useSample(fallback, "Camera unavailable: a sample picture, nothing measured");
    }
  }

  /** Use a given picture (tests, or a sample when the camera gives nothing). Nothing is measured on it. */
  useSample(texture: Texture, note: string): void {
    this.forget();
    this.adopt(texture);
    this.fromCamera = false;
    this.pictureNote = note;
    this.changed();
  }

  /** Stop listening to every sensor. The frozen picture stays readable. */
  release(): void {
    this.stopCameraListener();
    this.stopDepth();
    if (this.hitSession) {
      try {
        this.hitSession.stop();
      } catch (err) {
        // already stopped
      }
      this.hitSession = null;
    }
    this.waitingSec = -1;
    this.depthWaitSec = -1;
  }

  update(dt: number): void {
    if (this.waitingSec >= 0) {
      if (this.frameArrived && this.cameraTexture) {
        this.waitingSec = -1;
        this.stopCameraListener();
        try {
          this.adopt(this.cameraTexture);
          this.fromCamera = true;
          this.pictureNote = this.source === "preview" ? "Lens Studio Preview: a simulated room, not a real camera" : "One frozen frame of the glasses camera";
          try {
            this.colorCamera = global.deviceInfoSystem.getTrackingCameraForId(this.cameraId);
          } catch (err) {
            this.colorCamera = null;
          }
          this.depthWaitSec = this.depthSession ? 0 : -1;
        } catch (err) {
          print("[ThinkingGlasses] camera frame could not be frozen: " + err);
          this.useSample(this.fallback as Texture, "The camera frame could not be kept: a sample picture");
          return;
        }
        this.changed();
      } else {
        this.waitingSec += dt;
        if (this.waitingSec > CAMERA_TIMEOUT_SEC && this.fallback) {
          // On the glasses dictation can hold the camera without Extended Permissions.
          this.useSample(this.fallback, "The camera gave no picture: a sample picture, nothing measured");
        }
      }
    }
    if (this.depthWaitSec >= 0) {
      this.depthWaitSec += dt;
      if (this.depthWaitSec > DEPTH_TIMEOUT_SEC) {
        this.depthWaitSec = -1;
        this.stopDepth();
        this.depthNote = "No depth frame: distance and surface not measured";
        this.changed();
      }
    }
  }

  isWaiting(): boolean {
    return this.waitingSec >= 0;
  }
  getTexture(): Texture | null {
    return this.waitingSec >= 0 ? null : this.frozen;
  }
  getAspect(): number {
    return this.height > 0 ? this.width / this.height : 1.5;
  }
  isFromCamera(): boolean {
    return this.fromCamera;
  }
  hasDepth(): boolean {
    return this.depth !== null;
  }
  getPictureNote(): string {
    return this.pictureNote;
  }

  /** Everything known about the centre of the picture now. Starts the surface query once depth is in. */
  measureCentre(): Measurement | null {
    if (!this.frozen || this.waitingSec >= 0) return null;
    const m: Measurement = { surfacePending: false, notes: [] };
    if (!this.fromCamera) {
      m.notes.push(this.pictureNote);
      return m;
    }
    if (this.source === "preview") m.notes.push("Lens Studio Preview: picture and measurements come from a simulated room");
    if (!this.depth || !this.colorCamera) {
      if (this.depthWaitSec >= 0) m.notes.push("Measuring depth…");
      else m.notes.push(this.depthNote || "No depth: distance and surface not measured");
      return m;
    }
    const centre = this.pointAt(0.5, 0.5, 0);
    if (!centre) {
      m.notes.push("No depth at the centre of the picture: distance and surface not measured");
      return m;
    }
    m.distanceCm = Math.round(centre.length);
    m.notes.push("Distance and surface are measured at the centre of the picture");
    this.querySurface(centre);
    if (this.surface.pending) m.surfacePending = true;
    else if (this.surface.orientation) m.surface = this.surface.orientation;
    else if (this.surface.note) m.notes.push(this.surface.note);
    return m;
  }

  /** JPEG of the whole picture (downscaled). */
  async encode(): Promise<InstructionAttachment> {
    if (!this.frozen) throw new Error("no picture");
    const provider = this.frozen.control as ProceduralTextureProvider;
    const frameTexture = scaledCopy(provider, 0, 0, this.width, this.height, FRAME_MAX_SIDE);
    let frameData = await encodeJpeg(frameTexture, CompressionQuality.IntermediateQuality);
    if (frameData.length > FRAME_MAX_B64) frameData = await encodeJpeg(frameTexture, CompressionQuality.LowQuality);
    return { kind: "frame", mime: "image/jpeg", data: frameData, width: frameTexture.getWidth(), height: frameTexture.getHeight() };
  }

  // ---- Private --------------------------------------------------------------

  private fallback: Texture | null = null;

  private forget(): void {
    this.release();
    this.generation++;
    this.frozen = null;
    this.fromCamera = false;
    this.colorCamera = null;
    this.depth = null;
    this.depthNote = "";
    this.surfaceKey = "";
    this.surface = { note: "", pending: false };
  }

  private changed(): void {
    if (this.onChange) this.onChange();
  }

  private adopt(source: Texture): void {
    // A procedural copy: its pixels can be read, and it no longer changes.
    this.frozen = ProceduralTextureProvider.createFromTexture(source);
    this.width = this.frozen.getWidth();
    this.height = this.frozen.getHeight();
  }

  private stopCameraListener(): void {
    if (this.cameraTexture && this.cameraRegistration) {
      (this.cameraTexture.control as CameraTextureProvider).onNewFrame.remove(this.cameraRegistration);
    }
    this.cameraRegistration = null;
  }

  private startDepth(): void {
    try {
      const depthModule = require("LensStudio:DepthModule") as DepthModule;
      const session = depthModule.createDepthFrameSession();
      this.depthRegistration = session.onNewFrame.add((data: DepthFrameData) => this.onDepthFrame(data));
      session.start();
      this.depthSession = session;
    } catch (err) {
      print("[ThinkingGlasses] depth unavailable: " + err);
      this.depthSession = null;
      this.depthNote = "Depth unavailable: distance and surface not measured";
    }
  }

  private onDepthFrame(data: DepthFrameData): void {
    // Only the first depth frame after the picture was taken belongs to it.
    if (this.depthWaitSec < 0 || !this.fromCamera || this.depth) return;
    try {
      const m = data.toWorldTrackingOriginFromDeviceRef;
      this.depth = {
        data: data.depthFrame.slice(),
        camera: data.deviceCamera,
        pose: mat4.fromColumns(m.column0, m.column1, m.column2, m.column3),
      };
    } catch (err) {
      print("[ThinkingGlasses] depth frame could not be kept: " + err);
      this.depthNote = "Depth frame unreadable: distance and surface not measured";
    }
    this.depthWaitSec = -1;
    this.stopDepth();
    this.changed();
  }

  private stopDepth(): void {
    const session = this.depthSession;
    this.depthSession = null;
    if (!session) return;
    try {
      if (this.depthRegistration) session.onNewFrame.remove(this.depthRegistration);
      session.stop();
    } catch (err) {
      // already stopped
    }
    this.depthRegistration = null;
  }

  private startHitSession(): void {
    try {
      const worldQuery = require("LensStudio:WorldQueryModule") as WorldQueryModule;
      this.hitSession = worldQuery.createHitTestSession();
      this.hitSession.start();
    } catch (err) {
      print("[ThinkingGlasses] world query unavailable: " + err);
      this.hitSession = null;
    }
  }

  /** Device-reference point seen at camera uv (top-left origin); `forceDepth` > 0 uses that z-depth instead of the measured one. */
  private pointAt(cu: number, cv: number, forceDepth: number): vec3 | null {
    const depth = this.depth;
    const colour = this.colorCamera;
    if (!depth || !colour) return null;
    const u = Math.max(0, Math.min(1, cu));
    const v = Math.max(0, Math.min(1, cv));
    const duv = depth.camera.project(colour.unproject(new vec2(u, v), 100));
    if (!(duv.x >= 0 && duv.x <= 1 && duv.y >= 0 && duv.y <= 1)) return null;
    if (forceDepth > 0) return depth.camera.unproject(duv, forceDepth);
    const w = Math.round(depth.camera.resolution.x);
    const h = Math.round(depth.camera.resolution.y);
    const px = Math.min(w - 1, Math.floor(duv.x * w));
    const py = Math.min(h - 1, Math.floor(duv.y * h));
    const samples: number[] = [];
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const x = px + dx;
        const y = py + dy;
        if (x < 0 || y < 0 || x >= w || y >= h) continue;
        const d = depth.data[x + y * w];
        if (d > 0 && isFinite(d)) samples.push(d);
      }
    }
    if (samples.length < 5) return null;
    samples.sort((a, b) => a - b);
    return depth.camera.unproject(duv, samples[Math.floor(samples.length / 2)]);
  }

  /** Ask the world query along the ray to the measured point; its normal gives the orientation. */
  private querySurface(centreDevice: vec3): void {
    const key = "" + this.generation;
    if (key === this.surfaceKey) return;
    this.surfaceKey = key;
    const depth = this.depth as DepthSnapshot;
    if (!this.hitSession) {
      this.surface = { note: "World query unavailable: surface not measured", pending: false };
      return;
    }
    const origin = depth.pose.multiplyPoint(vec3.zero());
    const target = depth.pose.multiplyPoint(centreDevice);
    const distance = target.distance(origin);
    const end = origin.add(target.sub(origin).normalize().uniformScale(distance + 30));
    this.surface = { note: "", pending: true };
    const generation = this.generation;
    try {
      this.hitSession.hitTest(origin, end, (hit) => {
        if (generation !== this.generation || key !== this.surfaceKey) return;
        if (!hit) {
          this.surface = { note: "Surface not measured: no world-query hit (the spot may be out of view now)", pending: false };
        } else if (hit.position.distance(target) > Math.max(8, 0.1 * distance)) {
          this.surface = { note: "Surface not measured: world query and depth disagree", pending: false };
        } else {
          const up = Math.abs(hit.normal.normalize().dot(vec3.up()));
          this.surface = { orientation: up >= HORIZONTAL_COS ? "horizontal" : up <= VERTICAL_COS ? "vertical" : "sloped", note: "", pending: false };
        }
        this.changed();
      });
    } catch (err) {
      this.surface = { note: "Surface not measured: " + err, pending: false };
    }
  }

}

/** A copy of a pixel box, scaled down (nearest pixel) so its longer side is at most `maxSide`. */
function scaledCopy(source: ProceduralTextureProvider, x: number, y: number, w: number, h: number, maxSide: number): Texture {
  const data = new Uint8Array(w * h * 4);
  source.getPixels(x, y, w, h, data);
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const tw = Math.max(1, Math.round(w * scale));
  const th = Math.max(1, Math.round(h * scale));
  let out = data;
  if (tw !== w || th !== h) {
    out = new Uint8Array(tw * th * 4);
    for (let ty = 0; ty < th; ty++) {
      const sy = Math.min(h - 1, Math.floor(((ty + 0.5) * h) / th));
      for (let tx = 0; tx < tw; tx++) {
        const sx = Math.min(w - 1, Math.floor(((tx + 0.5) * w) / tw));
        const s = (sx + sy * w) * 4;
        const t = (tx + ty * tw) * 4;
        out[t] = data[s];
        out[t + 1] = data[s + 1];
        out[t + 2] = data[s + 2];
        out[t + 3] = 255;
      }
    }
  }
  const texture = ProceduralTextureProvider.createWithFormat(tw, th, TextureFormat.RGBA8Unorm);
  (texture.control as ProceduralTextureProvider).setPixels(0, 0, tw, th, out);
  return texture;
}

function encodeJpeg(texture: Texture, quality: CompressionQuality): Promise<string> {
  return new Promise((resolve, reject) => {
    Base64.encodeTextureAsync(texture, (data) => resolve(data), () => reject(new Error("JPEG encoding failed")), quality, EncodingType.Jpg);
  });
}
