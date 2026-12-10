// Swapping the background image. Which image to show is the site's business; this only loads
// it safely and tells the glass.

import { EVT } from "./env";

const MAX_PRELOADS = 4;
let activePreloads = 0;

/** Resolves against document.baseURI so <base href> matches browser image loading. */
export function isCrossOrigin(src: string): boolean {
  try {
    return new URL(src, document.baseURI).origin !== location.origin;
  } catch {
    return true;
  }
}

/** Applies consistent CORS and referrer policy to an <img> copy before assigning src. */
export function applyImagePolicy(target: HTMLImageElement, source: HTMLImageElement | null, src: string) {
  if (source?.referrerPolicy) target.referrerPolicy = source.referrerPolicy;
  else if (source) target.removeAttribute("referrerpolicy");
  const co = source?.getAttribute("crossorigin");
  if (co !== null && co !== undefined) target.setAttribute("crossorigin", co);
  else if (isCrossOrigin(src)) target.crossOrigin = "anonymous";
  else target.removeAttribute("crossorigin");
}

/** Applies consistent CORS policy and referrer policy to an SVG <image> copy before assigning href. */
export function applySvgImagePolicy(target: SVGImageElement, source: HTMLImageElement, src: string) {
  if (source.referrerPolicy) target.setAttribute("referrerpolicy", source.referrerPolicy);
  else target.removeAttribute("referrerpolicy");
  const co = source.getAttribute("crossorigin");
  if (co !== null) target.setAttribute("crossorigin", co);
  else if (isCrossOrigin(src)) target.setAttribute("crossorigin", "anonymous");
  else target.removeAttribute("crossorigin");
}

export interface PreloadOptions {
  referrerPolicy?: ReferrerPolicy;
}

function loadProbe(
  src: string,
  timeoutMs: number,
  configure: (probe: HTMLImageElement) => void,
): Promise<HTMLImageElement> {
  if (activePreloads >= MAX_PRELOADS) return Promise.reject(new Error("too many preloads"));
  activePreloads++;
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const probe = new Image();
    configure(probe);
    let settled = false;
    const finish = (ok: boolean, reason?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      probe.onload = null;
      probe.onerror = null;
      activePreloads--;
      if (ok) resolve(probe);
      else reject(reason ?? new Error("error"));
    };
    const timer = window.setTimeout(() => {
      probe.src = "";
      finish(false, new Error("timeout"));
    }, timeoutMs);
    probe.onload = () => {
      if (typeof probe.decode === "function") {
        probe.decode().then(
          () => finish(true),
          () => finish(true),
        );
      } else {
        finish(true);
      }
    };
    probe.onerror = () => finish(false, new Error("error"));
    probe.src = src;
  });
}

/** Resolves once src has loaded with the CORS mode it will be shown with, rejects on error or timeout. */
export function preload(src: string, timeoutMs = 8000, options: PreloadOptions = {}): Promise<string> {
  return loadProbe(src, timeoutMs, (probe) => {
    if (options.referrerPolicy) probe.referrerPolicy = options.referrerPolicy;
    // Same CORS mode as the real image; a remote server without CORS headers fails here
    if (isCrossOrigin(src)) probe.crossOrigin = "anonymous";
  }).then(() => src);
}

let seq = 0;

function restorePrevious(img: HTMLImageElement, prevSrc: string | null, prevCo: string | null, hadLoaded: boolean) {
  if (prevCo !== null) img.setAttribute("crossorigin", prevCo);
  else img.removeAttribute("crossorigin");
  if (prevSrc !== null && img.getAttribute("src") !== prevSrc) img.setAttribute("src", prevSrc);
  if (hadLoaded && img.getAttribute("src") && img.complete && img.naturalWidth > 0) {
    img.classList.add("is-loaded");
  }
}

/**
 * Show src on the background image: load and decode the next image first, then fade the current
 * one out, swap, fade in, and let the glass know. Resolves false if loading fails or a newer call
 * took over (leaving or restoring the previous image in place).
 */
export async function showBackground(
  img: HTMLImageElement,
  src: string,
  { fadeMs = 300, timeoutMs = 8000 } = {},
): Promise<boolean> {
  const mine = ++seq;
  const prevSrc = img.getAttribute("src");
  const prevCo = img.getAttribute("crossorigin");
  const hadLoaded = img.classList.contains("is-loaded") || (!!prevSrc && img.complete && img.naturalWidth > 0);

  try {
    await loadProbe(src, timeoutMs, (probe) => applyImagePolicy(probe, img, src));
  } catch {
    if (mine === seq) restorePrevious(img, prevSrc, prevCo, hadLoaded);
    return false;
  }
  if (mine !== seq) return false;

  if (img.classList.contains("is-loaded") && img.getAttribute("src")) {
    img.classList.remove("is-loaded");
    await new Promise((r) => setTimeout(r, fadeMs));
    if (mine !== seq) return false;
  }

  // Keep the exact same CORS policy as loadProbe (preserve explicit crossorigin like use-credentials)
  if (prevCo !== null) img.setAttribute("crossorigin", prevCo);
  else if (isCrossOrigin(src)) img.crossOrigin = "anonymous";
  else img.removeAttribute("crossorigin");

  img.src = src;
  if (!img.complete) {
    const ok = await new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (v: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        img.removeEventListener("load", onLoad);
        img.removeEventListener("error", onError);
        resolve(v);
      };
      const onLoad = () => done(true);
      const onError = () => done(false);
      const timer = window.setTimeout(() => done(false), timeoutMs);
      img.addEventListener("load", onLoad, { once: true });
      img.addEventListener("error", onError, { once: true });
    });
    if (mine !== seq) return false;
    if (!ok) {
      restorePrevious(img, prevSrc, prevCo, hadLoaded);
      return false;
    }
  }
  if (!img.naturalWidth) {
    if (mine === seq) restorePrevious(img, prevSrc, prevCo, hadLoaded);
    return false;
  }
  img.classList.add("is-loaded");
  document.dispatchEvent(new CustomEvent(EVT.background));
  return true;
}
