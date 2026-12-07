// What the device can hold. Phones and tablets (iOS above all) give a tab far less memory than a desktop,
// and kill and reload the page when it goes over, so on a touchscreen the game keeps its textures, shadow
// map and render targets to a budget (js/atlas.js, js/guns3d.js, js/main.js).

export const isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;

// navigator.deviceMemory (GB) where the browser tells it (not Safari); a desktop with 2 GB or less is treated like a phone
const mem = navigator.deviceMemory || 8;
export const lowMemory = isTouch || mem <= 2;

/** Largest texture side a model's own textures (the GLB files) keep on this device */
export const MODEL_TEX_MAX = lowMemory ? 1024 : 8192;

/** The half-size atlas sheets (tools/build_mobile_textures.py) for a low-memory device, the full ones otherwise */
export const atlasUrl = (url) => (lowMemory ? url.replace(/^textures\//, 'textures/mobile/') : url);

/**
 * Shrink a loaded texture's image to fit within max on each side (keeping its aspect), on a canvas.
 * Returns the texture; nothing changes when it already fits or the image can't be drawn.
 */
export function fitTexture(tex, max = MODEL_TEX_MAX) {
  const img = tex && tex.image;
  if (!img || !img.width || !img.height) return tex;
  const k = max / Math.max(img.width, img.height);
  if (k >= 1) return tex;
  const w = Math.max(1, Math.round(img.width * k)), h = Math.max(1, Math.round(img.height * k));
  try {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, w, h);
    if (typeof img.close === 'function') img.close(); // an ImageBitmap from GLTFLoader: free it now
    tex.image = c;
    tex.needsUpdate = true;
  } catch (_) { /* keep the full image */ }
  return tex;
}

/**
 * Once a texture is on the GPU, let go of its image on a low-memory device: the decoded pixels of a
 * big sheet are as large again in the page's own memory. A texture let go of this way can't be uploaded
 * again, so main.js reloads the page if the WebGL context is ever lost.
 */
export function releaseAfterUpload(tex) {
  if (!lowMemory || !tex) return tex;
  const prev = tex.onUpdate;
  tex.onUpdate = function (t) {
    if (prev) prev.call(this, t);
    const img = t.image;
    if (!img || img.isStandIn) return;
    t.userData.srcW = img.width; t.userData.srcH = img.height;
    if (typeof img.close === 'function') img.close();
    else if (img.getContext) { img.width = img.height = 1; }
    t.image = { width: t.userData.srcW, height: t.userData.srcH, isStandIn: true };
    t.onUpdate = prev || null;
  };
  return tex;
}

/**
 * fitTexture for every texture the meshes under root wear (a loaded GLB's scene), each once. The color map
 * keeps max; the maps that only shade it (normal, roughness, metalness, glow) do with half that.
 */
export function fitModelTextures(root, max = MODEL_TEX_MAX) {
  if (max >= 8192 || !root) return root;
  const seen = new Set();
  root.traverse((o) => {
    if (!o.material) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      for (const k in m) {
        const t = m[k];
        if (t && t.isTexture && !seen.has(t)) { seen.add(t); fitTexture(t, k === 'map' ? max : max >> 1); }
      }
    }
  });
  return root;
}
