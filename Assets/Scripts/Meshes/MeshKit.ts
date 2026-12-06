/**
 * MeshKit - shared geometry helpers for the code-authored (MeshBuilder) meshes.
 *
 * A MeshPart accumulates plain number arrays (position, normal, color), so all
 * geometry can be generated and checked without touching the Lens API. Only
 * `attachTo()` / `recolorRange()` talk to MeshBuilder.
 *
 * Conventions
 * - Units: centimeters. +Y up. Models face +Z (toward the user).
 * - Winding: CCW seen from outside (default Cull Back).
 * - Vertex layout: position(3), normal(3), color(4) - works with
 *   vertexBaseColorMaterial (SimpleVertexBaseColor package).
 * - That material is unlit, so a soft directional shade is baked into the
 *   vertex colors to keep forms readable. Colors stay bright (additive display).
 */

export type RGBA = [number, number, number, number];

/** Light, luminous palette - nothing dark (black is transparent on the display). */
export const Palette = {
  white: [0.97, 0.98, 1.0, 1] as RGBA,
  paleGrey: [0.84, 0.87, 0.92, 1] as RGBA,
  skyBlue: [0.42, 0.76, 1.0, 1] as RGBA,
  mint: [0.45, 0.93, 0.74, 1] as RGBA,
  coral: [1.0, 0.56, 0.5, 1] as RGBA,
  amber: [1.0, 0.72, 0.18, 1] as RGBA,
  amberGlow: [1.0, 0.8, 0.3, 1] as RGBA,
  skin: [1.0, 0.92, 0.84, 1] as RGBA,
  module: [0.8, 0.87, 0.97, 1] as RGBA,
  file: [0.95, 0.97, 1.0, 1] as RGBA,
};

/** Floats per vertex: position(3) + normal(3) + color(4). */
export const STRIDE = 10;

// Baked light direction (normalized): from above, slightly front-right.
const LIGHT_X = 0.3554;
const LIGHT_Y = 0.8631;
const LIGHT_Z = 0.3554;
const SHADE_MIN = 0.62;

/** Brightness factor (SHADE_MIN..1) for a unit normal. */
export function shadeFactor(nx: number, ny: number, nz: number): number {
  const d = nx * LIGHT_X + ny * LIGHT_Y + nz * LIGHT_Z;
  return SHADE_MIN + (1 - SHADE_MIN) * (d * 0.5 + 0.5);
}

/** One point of a lathe profile: radius, height, and the 2D outward normal. */
export interface LathePoint {
  r: number;
  y: number;
  nr: number;
  ny: number;
}

/**
 * Profile of a full sphere of radius `r` centered at y = 0 (bottom pole to top pole).
 */
export function sphereProfile(r: number, rings: number): LathePoint[] {
  const pts: LathePoint[] = [];
  for (let j = 0; j <= rings; j++) {
    const t = -Math.PI / 2 + (j / rings) * Math.PI;
    pts.push({ r: Math.cos(t) * r, y: Math.sin(t) * r, nr: Math.cos(t), ny: Math.sin(t) });
  }
  pts[0].r = 0;
  pts[rings].r = 0;
  return pts;
}

/**
 * Profile of a closed cylinder of radius `r` spanning y = 0..h whose bottom and
 * top edges are rounded with `cornerBottom` / `cornerTop` (0 = sharp edge,
 * r = hemisphere, giving a capsule end).
 */
export function roundedCylinderProfile(
  r: number,
  h: number,
  cornerBottom: number,
  cornerTop: number,
  arcSteps: number
): LathePoint[] {
  const cb = Math.max(0, Math.min(cornerBottom, r, h / 2));
  const ct = Math.max(0, Math.min(cornerTop, r, h / 2));
  const pts: LathePoint[] = [];

  // Bottom
  if (cb > 0) {
    if (cb < r) pts.push({ r: 0, y: 0, nr: 0, ny: -1 });
    for (let k = 0; k <= arcSteps; k++) {
      const t = -Math.PI / 2 + (k / arcSteps) * (Math.PI / 2);
      pts.push({ r: r - cb + Math.cos(t) * cb, y: cb + Math.sin(t) * cb, nr: Math.cos(t), ny: Math.sin(t) });
    }
  } else {
    pts.push({ r: 0, y: 0, nr: 0, ny: -1 });
    pts.push({ r: r, y: 0, nr: 0, ny: -1 });
    pts.push({ r: r, y: 0, nr: 1, ny: 0 });
  }

  // Top
  if (ct > 0) {
    for (let k = 0; k <= arcSteps; k++) {
      const t = (k / arcSteps) * (Math.PI / 2);
      pts.push({ r: r - ct + Math.cos(t) * ct, y: h - ct + Math.sin(t) * ct, nr: Math.cos(t), ny: Math.sin(t) });
    }
    if (ct < r) pts.push({ r: 0, y: h, nr: 0, ny: 1 });
  } else {
    pts.push({ r: r, y: h, nr: 1, ny: 0 });
    pts.push({ r: r, y: h, nr: 0, ny: 1 });
    pts.push({ r: 0, y: h, nr: 0, ny: 1 });
  }

  // Snap poles exactly onto the axis.
  if (Math.abs(pts[0].r) < 1e-6) pts[0].r = 0;
  if (Math.abs(pts[pts.length - 1].r) < 1e-6) pts[pts.length - 1].r = 0;
  return pts;
}

