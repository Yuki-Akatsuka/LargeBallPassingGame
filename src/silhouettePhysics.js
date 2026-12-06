/**
 * Pure silhouette analysis, weak-bridge splitting, rectangle merging,
 * and Matter.js compound body creation.
 */

import { STAGE_WIDTH, STAGE_HEIGHT, PHYSICS_CONFIG } from './config.js';

/**
 * Compute 8-neighbor chamfer distance (scale: orthogonal = 3, diagonal = 4)
 * from background (0) cells for every foreground (1) cell.
 * @param {Uint8Array} mask
 * @param {number} width
 * @param {number} height
 * @returns {Int32Array}
 */
export function computeChamferDistance(mask, width, height) {
  const size = width * height;
  const dist = new Int32Array(size);
  const INF = 1_000_000;

  for (let i = 0; i < size; i++) {
    dist[i] = mask[i] ? INF : 0;
  }

  // Forward pass (top-left to bottom-right)
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const idx = row + x;
      if (dist[idx] === 0) continue;
      let d = dist[idx];
      if (x > 0) d = Math.min(d, dist[idx - 1] + 3);
      if (y > 0) {
        const up = idx - width;
        d = Math.min(d, dist[up] + 3);
        if (x > 0) d = Math.min(d, dist[up - 1] + 4);
        if (x + 1 < width) d = Math.min(d, dist[up + 1] + 4);
      }
      dist[idx] = d;
    }
  }

  // Backward pass (bottom-right to top-left)
  for (let y = height - 1; y >= 0; y--) {
    const row = y * width;
    for (let x = width - 1; x >= 0; x--) {
      const idx = row + x;
      if (dist[idx] === 0) continue;
      let d = dist[idx];
      if (x + 1 < width) d = Math.min(d, dist[idx + 1] + 3);
      if (y + 1 < height) {
        const down = idx + width;
        d = Math.min(d, dist[down] + 3);
        if (x > 0) d = Math.min(d, dist[down - 1] + 4);
        if (x + 1 < width) d = Math.min(d, dist[down + 1] + 4);
      }
      dist[idx] = d;
    }
  }

  return dist;
}

/**
 * Label 4-connected components of a binary mask.
 * Returns { labels, counts } where labels[i] is 1..N (0 = background).
 * @param {Uint8Array} mask
 * @param {number} width
 * @param {number} height
 */
export function labelConnectedComponents(mask, width, height) {
  const size = width * height;
  const labels = new Int32Array(size);
  const counts = [0]; // 1-indexed
  const queue = new Int32Array(size);
  let nextLabel = 1;

  for (let start = 0; start < size; start++) {
    if (!mask[start] || labels[start] !== 0) continue;
    const label = nextLabel++;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    labels[start] = label;

    while (head < tail) {
      const idx = queue[head++];
      const x = idx % width;
      const y = (idx - x) / width;

      if (x > 0) {
        const n = idx - 1;
        if (mask[n] && labels[n] === 0) {
          labels[n] = label;
          queue[tail++] = n;
        }
      }
      if (x + 1 < width) {
        const n = idx + 1;
        if (mask[n] && labels[n] === 0) {
          labels[n] = label;
          queue[tail++] = n;
        }
      }
      if (y > 0) {
        const n = idx - width;
        if (mask[n] && labels[n] === 0) {
          labels[n] = label;
          queue[tail++] = n;
        }
      }
      if (y + 1 < height) {
        const n = idx + width;
        if (mask[n] && labels[n] === 0) {
          labels[n] = label;
          queue[tail++] = n;
        }
      }
    }

    counts.push(tail);
  }

  return { labels, counts, numComponents: nextLabel - 1 };
}

/**
 * Extract separated physical silhouette components from a binary grid mask.
 * Disconnected regions become separate components, AND regions connected only by
 * narrow bridges (e.g. holding hands by fingertips) are split via distance-core
 * watershed assignment while keeping limbs intact on single bodies.
 *
 * @param {Uint8Array} rawMask
 * @param {number} width
 * @param {number} height
 * @param {object} [options]
 * @returns {Array<{id: number, cells: number[], minX: number, minY: number, maxX: number, maxY: number, wasSplitFromBridge: boolean}>}
 */
