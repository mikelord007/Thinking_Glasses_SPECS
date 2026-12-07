/**
 * ThinkingGlassesThemeDecor - the ambient extras a theme adds over the city.
 *
 * Owns: ThemeDecor under CityRoot with a small pool of procedural snowflakes
 * (each a tiny unlit mesh drifting down and wrapping to the top) and one mesh
 * holding the theme's lanterns (pumpkins with glowing faces at fixed spots).
 * What to show comes only from the ThemeDef (decor.snowflakes, decor.lanterns).
 *
 * Reduced effects: no snowflakes at all (lanterns stay; they are static).
 * Expects: setTheme() on every theme or reduced-effects change, update(dt) every frame.
 * Must not: hold session state or touch anything outside its root.
 */

import { MeshPart, makeChild } from "./Meshes/MeshKit";
import { addPumpkin } from "./Meshes/CityBuilder";
import { cityFootprint } from "./ThinkingGlassesCityLayout";
import { streetsLanternSpots } from "./ThinkingGlassesStreetsLayout";
import { ThemeDef } from "./ThinkingGlassesTheme";

const SNOW_TOP_CM = 22;
const SNOW_FLOOR_CM = 0.3;
const SNOW_SPEED_CM = 2.4;
const FLAKE_CM = 0.11;
const LANTERN_R_CM = 0.55;

interface Flake {
  obj: SceneObject;
  x: number;
  y: number;
  z: number;
  phase: number;
  speed: number;
}

export class ThinkingGlassesThemeDecor {
  private root: SceneObject;
  private material: Material;
  private flakes: Flake[] = [];
  private flakeMesh: RenderMesh | null = null;
  private lanterns: SceneObject | null = null;
  private lanternCount: number = 0;
  private time: number = 0;
  private seed: number = 1;

  constructor(cityRoot: SceneObject, material: Material) {
    this.material = material;
    this.root = makeChild(cityRoot, "ThemeDecor");
  }

  /** Rebuild for a theme. Reduced effects shows no falling snow. */
  setTheme(theme: ThemeDef, reducedEffects: boolean): void {
    if (isNull(this.root)) return;
    this.setFlakeCount(reducedEffects ? 0 : theme.decor.snowflakes);

    if (this.lanterns && !isNull(this.lanterns)) this.lanterns.destroy();
    this.lanterns = null;
    // The theme says whether there are lanterns; where they stand follows the city's grid (Compact / Enlarged).
    const spots = theme.decor.lanterns.length > 0 ? streetsLanternSpots() : [];
    this.lanternCount = spots.length;
    if (this.lanternCount > 0) {
      this.lanterns = makeChild(this.root, "Lanterns");
      const part = new MeshPart();
      for (const spot of spots) addPumpkin(part, spot[0], 0, spot[1], LANTERN_R_CM);
      part.attachTo(this.lanterns, this.material);
    }
  }

  getSnowflakeCount(): number {
    return this.flakes.length;
  }

  getLanternCount(): number {
    return this.lanternCount;
  }

  update(dt: number): void {
    if (this.flakes.length === 0 || isNull(this.root)) return;
    const step = Math.max(0, Math.min(dt, 0.1));
    this.time += step;
    for (let i = 0; i < this.flakes.length; i++) {
      const f = this.flakes[i];
      f.y -= f.speed * step;
      if (f.y < SNOW_FLOOR_CM) {
        f.y += SNOW_TOP_CM - SNOW_FLOOR_CM;
        f.x = this.randomX();
        f.z = this.randomZ();
      }
      const drift = 0.5 * Math.sin(this.time * 0.9 + f.phase);
      const tr = f.obj.getTransform();
      tr.setLocalPosition(new vec3(f.x + drift, f.y, f.z));
      tr.setLocalRotation(quat.angleAxis(this.time * 1.5 + f.phase, vec3.up()));
    }
  }

  private setFlakeCount(n: number): void {
    while (this.flakes.length > n) {
      const f = this.flakes.pop() as Flake;
      if (!isNull(f.obj)) f.obj.destroy();
    }
    while (this.flakes.length < n) {
      const obj = makeChild(this.root, "Snowflake");
      const rmv = obj.createComponent("Component.RenderMeshVisual") as RenderMeshVisual;
      rmv.mesh = this.getFlakeMesh();
      rmv.mainMaterial = this.material;
      const i = this.flakes.length;
      // Spread the first fall evenly over the height so the snow starts mid-air.
      const y = SNOW_FLOOR_CM + ((i + 0.5) / Math.max(1, n)) * (SNOW_TOP_CM - SNOW_FLOOR_CM);
      this.flakes.push({ obj: obj, x: this.randomX(), y: y, z: this.randomZ(), phase: this.random() * 6.28, speed: SNOW_SPEED_CM * (0.75 + 0.5 * this.random()) });
    }
  }

  /** One shared six-pointed flake mesh (three crossed bars), unlit white. */
  private getFlakeMesh(): RenderMesh {
    if (this.flakeMesh) return this.flakeMesh;
    const holder = makeChild(this.root, "FlakeMeshSource");
    const part = new MeshPart();
    part.shade = false;
    const s = FLAKE_CM, t = FLAKE_CM * 0.28;
    const white: [number, number, number, number] = [0.97, 0.99, 1.0, 1];
    part.box(0, 0, 0, s, t, t, white);
    part.box(0, 0, 0, t, s, t, white);
    part.box(0, 0, 0, t, t, s, white);
    const rmv = part.attachTo(holder, this.material);
    this.flakeMesh = rmv.mesh;
    holder.enabled = false;
    return this.flakeMesh;
  }

  private random(): number {
    // Deterministic, so a capture looks the same run to run.
    this.seed = (this.seed * 16807) % 2147483647;
    return (this.seed - 1) / 2147483646;
  }

  private randomX(): number {
    return (this.random() - 0.5) * (cityFootprint().w - 2);
  }

  private randomZ(): number {
    return (this.random() - 0.5) * (cityFootprint().d - 2);
  }
}
