/**
 * ThinkingGlassesColorSampler - freezes one picture of the room and reads the
 * colour of a small patch of it.
 *
 * In Lens Studio the picture is a labelled sample room (real pixels, fixed
 * picture). On the glasses it is one frame of the colour camera. If the camera
 * cannot be used the sample picture is shown instead and the note says so.
 *
 * Expects: nothing from the scene. Only the sampled colour ever leaves here.
 * Must not: keep the camera running after its one frame, or send the picture
 * anywhere.
 */

const PATCH_PX = 7; // side of the averaged patch

export interface FrozenRoom {
  texture: Texture;
  note: string;
}

export class ColorSampler {
  private frozen: Texture | null = null;
  private width: number = 1;
  private height: number = 1;

  /**
   * Freeze a picture. Returns at once with what can be shown now; when the camera
   * delivers its frame a moment later, `onCamera` gets the real one.
   */
  freeze(fixture: Texture, onCamera: (texture: Texture, note: string) => void): FrozenRoom {
    if (!global.deviceInfoSystem.isEditor()) {
      try {
        this.requestCameraFrame(onCamera);
        // Until the frame arrives the sample picture stands in, labelled.
        this.adopt(fixture);
        return { texture: this.frozen as Texture, note: "Waiting for the camera…" };
      } catch (err) {
        print("[ThinkingGlasses] colour camera unavailable: " + err);
        this.adopt(fixture);
        return { texture: this.frozen as Texture, note: "Camera unavailable: this is a sample picture" };
      }
    }
    this.adopt(fixture);
    return { texture: this.frozen as Texture, note: "Preview: a sample room picture (the glasses use the camera)" };
  }

  getAspect(): number {
    return this.height > 0 ? this.width / this.height : 1.5;
  }

  /** Average colour (0..1) of a small patch centred on (u, v), v up. Null when nothing is frozen. */
  sample(u: number, v: number): vec3 | null {
    if (!this.frozen) return null;
    const provider = this.frozen.control as ProceduralTextureProvider;
    const size = Math.min(PATCH_PX, this.width, this.height);
    const x = Math.max(0, Math.min(this.width - size, Math.round(u * this.width - size / 2)));
    const y = Math.max(0, Math.min(this.height - size, Math.round(v * this.height - size / 2)));
    const data = new Uint8Array(size * size * 4);
    provider.getPixels(x, y, size, size, data);
    let r = 0;
    let g = 0;
    let b = 0;
    const n = size * size;
    for (let i = 0; i < n; i++) {
      r += data[i * 4];
      g += data[i * 4 + 1];
      b += data[i * 4 + 2];
    }
    return new vec3(r / n / 255, g / n / 255, b / n / 255);
  }

  private adopt(source: Texture): void {
    // A procedural copy: its pixels can be read, and it no longer changes.
    this.frozen = ProceduralTextureProvider.createFromTexture(source);
    this.width = this.frozen.getWidth();
    this.height = this.frozen.getHeight();
  }

  private requestCameraFrame(onCamera: (texture: Texture, note: string) => void): void {
    const cameraModule = require("LensStudio:CameraModule") as CameraModule;
    const request = CameraModule.createCameraRequest();
    request.cameraId = CameraModule.CameraId.Default_Color;
    const live = cameraModule.requestCamera(request);
    const provider = live.control as CameraTextureProvider;
    let taken = false;
    const registration = provider.onNewFrame.add(() => {
      if (taken) return;
      taken = true;
      provider.onNewFrame.remove(registration);
      try {
        this.adopt(live);
        onCamera(this.frozen as Texture, "One frozen camera frame. Only the sampled colour is sent.");
      } catch (err) {
        print("[ThinkingGlasses] camera frame could not be frozen: " + err);
      }
    });
  }
}

function byteHex(x: number): string {
  const n = Math.max(0, Math.min(255, Math.round(x * 255)));
  return (n < 16 ? "0" : "") + n.toString(16).toUpperCase();
}

/** "#RRGGBB" of a colour with components 0..1. */
export function hexOf(rgb: vec3): string {
  return "#" + byteHex(rgb.x) + byteHex(rgb.y) + byteHex(rgb.z);
}

function parseHex(hex: string): number[] | null {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex || "");
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Two "#rrggbb" colours are the same within a small rounding tolerance per channel. */
export function sameColor(a: string, b: string, tolerance: number = 2): boolean {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return false;
  return Math.abs(x[0] - y[0]) <= tolerance && Math.abs(x[1] - y[1]) <= tolerance && Math.abs(x[2] - y[2]) <= tolerance;
}

/** The words sent to the agent. `label` is what the user called the thing ("door"); may be "". */
export function instructionFor(hex: string, label: string): string {
  const what = (label || "").replace(/["“”]/g, "").replace(/\s+/g, " ").trim().replace(/^(the|a|an)\s+/i, "").substring(0, 40);
  return "Change the page background to " + hex + (what ? ", sampled from the " + what + "." : ", sampled from the room.");
}