/**
 * Closed circular profile of a torus tube (major radius R, tube radius r),
 * centered at y = 0.
 */
export function torusProfile(R: number, r: number, tubeSegments: number): LathePoint[] {
  const pts: LathePoint[] = [];
  for (let j = 0; j <= tubeSegments; j++) {
    const v = (j / tubeSegments) * Math.PI * 2;
    pts.push({ r: R + Math.cos(v) * r, y: Math.sin(v) * r, nr: Math.cos(v), ny: Math.sin(v) });
  }
  return pts;
}

/** Geometry accumulator for one RenderMeshVisual. */
export class MeshPart {
  /** Interleaved vertex data, STRIDE floats per vertex. */
  readonly data: number[] = [];
  readonly indices: number[] = [];
  /** When false, colors are written as given (no baked shade). */
  shade: boolean = true;

  private builder: MeshBuilder | null = null;

  get vertexCount(): number {
    return this.data.length / STRIDE;
  }

  /** Append one vertex, returns its index. Normal must be unit length. */
  vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, c: RGBA): number {
    const f = this.shade ? shadeFactor(nx, ny, nz) : 1;
    this.data.push(x, y, z, nx, ny, nz, c[0] * f, c[1] * f, c[2] * f, c[3]);
    return this.data.length / STRIDE - 1;
  }

  /**
   * Flat quad with its own 4 vertices. p0 -> p1 -> p2 -> p3 must trace CCW when
   * seen from the side the normal `n` points to.
   */
  quad(
    p0: number[], p1: number[], p2: number[], p3: number[],
    n: number[], c: RGBA
  ): void {
    const a = this.vertex(p0[0], p0[1], p0[2], n[0], n[1], n[2], c);
    this.vertex(p1[0], p1[1], p1[2], n[0], n[1], n[2], c);
    this.vertex(p2[0], p2[1], p2[2], n[0], n[1], n[2], c);
    this.vertex(p3[0], p3[1], p3[2], n[0], n[1], n[2], c);
    this.indices.push(a, a + 1, a + 2, a, a + 2, a + 3);
  }

  /**
   * Axis-aligned box: center + half extents. 24 vertices (4 per face, per-face
   * normals). Returns the index of its first vertex.
   */
  box(cx: number, cy: number, cz: number, hw: number, hh: number, hd: number, c: RGBA): number {
    const first = this.vertexCount;
    const x0 = cx - hw, x1 = cx + hw;
    const y0 = cy - hh, y1 = cy + hh;
    const z0 = cz - hd, z1 = cz + hd;
    this.quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], [1, 0, 0], c);   // +X
    this.quad([x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0], [-1, 0, 0], c);  // -X
    this.quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [0, 1, 0], c);   // +Y
    this.quad([x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [0, -1, 0], c);  // -Y
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], c);   // +Z
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], c);  // -Z
    return first;
  }

  /**
   * Surface of revolution around the Y axis, offset by (ox, oy, oz).
   * The profile runs bottom -> top along the outside of the shape (for a closed
   * tube such as a torus: counter-clockwise in the (r, y) plane).
   * `colorAt` may override the color per vertex (given its local position).
   */
  lathe(
    profile: LathePoint[],
    segments: number,
    c: RGBA,
    ox: number = 0,
    oy: number = 0,
    oz: number = 0,
    colorAt?: (x: number, y: number, z: number) => RGBA | null
  ): number {
    const first = this.vertexCount;
    const m = profile.length;
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      for (let j = 0; j < m; j++) {
        const p = profile[j];
        const x = p.r * ca, z = p.r * sa;
        let col = c;
        if (colorAt) {
          const o = colorAt(x, p.y, z);
          if (o) col = o;
        }
        this.vertex(ox + x, oy + p.y, oz + z, p.nr * ca, p.ny, p.nr * sa, col);
      }
    }
    for (let i = 0; i < segments; i++) {
      for (let j = 0; j < m - 1; j++) {
        const p0 = profile[j], p1 = profile[j + 1];
        // Skip zero-area quads (duplicated profile points at hard edges).
        if (Math.abs(p0.r - p1.r) < 1e-9 && Math.abs(p0.y - p1.y) < 1e-9) continue;
        const bl = first + i * m + j;
        const br = bl + 1;
        const tl = first + (i + 1) * m + j;
        const tr = tl + 1;
        // CCW from outside for a Y-axis lathe. Triangles collapsing onto the
        // axis (pole) are dropped.
        if (p1.r > 1e-9) this.indices.push(bl, br, tr);
        if (p0.r > 1e-9) this.indices.push(bl, tr, tl);
      }
    }
    return first;
  }

  /**
   * A band that hugs a vertical cylinder of radius `R` while lying in a plane
   * tilted around the Z axis (a diagonal sash). `tan` is the slope of that
   * plane (y = x * tan), `width` the vertical width of the band.
   */
  tiltedBand(R: number, tan: number, width: number, segments: number, c: RGBA, oy: number = 0): number {
    const first = this.vertexCount;
    for (let i = 0; i <= segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      const y = oy + R * ca * tan;
      this.vertex(R * ca, y - width / 2, R * sa, ca, 0, sa, c);
      this.vertex(R * ca, y + width / 2, R * sa, ca, 0, sa, c);
    }
    for (let i = 0; i < segments; i++) {
      const bl = first + i * 2, br = bl + 1, tl = bl + 2, tr = bl + 3;
      this.indices.push(bl, br, tr, bl, tr, tl);
    }
    return first;
  }

  /**
   * Scale all positions about the part's local origin (call before `attachTo`).
   * Used to fit a part to an exact target size; factors are expected near 1.
   */
  scale(sx: number, sy: number, sz: number): void {
    for (let i = 0; i < this.data.length; i += STRIDE) {
      this.data[i] *= sx;
      this.data[i + 1] *= sy;
      this.data[i + 2] *= sz;
    }
  }

  /** Axis-aligned bounds of everything added so far: [minX, minY, minZ, maxX, maxY, maxZ]. */
  bounds(): number[] {
    const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.data.length; i += STRIDE) {
      for (let k = 0; k < 3; k++) {
        const v = this.data[i + k];
        if (v < b[k]) b[k] = v;
        if (v > b[k + 3]) b[k + 3] = v;
      }
    }
    return b;
  }

  /**
   * Build the mesh and show it on `obj` with a new RenderMeshVisual.
   * Call once per part; afterwards use `recolorRange` for color changes.
   */
  attachTo(obj: SceneObject, material: Material): RenderMeshVisual {
    const builder = new MeshBuilder([
      { name: "position", components: 3 },
      { name: "normal", components: 3, normalized: true },
      { name: "color", components: 4 },
    ]);
    builder.topology = MeshTopology.Triangles;
    builder.indexType = MeshIndexType.UInt16;
    builder.appendVerticesInterleaved(this.data);
    builder.appendIndices(this.indices);

    const rmv = obj.createComponent("Component.RenderMeshVisual") as RenderMeshVisual;
    rmv.mesh = builder.getMesh();
    if (material) rmv.mainMaterial = material;
    builder.updateMesh();
    this.builder = builder;
    return rmv;
  }

  /**
   * Recolor `count` vertices starting at `firstVertex` (the baked shade is
   * re-applied from each vertex normal). Safe before or after `attachTo`.
   */
  recolorRange(firstVertex: number, count: number, c: RGBA): void {
    for (let v = firstVertex; v < firstVertex + count; v++) {
      const o = v * STRIDE;
      const f = this.shade ? shadeFactor(this.data[o + 3], this.data[o + 4], this.data[o + 5]) : 1;
      this.data[o + 6] = c[0] * f;
      this.data[o + 7] = c[1] * f;
      this.data[o + 8] = c[2] * f;
      this.data[o + 9] = c[3];
      if (this.builder) this.builder.setVertexInterleaved(v, this.data.slice(o, o + STRIDE));
    }
    if (this.builder) this.builder.updateMesh();
  }
}

/** Create an empty child SceneObject on the same render layer as its parent. */
export function makeChild(parent: SceneObject, name: string): SceneObject {
  const obj = global.scene.createSceneObject(name);
  obj.setParent(parent);
  obj.layer = parent.layer;
  return obj;
}

/** Linear blend of two colors (t = 0 -> a, t = 1 -> b). */
export function mixColor(a: RGBA, b: RGBA, t: number): RGBA {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
    a[3] + (b[3] - a[3]) * t,
  ];
}