export function extractComponentsFromMask(rawMask, width, height, options = {}) {
  const cellSize = options.cellSize ?? PHYSICS_CONFIG.gridCellSize;
  const minComponentCells = options.minComponentCells ?? PHYSICS_CONFIG.minComponentCells;
  const minSplitCoreCells = options.minSplitCoreCells ?? PHYSICS_CONFIG.minSplitCoreCells;
  const bridgeSplitPx = options.bridgeSplitPx ?? 18;

  const size = width * height;
  const { labels: rawLabels, counts: rawCounts, numComponents: rawCount } = labelConnectedComponents(rawMask, width, height);

  // Filter out tiny speckle noise
  const cleanMask = new Uint8Array(size);
  const validRawLabels = new Set();
  for (let l = 1; l <= rawCount; l++) {
    if (rawCounts[l] >= minComponentCells) validRawLabels.add(l);
  }
  for (let i = 0; i < size; i++) {
    if (rawLabels[i] > 0 && validRawLabels.has(rawLabels[i])) {
      cleanMask[i] = 1;
    }
  }

  // Re-label cleaned components
  const { labels: baseLabels, numComponents: baseCount } = labelConnectedComponents(cleanMask, width, height);
  if (baseCount === 0) return [];

  // Distance transform to detect narrow bridges
  const chamferDist = computeChamferDistance(cleanMask, width, height);
  // Chamfer scale is 3 per cell. A bridge of width W pixels has half-width (W / 2) / cellSize cells.
  // A cell of a K-wide bridge has max chamfer dist <= ceil(K / 2) * 3.
  const bridgeRadiusCells = Math.max(0, bridgeSplitPx / (2 * cellSize));
  const coreThreshold = Math.round(bridgeRadiusCells * 3 + 0.5);

  const coreMask = new Uint8Array(size);
  if (coreThreshold > 3) {
    for (let i = 0; i < size; i++) {
      if (cleanMask[i] && chamferDist[i] > coreThreshold) {
        coreMask[i] = 1;
      }
    }
  }

  const { labels: coreLabels, counts: coreCounts, numComponents: coreCount } = labelConnectedComponents(coreMask, width, height);

  // Map each base component -> list of substantial core labels inside it
  const baseToCores = new Map();
  for (let l = 1; l <= baseCount; l++) baseToCores.set(l, new Set());

  for (let i = 0; i < size; i++) {
    const b = baseLabels[i];
    const c = coreLabels[i];
    if (b > 0 && c > 0 && coreCounts[c] >= minSplitCoreCells) {
      baseToCores.get(b).add(c);
    }
  }

  const finalLabels = new Int32Array(size);
  const splitFlags = new Map();
  let nextFinalId = 1;

  // For base components with <= 1 substantial core: keep completely intact!
  const multiCoreBases = new Set();
  const baseDirectId = new Map();

  for (let b = 1; b <= baseCount; b++) {
    const cores = baseToCores.get(b);
    if (cores.size <= 1) {
      const fid = nextFinalId++;
      baseDirectId.set(b, fid);
      splitFlags.set(fid, false);
    } else {
      multiCoreBases.add(b);
    }
  }

  // Assign intact components directly
  for (let i = 0; i < size; i++) {
    const b = baseLabels[i];
    if (b > 0 && !multiCoreBases.has(b)) {
      finalLabels[i] = baseDirectId.get(b);
    }
  }

  // For multi-core base components: multi-source BFS watershed inside cleanMask
  if (multiCoreBases.size > 0) {
    const coreToFinalId = new Map();
    const bfsQueue = new Int32Array(size);
    let qHead = 0;
    let qTail = 0;

    for (const b of multiCoreBases) {
      for (const c of baseToCores.get(b)) {
        const fid = nextFinalId++;
        coreToFinalId.set(c, fid);
        splitFlags.set(fid, true);
      }
    }

    for (let i = 0; i < size; i++) {
      const c = coreLabels[i];
      if (c > 0 && coreToFinalId.has(c)) {
        const fid = coreToFinalId.get(c);
        finalLabels[i] = fid;
        bfsQueue[qTail++] = i;
      }
    }

    while (qHead < qTail) {
      const idx = bfsQueue[qHead++];
      const fid = finalLabels[idx];
      const b = baseLabels[idx];
      const x = idx % width;
      const y = (idx - x) / width;

      if (x > 0) {
        const n = idx - 1;
        if (baseLabels[n] === b && finalLabels[n] === 0) {
          finalLabels[n] = fid;
          bfsQueue[qTail++] = n;
        }
      }
      if (x + 1 < width) {
        const n = idx + 1;
        if (baseLabels[n] === b && finalLabels[n] === 0) {
          finalLabels[n] = fid;
          bfsQueue[qTail++] = n;
        }
      }
      if (y > 0) {
        const n = idx - width;
        if (baseLabels[n] === b && finalLabels[n] === 0) {
          finalLabels[n] = fid;
          bfsQueue[qTail++] = n;
        }
      }
      if (y + 1 < height) {
        const n = idx + width;
        if (baseLabels[n] === b && finalLabels[n] === 0) {
          finalLabels[n] = fid;
          bfsQueue[qTail++] = n;
        }
      }
    }
  }

  // Collect per-component cell lists & bounding boxes
  const compMap = new Map();
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const fid = finalLabels[row + x];
      if (fid === 0) continue;
      let comp = compMap.get(fid);
      if (!comp) {
        comp = {
          id: fid,
          cells: [],
          minX: x,
          minY: y,
          maxX: x,
          maxY: y,
          wasSplitFromBridge: splitFlags.get(fid) || false,
        };
        compMap.set(fid, comp);
      }
      comp.cells.push(row + x);
      if (x < comp.minX) comp.minX = x;
      if (x > comp.maxX) comp.maxX = x;
      if (y < comp.minY) comp.minY = y;
      if (y > comp.maxY) comp.maxY = y;
    }
  }

  return Array.from(compMap.values()).filter((c) => c.cells.length >= minComponentCells);
}

