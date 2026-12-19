// Class names, event names and small browser checks shared by every module.

export const root = document.documentElement;

/** Classes on <html>. */
export const CLS = {
  /** Some refraction path is active. */
  liquid: "lg-liquid",
  composite: "lg-liquid--composite",
  gl: "lg-liquid--gl",
  backdrop: "lg-liquid--backdrop",
  mirror: "lg-liquid--mirror",
  /** Lite mode: frosted glass only, no refraction. */
  lite: "lg-lite",
  /** The WebGL rim fades out while the page scrolls. */
  fadeRim: "lg-fade-rim",
  /** Set while the rim is faded out for a scroll. */
  scrolling: "lg-scrolling",
  /** Set while the iPadOS pointer hides the native OS cursor. */
  cursorHidden: "lg-cursor-hidden",
} as const;

/** Events dispatched on document (lite/full/background) or window (shift). */
export const EVT = {
  lite: "lg:lite",
  full: "lg:full",
  background: "lg:background",
  /** The page moved without a scroll (the overscroll bounce): redraw in this frame. */
  shift: "lg:shift",
} as const;

export function isChromium(): boolean {
  const brands = (navigator as Navigator & { userAgentData?: { brands: { brand: string }[] } }).userAgentData?.brands;
  return !!brands?.some((b) => b.brand === "Chromium");
}

export function isFirefox(): boolean {
  return /\bFirefox\//.test(navigator.userAgent);
}

// Probe once per page. Constructing a group of panels should not allocate a context per panel.
let gpu: boolean | null | undefined;
let adapter: Promise<void> | undefined;

// An adapter can positively identify software without creating a graphics context.
// No WebGPU adapter is also normal on machines with accelerated CSS and WebGL.
export function checkAdapter() {
  if (gpu !== undefined || !navigator.gpu) return;
  return adapter ??= navigator.gpu.requestAdapter().then(device => {
    const software = device?.info?.isFallbackAdapter;
    if (typeof software === "boolean") gpu = !software;
  }).catch(() => {});
}

/**
 * Whether the browser draws with a real GPU: false when WebGL only exists in software
 * (SwiftShader, llvmpipe, a blocked driver). null when WebGL is off entirely, so it cannot tell.
 */
export function hardwareGpu(probe = true): boolean | null {
  if (gpu !== undefined) return gpu;
  if (!probe) return null;
  try {
    const canvas = document.createElement("canvas");
    const any = canvas.getContext("webgl");
    if (!any) return gpu = null;
    any.getExtension("WEBGL_lose_context")?.loseContext();
    const gl = document.createElement("canvas").getContext("webgl", { failIfMajorPerformanceCaveat: true });
    if (!gl) return gpu = false;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return gpu = !/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/i.test(renderer);
  } catch {
    return null;
  }
}

/** Whether this device can create a WebGL context at all. */
export function glSupported(): boolean {
  if (gpu !== undefined) return gpu !== null;
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl");
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return !!gl;
  } catch {
    return false;
  }
}

/** The CSS animation running on an element (the background drift), if any. */
export function cssAnimation(el: Element | null | undefined): CSSAnimation | undefined {
  return el?.getAnimations().find((a): a is CSSAnimation => a instanceof CSSAnimation);
}

/** Line a copy's drift animation up with the real background's. */
export function syncDrift(source: Element | null | undefined, copy: Element) {
  const a = cssAnimation(source);
  const b = cssAnimation(copy);
  if (!a || !b) return;
  // The page may start the background part-way through (a negative animation-delay): take its
  // timing too, or the copy runs at another point of the drift and the photo seems to jump.
  const timing = a.effect?.getTiming();
  const own = b.effect?.getTiming();
  if (timing && own && (own.delay !== timing.delay || own.duration !== timing.duration)) {
    b.effect!.updateTiming({ delay: timing.delay, duration: timing.duration as number | string, iterations: timing.iterations, direction: timing.direction });
  }
  // Same start on the same timeline: identical from then on, even while one is still pending
  if (a.startTime !== null && a.timeline === b.timeline) b.startTime = a.startTime;
  else b.currentTime = a.currentTime;
}

// A scroll event doesn't cross a shadow boundary, even in the capture phase.
export function syncScrollRoots(roots: Set<ShadowRoot | Window>, cards: Iterable<HTMLElement>,
  listen: (root: ShadowRoot | Window, active: boolean) => void) {
  const needed = new Set<ShadowRoot | Window>();
  for (const el of cards) {
    needed.add(window);
    let tree = el.getRootNode();
    while (tree instanceof ShadowRoot) {
      needed.add(tree);
      tree = tree.host.getRootNode();
    }
  }
  for (const root of roots) if (!needed.has(root)) {
    listen(root, false);
    roots.delete(root);
  }
  for (const root of needed) if (!roots.has(root)) {
    listen(root, true);
    roots.add(root);
  }
}
