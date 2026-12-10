// The optical constants every renderer shares. The WebGL rim, the SVG fallback and
// scripts/make-glass-maps.mjs must agree on these, or the three paths stop looking alike.
// Values are the ones tw527e.zip shipped with; change them together or not at all.

/** Width of the refracting band along the edge (CSS px). */
export const BAND = 48;
/** Largest displacement at the very edge (CSS px). */
export const STRENGTH = 64;
/** Dispersion: how much more blue bends than red. */
export const CHROMA = 0.3;
/** How clear the edge is: 0 = as frosted as the middle, 1 = the outermost pixel is sharp. */
export const EDGE = 0.7;
/** Rim highlight strength (0–1), width of its crisp line (px) and light direction (degrees). */
export const SPECULAR = 0.7;
export const SPECULAR_WIDTH = 1.5;
export const LIGHT_ANGLE = -120;
/** Edge profile: 2 = circular arc, higher = squarer (steeper at the edge, flatter inside). */
export const CURVATURE = 3;
/** Index of refraction (glass ≈ 1.5). */
export const IOR = 1.5;
/** Matches CSS saturate(180%). */
export const SATURATE = 1.8;
/** Corner radii the SVG fallback has displacement maps for (see scripts/make-glass-maps.mjs). */
export const MAP_RADII = [28, 32];