/**
 * Greedy 2D maximal rectangle decomposition for a single component.
 * Produces non-overlapping rectangles in stage pixel coordinates.
 * @param {{cells: number[], minX: number, minY: number, maxX: number, maxY: number}} component
 * @param {number} gridWidth
 * @param {number} cellSize
 * @returns {Array<{cx: number, cy: number, w: number, h: number}>}
 */
export function mergeComponentRectangles(component, gridWidth, cellSize) {
  const localW = component.maxX - component.minX + 1;
  const localH = component.maxY - component.minY + 1;
  const grid = new Uint8Array(localW * localH);

  for (const idx of component.cells) {
    const gx = idx % gridWidth;
    const gy = (idx - gx) / gridWidth;
    grid[(gy - component.minY) * localW + (gx - component.minX)] = 1;
  }

  const rects = [];
  for (let ly = 0; ly < localH; ly++) {
    for (let lx = 0; lx < localW; lx++) {
      if (!grid[ly * localW + lx]) continue;

      let rw = 1;
      while (lx + rw < localW && grid[ly * localW + (lx + rw)]) {
        rw++;
      }

      let rh = 1;
      outer: while (ly + rh < localH) {
        const nextRow = (ly + rh) * localW;
        for (let dx = 0; dx < rw; dx++) {
          if (!grid[nextRow + lx + dx]) break outer;
        }
        rh++;
      }

      for (let dy = 0; dy < rh; dy++) {
        const rowOffset = (ly + dy) * localW;
        for (let dx = 0; dx < rw; dx++) {
          grid[rowOffset + lx + dx] = 0;
        }
      }

      const px = (component.minX + lx) * cellSize;
      const py = (component.minY + ly) * cellSize;
      const pw = rw * cellSize;
      const ph = rh * cellSize;

      rects.push({
        cx: px + pw * 0.5,
        cy: py + ph * 0.5,
        w: pw,
        h: ph,
      });
    }
  }

  return rects;
}

/**
 * Sample an RGBA canvas/image onto the physics grid mask (160x90) by alpha channel (> 127).
 * @param {HTMLCanvasElement} maskedCanvas - Stage-sized (1280x720) canvas containing only segmented person pixels
 * @param {number} [cellSize]
 * @returns {{ mask: Uint8Array, gridW: number, gridH: number }}
 */
export function buildMaskGridFromCanvas(maskedCanvas, cellSize = PHYSICS_CONFIG.gridCellSize) {
  const gridW = Math.floor(STAGE_WIDTH / cellSize);
  const gridH = Math.floor(STAGE_HEIGHT / cellSize);

  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = gridW;
  sampleCanvas.height = gridH;
  const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, gridW, gridH);
  ctx.drawImage(maskedCanvas, 0, 0, gridW, gridH);

  const imgData = ctx.getImageData(0, 0, gridW, gridH).data;
  const mask = new Uint8Array(gridW * gridH);
  for (let i = 0; i < mask.length; i++) {
    // Alpha >= 96 captures semi-transparent edges cleanly
    mask[i] = imgData[i * 4 + 3] >= 96 ? 1 : 0;
  }

  return { mask, gridW, gridH };
}

/**
 * Create a cropped sprite canvas for a single separated component so it rotates
 * accurately with its Matter.js compound body.
 * @param {HTMLCanvasElement} sourceCanvas - Stage-sized RGBA canvas of the captured person(s)
 * @param {object} component
 * @param {number} gridW
 * @param {number} cellSize
 * @returns {{ spriteCanvas: HTMLCanvasElement, boundsMinX: number, boundsMinY: number }}
 */
