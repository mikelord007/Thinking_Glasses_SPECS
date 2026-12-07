/**
 * ThinkingGlassesTheme - the one shared definition of the city's seasonal looks.
 *
 * Every themed thing reads its colours, shapes and decor from the ThemeDef table
 * below: CityBuilder (ground, pads, buildings, roofs, trees), the figure views
 * (which figure variant stands for the parent and for the workers), the theme
 * decor (snowfall, lanterns) and Main (the sound played once when a theme is
 * chosen). Adding a theme means adding one entry here.
 *
 * The active theme is module state set only by ThinkingGlassesCityController.setTheme
 * (called from Main when the setting changes); the builders read it with activeTheme().
 *
 * Must not: touch the scene, hold session state, or decide when a theme changes.
 */

import { Palette, RGBA } from "./Meshes/MeshKit";
import type { SoundName } from "./ThinkingGlassesEffects";
import { CITY_D, CITY_W, LOT_D, LOT_W, SQUARE, STREET_W } from "./ThinkingGlassesCityLayout";

export type ThemeId = "classic" | "christmas" | "halloween";

/** Figure looks; FigureBuilder.FIGURE_VARIANTS maps each one to its geometry options. */
export type FigureVariant = "classic-parent" | "classic-worker" | "santa" | "reindeer" | "ghost" | "spectre";

/** How the top of a building is finished. */
export type RoofStyle = "classic" | "snow" | "crooked";
/** Park trees: round canopy, snowy pine, or bare crooked branches. */
export type TreeStyle = "round" | "pine" | "bare";
/** What stands in the town square. */
export type Centrepiece = "monument" | "tree" | "pumpkin";

export interface ThemeGround {
  street: RGBA;
  dash: RGBA;
  kerb: RGBA;
  plaza: RGBA;
  plazaInlay: RGBA;
  park: RGBA;
  tree: RGBA;
  trunk: RGBA;
  /** District pads: the classic per-lot tint blended toward `padMix` by `padMixAmount`. */
  padMix: RGBA;
  padMixAmount: number;
}

export interface ThemeBuildings {
  bodyA: RGBA;
  bodyB: RGBA;
  window: RGBA;
  windowLit: RGBA;
  /** Roof colour by file kind, blended toward `roofMix` by `roofMixAmount`. */
  roofMix: RGBA;
  roofMixAmount: number;
  roofStyle: RoofStyle;
  /** Snow cap / crooked tip colour (unused by "classic"). */
  roofAccent: RGBA;
}

export interface ThemeDecor {
  /** Falling flakes over the city (none when reduced effects is on). */
  snowflakes: number;
  /** City-local (x, z) of pumpkin lanterns standing on the paving. */
  lanterns: number[][];
  trees: TreeStyle;
  centrepiece: Centrepiece;
}

export interface ThemeDef {
  id: ThemeId;
  label: string;
  ground: ThemeGround;
  buildings: ThemeBuildings;
  parentFigure: FigureVariant;
  workerFigure: FigureVariant;
  decor: ThemeDecor;
  /** Played once when the theme is chosen (only with sound set to "all"). */
  sound: SoundName | null;
}

// Street crossings (city-local): x of the three avenues, z of the two inner cross streets.
const AVENUE_X = [0, 1, 2].map((c) => -CITY_W / 2 + 0.6 + (c + 1) * LOT_W + (c + 0.5) * STREET_W);
const CROSS_Z = [0, 1].map((r) => -CITY_D / 2 + 0.6 + (r + 1) * LOT_D + (r + 0.5) * STREET_W);

const CLASSIC: ThemeDef = {
  id: "classic",
  label: "Classic",
  ground: {
    street: [0.5, 0.6, 0.76, 1],
    dash: [0.92, 0.95, 1.0, 1],
    kerb: [0.74, 0.8, 0.9, 1],
    plaza: [1.0, 0.84, 0.5, 1],
    plazaInlay: [1.0, 0.93, 0.74, 1],
    park: [0.55, 0.9, 0.7, 1],
    tree: [0.4, 0.86, 0.6, 1],
    trunk: [0.86, 0.78, 0.66, 1],
    padMix: [1, 1, 1, 1],
    padMixAmount: 0,
  },
  buildings: {
    bodyA: [0.97, 0.98, 1.0, 1],
    bodyB: [0.86, 0.9, 0.97, 1],
    window: [0.5, 0.78, 1.0, 1],
    windowLit: [1.0, 0.95, 0.7, 1],
    roofMix: [1, 1, 1, 1],
    roofMixAmount: 0,
    roofStyle: "classic",
    roofAccent: Palette.white,
  },
  parentFigure: "classic-parent",
  workerFigure: "classic-worker",
  decor: { snowflakes: 0, lanterns: [], trees: "round", centrepiece: "monument" },
  sound: null,
};