function buildComponentSprite(sourceCanvas, component, gridW, cellSize) {
  const pad = cellSize; // small margin for smooth silhouette edges
  const boundsMinX = Math.max(0, component.minX * cellSize - pad);
  const boundsMinY = Math.max(0, component.minY * cellSize - pad);
  const boundsMaxX = Math.min(STAGE_WIDTH, (component.maxX + 1) * cellSize + pad);
  const boundsMaxY = Math.min(STAGE_HEIGHT, (component.maxY + 1) * cellSize + pad);
  const w = Math.max(1, boundsMaxX - boundsMinX);
  const h = Math.max(1, boundsMaxY - boundsMinY);

  // Build crisp alpha clip mask for ONLY this component's cells
  const maskCanvas = document.createElement('canvas');
  maskCanvas.width = w;
  maskCanvas.height = h;
  const mctx = maskCanvas.getContext('2d');
  mctx.fillStyle = '#ffffff';
  for (const idx of component.cells) {
    const gx = idx % gridW;
    const gy = (idx - gx) / gridW;
    const rx = gx * cellSize - boundsMinX;
    const ry = gy * cellSize - boundsMinY;
    // Slight 1px overlap avoids hairline seams between cells
    mctx.fillRect(rx - 0.5, ry - 0.5, cellSize + 1, cellSize + 1);
  }

  const spriteCanvas = document.createElement('canvas');
  spriteCanvas.width = w;
  spriteCanvas.height = h;
  const sctx = spriteCanvas.getContext('2d');
  sctx.drawImage(sourceCanvas, boundsMinX, boundsMinY, w, h, 0, 0, w, h);
  sctx.globalCompositeOperation = 'destination-in';
  sctx.drawImage(maskCanvas, 0, 0);
  sctx.globalCompositeOperation = 'source-over';

  return { spriteCanvas, boundsMinX, boundsMinY };
}

/**
 * Convert a captured masked RGBA stage canvas into Matter.js Dynamic compound bodies
 * ready to fall and interact with Stage 1.
 *
 * @param {object} Matter - Matter.js module
 * @param {HTMLCanvasElement} maskedCanvas - 1280x720 RGBA canvas of segmented people
 * @param {{ bridgeSplitPx?: number }} [options]
 * @returns {Array<{ body: object, spriteCanvas: HTMLCanvasElement, localComX: number, localComY: number, rects: Array, componentId: number, wasSplitFromBridge: boolean }>}
 */
export function createPlayerBlocksFromCanvas(Matter, maskedCanvas, options = {}) {
  const cellSize = PHYSICS_CONFIG.gridCellSize;
  const { mask, gridW, gridH } = buildMaskGridFromCanvas(maskedCanvas, cellSize);
  const components = extractComponentsFromMask(mask, gridW, gridH, {
    cellSize,
    bridgeSplitPx: options.bridgeSplitPx ?? 18,
  });

  const blocks = [];
  for (const comp of components) {
    const rects = mergeComponentRectangles(comp, gridW, cellSize);
    if (rects.length === 0) continue;

    const parts = rects.map((r) =>
      Matter.Bodies.rectangle(r.cx, r.cy, r.w, r.h, {
        chamfer: { radius: Math.min(2, Math.floor(Math.min(r.w, r.h) / 4)) },
        friction: PHYSICS_CONFIG.blockFriction,
        frictionStatic: PHYSICS_CONFIG.blockFrictionStatic,
        restitution: PHYSICS_CONFIG.blockRestitution,
        density: PHYSICS_CONFIG.blockDensity,
      })
    );

    const compoundBody = Matter.Body.create({
      parts,
      friction: PHYSICS_CONFIG.blockFriction,
      frictionStatic: PHYSICS_CONFIG.blockFrictionStatic,
      restitution: PHYSICS_CONFIG.blockRestitution,
      frictionAir: PHYSICS_CONFIG.blockFrictionAir,
      label: `player-block-${comp.id}`,
    });

    const { spriteCanvas, boundsMinX, boundsMinY } = buildComponentSprite(
      maskedCanvas,
      comp,
      gridW,
      cellSize
    );

    // Matter.Body.create automatically places compoundBody.position at the exact center of mass
    const localComX = compoundBody.position.x - boundsMinX;
    const localComY = compoundBody.position.y - boundsMinY;

    blocks.push({
      body: compoundBody,
      spriteCanvas,
      localComX,
      localComY,
      rects,
      componentId: comp.id,
      wasSplitFromBridge: comp.wasSplitFromBridge,
    });
  }

  return blocks;
}