const CHRISTMAS: ThemeDef = {
  id: "christmas",
  label: "Christmas",
  ground: {
    street: [0.72, 0.8, 0.93, 1],
    dash: [1.0, 1.0, 1.0, 1],
    kerb: [0.9, 0.94, 1.0, 1],
    plaza: [0.93, 0.96, 1.0, 1],
    plazaInlay: [1.0, 0.86, 0.6, 1],
    park: [0.93, 0.96, 1.0, 1],
    tree: [0.3, 0.78, 0.5, 1],
    trunk: [0.8, 0.62, 0.45, 1],
    padMix: [0.95, 0.97, 1.0, 1],
    padMixAmount: 0.6,
  },
  buildings: {
    bodyA: [1.0, 0.95, 0.9, 1],
    bodyB: [0.94, 0.86, 0.8, 1],
    window: [1.0, 0.86, 0.45, 1],
    windowLit: [1.0, 0.95, 0.7, 1],
    roofMix: [0.95, 0.3, 0.32, 1],
    roofMixAmount: 0.35,
    roofStyle: "snow",
    roofAccent: [0.97, 0.99, 1.0, 1],
  },
  parentFigure: "santa",
  workerFigure: "reindeer",
  decor: { snowflakes: 36, lanterns: [], trees: "pine", centrepiece: "tree" },
  sound: "Bells",
};

const HALLOWEEN: ThemeDef = {
  id: "halloween",
  label: "Halloween",
  ground: {
    // Dim, not black: black is transparent on the display.
    street: [0.3, 0.25, 0.42, 1],
    dash: [1.0, 0.62, 0.22, 1],
    kerb: [0.46, 0.38, 0.58, 1],
    plaza: [0.5, 0.36, 0.56, 1],
    plazaInlay: [0.68, 0.52, 0.72, 1],
    park: [0.32, 0.44, 0.36, 1],
    tree: [0.5, 0.4, 0.6, 1],
    trunk: [0.62, 0.52, 0.66, 1],
    padMix: [0.4, 0.33, 0.52, 1],
    padMixAmount: 0.65,
  },
  buildings: {
    bodyA: [0.74, 0.7, 0.84, 1],
    bodyB: [0.62, 0.58, 0.74, 1],
    window: [1.0, 0.66, 0.24, 1],
    windowLit: [1.0, 0.84, 0.4, 1],
    roofMix: [0.36, 0.22, 0.5, 1],
    roofMixAmount: 0.55,
    roofStyle: "crooked",
    roofAccent: [1.0, 0.6, 0.2, 1],
  },
  parentFigure: "ghost",
  workerFigure: "spectre",
  decor: {
    snowflakes: 0,
    lanterns: [
      // Corners of the town square, then two street crossings and the front corners.
      [SQUARE.x - SQUARE.w / 2 + 0.7, SQUARE.z + SQUARE.d / 2 - 0.7],
      [SQUARE.x + SQUARE.w / 2 - 0.7, SQUARE.z + SQUARE.d / 2 - 0.7],
      [SQUARE.x - SQUARE.w / 2 + 0.7, SQUARE.z - SQUARE.d / 2 + 0.9],
      [SQUARE.x + SQUARE.w / 2 - 0.7, SQUARE.z - SQUARE.d / 2 + 0.9],
      [AVENUE_X[0], CROSS_Z[0]],
      [AVENUE_X[2], CROSS_Z[0]],
      [-CITY_W / 2 + 0.6, CITY_D / 2 - 0.6],
      [CITY_W / 2 - 0.6, CITY_D / 2 - 0.6],
    ],
    trees: "bare",
    centrepiece: "pumpkin",
  },
  sound: null,
};

/** Every selectable theme, in Settings cycling order. */
export const THEMES: ThemeDef[] = [CLASSIC, CHRISTMAS, HALLOWEEN];

export function isThemeId(id: string): id is ThemeId {
  for (let i = 0; i < THEMES.length; i++) if (THEMES[i].id === id) return true;
  return false;
}

export function themeDef(id: ThemeId | string): ThemeDef {
  for (let i = 0; i < THEMES.length; i++) if (THEMES[i].id === id) return THEMES[i];
  return CLASSIC;
}

let active: ThemeDef = CLASSIC;

/** The theme the builders draw with. */
export function activeTheme(): ThemeDef {
  return active;
}

/** Only ThinkingGlassesCityController.setTheme calls this (it then rebuilds the meshes). */
export function setActiveTheme(id: ThemeId): ThemeDef {
  active = themeDef(id);
  return active;
}
