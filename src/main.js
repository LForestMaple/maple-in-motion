import * as THREE from "../vendor/three.module.js";
import {
  FaceDetector,
  FilesetResolver,
  HandLandmarker,
  PoseLandmarker,
} from "../vendor/vision_bundle.js";
import { PoeticParticleFlow } from "./poetic-text.js?v=20261204-fullscreen-text-density";

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const lerp = (from, to, amount) => from + (to - from) * amount;
const damp = (current, target, lambda, delta) =>
  lerp(current, target, 1 - Math.exp(-lambda * delta));
const smootherstep01 = (value) => {
  const x = clamp(value, 0, 1);
  return x * x * (3 - 2 * x);
};
const mapPalmProximityScale = (size, baseline) => {
  const ratio = clamp(size / Math.max(0.025, baseline), 0.68, 1.42);
  const proximity =
    ratio <= 1
      ? smootherstep01((ratio - 0.68) / 0.32)
      : smootherstep01((ratio - 1) / 0.42);
  return ratio <= 1 ? lerp(0.58, 1, proximity) : lerp(1, 1.55, proximity);
};
const isFiveFingerOpen = (hand) =>
  Boolean(hand) &&
  hand.openness > 0.3 &&
  hand.extensions.length === 4 &&
  hand.extensions.every((extension) => extension > 0.34) &&
  (hand.thumbExtended || hand.openness > 0.62);
const isSingleFingerDigitHand = (hand) => {
  if (
    !hand ||
    hand.fingerCount !== 1 ||
    hand.extendedFingerCount !== 1 ||
    hand.thumbExtended ||
    hand.pinchRatio < 0.52
  ) {
    return false;
  }
  const [index, middle, ring, pinky] = hand.extensions;
  return (
    index > 0.58 &&
    middle < 0.24 &&
    ring < 0.24 &&
    pinky < 0.24
  );
};
const isThreeFingerDigitHand = (hand) => {
  if (
    !hand ||
    hand.fingerCount !== 3 ||
    hand.extendedFingerCount !== 3 ||
    hand.thumbExtended
  ) {
    return false;
  }
  const [index, middle, ring, pinky] = hand.extensions;
  return (
    index > 0.58 &&
    middle > 0.52 &&
    ring > 0.52 &&
    pinky < 0.24
  );
};
const distance2D = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const distance3D = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const ACTIVATION_DURATION = 1.5;
const BACKGROUND_MUSIC_GAIN = 0.52;
const digitParticleProgress = (transition, seed) => {
  const stagger = seed * 0.045;
  const local = clamp((clamp(transition, 0, 1) - stagger) / Math.max(0.001, 1 - stagger), 0, 1);
  return local * (2 - local);
};

let randomState = 0x5f3759df;
function random() {
  randomState ^= randomState << 13;
  randomState ^= randomState >>> 17;
  randomState ^= randomState << 5;
  return ((randomState >>> 0) + 0.5) / 4294967296;
}

function randomBetween(min, max) {
  return min + (max - min) * random();
}

/*
 * The outline is built from the reference leaf: five dominant lobes,
 * asymmetric-looking serrations, a sharp crown and a narrow lower waist.
 */
const LEAF_LEFT_OUTLINE = [
  [0.0, 2.31],
  [-0.09, 2.2],
  [-0.19, 2.13],
  [-0.25, 1.99],
  [-0.19, 1.9],
  [-0.34, 1.82],
  [-0.48, 1.88],
  [-0.57, 1.69],
  [-0.47, 1.57],
  [-0.68, 1.52],
  [-0.87, 1.64],
  [-1.02, 1.45],
  [-0.91, 1.33],
  [-1.15, 1.25],
  [-1.37, 1.37],
  [-1.54, 1.15],
  [-1.41, 1.03],
  [-1.66, 0.93],
  [-1.82, 1.01],
  [-1.98, 0.79],
  [-1.84, 0.67],
  [-1.7, 0.5],
  [-1.93, 0.38],
  [-1.75, 0.24],
  [-1.53, 0.25],
  [-1.39, 0.11],
  [-1.2, 0.13],
  [-1.08, -0.01],
  [-0.89, 0.0],
  [-0.72, 0.1],
  [-0.57, 0.0],
  [-0.43, -0.15],
  [-0.27, -0.11],
  [-0.14, -0.22],
  [0.0, -0.26],
];

const LEAF_OUTLINE = [
  ...LEAF_LEFT_OUTLINE,
  ...LEAF_LEFT_OUTLINE.slice(1, -1)
    .reverse()
    .map(([x, y]) => [-x, y]),
];

function pointInPolygon(x, y, polygon = LEAF_OUTLINE) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function pointInLeafWithMargin(x, y, margin = 0.045) {
  if (!pointInPolygon(x, y)) return false;
  return (
    pointInPolygon(x + margin, y) &&
    pointInPolygon(x - margin, y) &&
    pointInPolygon(x, y + margin) &&
    pointInPolygon(x, y - margin)
  );
}

function leafLocalToWorld(x, y) {
  return {
    x: x * 1.47,
    y: (y - 1.01) * 1.47,
  };
}

function sampleLeafSurface(pointInLeaf = pointInPolygon) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const x = randomBetween(-2.02, 2.02);
    const y = randomBetween(-0.27, 2.32);
    if (pointInLeaf(x, y)) return [x, y];
  }
  return [0, 1];
}

function sampleLeafEdge() {
  let total = 0;
  const lengths = LEAF_OUTLINE.map((point, index) => {
    const next = LEAF_OUTLINE[(index + 1) % LEAF_OUTLINE.length];
    const length = Math.hypot(next[0] - point[0], next[1] - point[1]);
    total += length;
    return length;
  });
  let cursor = random() * total;
  let segment = 0;
  while (cursor > lengths[segment] && segment < lengths.length - 1) {
    cursor -= lengths[segment];
    segment += 1;
  }
  const from = LEAF_OUTLINE[segment];
  const to = LEAF_OUTLINE[(segment + 1) % LEAF_OUTLINE.length];
  const t = random();
  return [
    lerp(from[0], to[0], t) + randomBetween(-0.012, 0.012),
    lerp(from[1], to[1], t) + randomBetween(-0.012, 0.012),
  ];
}

const LEAF_VEIN_SEGMENTS = [];
const veinedApexes = [
  [0.0, 2.27],
  [-0.55, 1.67],
  [-1.34, 1.34],
  [-1.78, 0.76],
  [-1.14, 0.05],
  [0.55, 1.67],
  [1.34, 1.34],
  [1.78, 0.76],
  [1.14, 0.05],
];

for (const apex of veinedApexes) {
  LEAF_VEIN_SEGMENTS.push({ from: [0, -0.16], to: apex, weight: apex[0] === 0 ? 2.8 : 2.1 });
  const vx = apex[0];
  const vy = apex[1] + 0.16;
  const length = Math.hypot(vx, vy);
  const nx = -vy / length;
  const ny = vx / length;

  for (let branch = 1; branch <= 4; branch += 1) {
    const t = 0.31 + branch * 0.115;
    const start = [vx * t, -0.16 + vy * t];
    const direction = branch % 2 === 0 ? 1 : -1;
    const branchLength = (0.18 + branch * 0.035) * Math.min(1.25, length / 1.8);
    const end = [
      start[0] + nx * branchLength * direction + vx * 0.035,
      start[1] + ny * branchLength * direction + vy * 0.035,
    ];
    if (pointInPolygon(end[0], end[1])) {
      LEAF_VEIN_SEGMENTS.push({ from: start, to: end, weight: 0.8 });
    }

    const shorterEnd = [
      start[0] + nx * branchLength * direction * 0.68 + vx * 0.09,
      start[1] + ny * branchLength * direction * 0.68 + vy * 0.09,
    ];
    if (pointInPolygon(shorterEnd[0], shorterEnd[1])) {
      LEAF_VEIN_SEGMENTS.push({ from: start, to: shorterEnd, weight: 0.55 });
    }
  }
}

const totalVeinWeight = LEAF_VEIN_SEGMENTS.reduce((sum, segment) => sum + segment.weight, 0);

function sampleVein() {
  let cursor = random() * totalVeinWeight;
  let segment = LEAF_VEIN_SEGMENTS[0];
  for (const candidate of LEAF_VEIN_SEGMENTS) {
    cursor -= candidate.weight;
    if (cursor <= 0) {
      segment = candidate;
      break;
    }
  }
  const t = random();
  const thickness = segment.weight > 2 ? 0.012 : 0.006;
  return [
    lerp(segment.from[0], segment.to[0], t) + randomBetween(-thickness, thickness),
    lerp(segment.from[1], segment.to[1], t) + randomBetween(-thickness, thickness),
  ];
}

function sampleStem() {
  const t = Math.pow(random(), 0.82);
  return [
    Math.sin(t * Math.PI) * 0.035 + randomBetween(-0.009, 0.009),
    lerp(-0.22, -1.17, t),
  ];
}

function sampleLeafPoint(veinFactor = 0.22, edgeFactor = 0.14) {
  const roll = random();
  if (roll < veinFactor * 0.75) {
    return { point: sampleVein(), kind: 2 };
  }
  if (roll < veinFactor) {
    return { point: sampleStem(), kind: 2 };
  }
  if (roll < veinFactor + edgeFactor) {
    return { point: sampleLeafEdge(), kind: 1 };
  }
  return { point: sampleLeafSurface(), kind: 0 };
}

class LeafReferenceModel {
  static async load(url) {
    const image = new Image();
    image.decoding = "async";
    const loaded = new Promise((resolve, reject) => {       image.onload = resolve;       image.onerror = () => reject(new Error("Unable to load image: " + url));     });     image.src = url;     await loaded;
    if (image.decode) await image.decode().catch((error) => console.warn("Image decode failed after load; using the loaded bitmap.", error));
    else {
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
      });
    }
    return new LeafReferenceModel(image);
  }

  constructor(image) {
    const maxDimension = 760;
    const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
    this.width = Math.max(1, Math.round(image.naturalWidth * scale));
    this.height = Math.max(1, Math.round(image.naturalHeight * scale));
    this.sourceCanvas = document.createElement("canvas");
    this.sourceCanvas.width = this.width;
    this.sourceCanvas.height = this.height;
    this.sourceContext = this.sourceCanvas.getContext("2d", { willReadFrequently: true });
    this.sourceContext.drawImage(image, 0, 0, this.width, this.height);
    const imageData = this.sourceContext.getImageData(0, 0, this.width, this.height);
    const data = imageData.data;
    const pixelCount = this.width * this.height;
    const candidate = new Uint8Array(pixelCount);

    for (let i = 0; i < pixelCount; i += 1) {
      const offset = i * 4;
      const r = data[offset];
      const g = data[offset + 1];
      const b = data[offset + 2];
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const chroma = max - min;
      if (chroma > 15 && max > 34 && (min < 242 || chroma > 32)) candidate[i] = 1;
    }

    this.mask = this.largestComponent(candidate);
    this.fillInteriorHoles();
    this.extractPools();
    this.createLeafSprite();
  }

  largestComponent(candidate) {
    const total = this.width * this.height;
    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    const members = new Int32Array(total);
    let bestSize = 0;
    let bestMembers = new Int32Array(0);

    for (let start = 0; start < total; start += 1) {
      if (!candidate[start] || visited[start]) continue;
      let head = 0;
      let tail = 0;
      let count = 0;
      queue[tail++] = start;
      visited[start] = 1;

      while (head < tail) {
        const index = queue[head++];
        members[count++] = index;
        const x = index % this.width;
        const y = (index / this.width) | 0;
        if (x > 0) {
          const next = index - 1;
          if (candidate[next] && !visited[next]) {
            visited[next] = 1;
            queue[tail++] = next;
          }
        }
        if (x < this.width - 1) {
          const next = index + 1;
          if (candidate[next] && !visited[next]) {
            visited[next] = 1;
            queue[tail++] = next;
          }
        }
        if (y > 0) {
          const next = index - this.width;
          if (candidate[next] && !visited[next]) {
            visited[next] = 1;
            queue[tail++] = next;
          }
        }
        if (y < this.height - 1) {
          const next = index + this.width;
          if (candidate[next] && !visited[next]) {
            visited[next] = 1;
            queue[tail++] = next;
          }
        }
      }

      if (count > bestSize) {
        bestSize = count;
        bestMembers = members.slice(0, count);
      }
    }

    const mask = new Uint8Array(total);
    for (const index of bestMembers) mask[index] = 1;
    return mask;
  }

  fillInteriorHoles() {
    const total = this.width * this.height;
    const outside = new Uint8Array(total);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;

    const enqueue = (index) => {
      if (!this.mask[index] && !outside[index]) {
        outside[index] = 1;
        queue[tail++] = index;
      }
    };

    for (let x = 0; x < this.width; x += 1) {
      enqueue(x);
      enqueue((this.height - 1) * this.width + x);
    }
    for (let y = 0; y < this.height; y += 1) {
      enqueue(y * this.width);
      enqueue(y * this.width + this.width - 1);
    }

    while (head < tail) {
      const index = queue[head++];
      const x = index % this.width;
      const y = (index / this.width) | 0;
      if (x > 0) enqueue(index - 1);
      if (x < this.width - 1) enqueue(index + 1);
      if (y > 0) enqueue(index - this.width);
      if (y < this.height - 1) enqueue(index + this.width);
    }

    for (let i = 0; i < total; i += 1) {
      if (!outside[i]) this.mask[i] = 1;
    }
  }

  extractPools() {
    const width = this.width;
    const height = this.height;
    const total = width * height;
    const luminance = new Float32Array(total);
    const pixels = [];
    const boundary = [];
    const core = [];
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    const data = this.sourceContext.getImageData(0, 0, width, height).data;

    for (let i = 0; i < total; i += 1) {
      const offset = i * 4;
      luminance[i] =
        data[offset] * 0.2126 + data[offset + 1] * 0.7152 + data[offset + 2] * 0.0722;
      if (!this.mask[i]) continue;
      const x = i % width;
      const y = (i / width) | 0;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      pixels.push(i);

      const isBoundary =
        x === 0 ||
        y === 0 ||
        x === width - 1 ||
        y === height - 1 ||
        !this.mask[i - 1] ||
        !this.mask[i + 1] ||
        !this.mask[i - width] ||
        !this.mask[i + width];
      if (isBoundary) boundary.push(i);

      const inset = 4;
      if (
        x > inset &&
        x < width - inset - 1 &&
        y > inset &&
        y < height - inset - 1 &&
        this.mask[i - inset] &&
        this.mask[i + inset] &&
        this.mask[i - width * inset] &&
        this.mask[i + width * inset]
      ) {
        core.push(i);
      }
    }

    const veinPixels = [];
    for (const index of core) {
      const gx =
        luminance[index + 2] +
        luminance[index + 2 - width] * 2 +
        luminance[index + 2 + width] * 2 -
        luminance[index - 2] -
        luminance[index - 2 - width] * 2 -
        luminance[index - 2 + width] * 2;
      const gy =
        luminance[index + width * 2] +
        luminance[index + width * 2 - 1] * 2 +
        luminance[index + width * 2 + 1] * 2 -
        luminance[index - width * 2] -
        luminance[index - width * 2 - 1] * 2 -
        luminance[index - width * 2 + 1] * 2;
      if (gx * gx + gy * gy > 950) veinPixels.push(index);
    }

    this.pixels = pixels;
    this.boundaryPixels = boundary;
    this.corePixels = core.length ? core : pixels;
    this.veinPixels = veinPixels.length > 30 ? veinPixels : this.corePixels;
    this.bounds = { minX, minY, maxX, maxY };
    this.centerX = (minX + maxX) / 2;
    this.centerY = (minY + maxY) / 2;
    this.pixelHeight = Math.max(1, maxY - minY);
  }

  createLeafSprite() {
    const { minX, minY, maxX, maxY } = this.bounds;
    const width = maxX - minX + 1;
    const height = maxY - minY + 1;
    const total = this.width * this.height;
    const eroded = new Uint8Array(total);
    const feather = new Uint8Array(total);

    // Pull the silhouette inward before feathering. This removes the pale
    // JPEG antialiasing that otherwise survives at the boundary.
    for (let y = 1; y < this.height - 1; y += 1) {
      for (let x = 1; x < this.width - 1; x += 1) {
        const index = y * this.width + x;
        if (
          this.mask[index] &&
          this.mask[index - 1] &&
          this.mask[index + 1] &&
          this.mask[index - this.width] &&
          this.mask[index + this.width]
        ) {
          eroded[index] = 1;
        }
      }
    }

    for (let y = 1; y < this.height - 1; y += 1) {
      for (let x = 1; x < this.width - 1; x += 1) {
        const index = y * this.width + x;
        let coverage = 0;
        for (let oy = -1; oy <= 1; oy += 1) {
          for (let ox = -1; ox <= 1; ox += 1) {
            coverage += eroded[index + oy * this.width + ox];
          }
        }
        // One eroded neighbour contributes almost nothing; a full interior
        // reaches 255. The narrow transition keeps the silhouette crisp.
        feather[index] = coverage > 1 ? Math.round(255 * Math.min(1, (coverage - 1) / 7)) : 0;
      }
    }

    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    const spriteData = context.createImageData(width, height);
    const sourcePixels = this.sourceContext.getImageData(0, 0, this.width, this.height).data;

    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const maskIndex = (minY + y) * this.width + minX + x;
        const alpha = feather[maskIndex];
        const outputOffset = (y * width + x) * 4;
        if (!alpha) continue;

        // Boundary pixels inherit colour from the nearest fully solid leaf
        // pixel, preventing a white or pink fringe after alpha compositing.
        let colorIndex = maskIndex;
        if (!eroded[maskIndex]) {
          let found = false;
          for (let radius = 1; radius <= 3 && !found; radius += 1) {
            for (let oy = -radius; oy <= radius && !found; oy += 1) {
              for (let ox = -radius; ox <= radius; ox += 1) {
                const sx = x + minX + ox;
                const sy = y + minY + oy;
                if (sx < 0 || sy < 0 || sx >= this.width || sy >= this.height) continue;
                const sampleIndex = sy * this.width + sx;
                if (eroded[sampleIndex]) {
                  colorIndex = sampleIndex;
                  found = true;
                  break;
                }
              }
            }
          }
        }
        const sourceOffset = colorIndex * 4;
        spriteData.data[outputOffset] = sourcePixels[sourceOffset];
        spriteData.data[outputOffset + 1] = sourcePixels[sourceOffset + 1];
        spriteData.data[outputOffset + 2] = sourcePixels[sourceOffset + 2];
        spriteData.data[outputOffset + 3] = alpha;
      }
    }
    context.putImageData(spriteData, 0, 0);
    this.sprite = canvas;
  }

  normalized(index) {
    const x = index % this.width;
    const y = (index / this.width) | 0;
    return {
      x: (x - this.centerX) / this.pixelHeight,
      y: (this.centerY - y) / this.pixelHeight,
    };
  }

  pick(pool) {
    return this.normalized(pool[Math.floor(random() * pool.length)]);
  }

  samplePoint(veinFactor = 0.22, edgeFactor = 0.14) {
    const roll = random();
    if (roll < veinFactor * 0.78) {
      const point = this.pick(this.veinPixels);
      return { ...point, kind: 2 };
    }
    if (roll < veinFactor + edgeFactor) {
      const point = this.pick(this.boundaryPixels);
      return { ...point, kind: 1 };
    }
    const point = this.pick(this.corePixels);
    return { ...point, kind: 0 };
  }

  sampleCenter() {
    return this.pick(this.corePixels);
  }

  toWorld(point, scale = 5.08) {
    return { x: point.x * scale, y: point.y * scale };
  }
}

function buildClusterLeaves(targetCount, model) {
  const leaves = [];
  let attempts = 0;
  while (leaves.length < targetCount && attempts < 16000) {
    attempts += 1;
    const point = model.sampleCenter();
    let separated = true;
    for (const leaf of leaves) {
      if (Math.hypot(point.x - leaf.x, point.y - leaf.y) < 0.047) {
        separated = false;
        break;
      }
    }
    if (separated) {
      leaves.push({
        x: point.x,
        y: point.y,
        rotation: randomBetween(-Math.PI, Math.PI),
        scale: randomBetween(0.078, 0.122),
        depth: randomBetween(-0.22, 0.22),
        phase: random() * Math.PI * 2,
      });
    }
  }
  return leaves;
}

const CLOUD_LOBES = [
  { x: -0.88, y: 0.02, rx: 0.36, ry: 0.25 },
  { x: -0.5, y: 0.34, rx: 0.39, ry: 0.28 },
  { x: 0.03, y: 0.42, rx: 0.43, ry: 0.31 },
  { x: 0.6, y: 0.25, rx: 0.38, ry: 0.26 },
  { x: 0.98, y: 0.04, rx: 0.25, ry: 0.19 },
  { x: -0.57, y: -0.31, rx: 0.4, ry: 0.26 },
  { x: 0.02, y: -0.34, rx: 0.46, ry: 0.29 },
  { x: 0.59, y: -0.23, rx: 0.35, ry: 0.23 },
  { x: 0.94, y: -0.17, rx: 0.2, ry: 0.16 },
];

function buildLeafField(targetCount, aspect) {
  const leaves = [];
  const columns = Math.max(1, Math.round(Math.sqrt(targetCount * aspect)));
  const rows = Math.max(1, Math.ceil(targetCount / columns));
  const fieldMargin = 1.2;
  for (let index = 0; index < targetCount; index += 1) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    const depth = Math.pow(random(), 0.78);
    const angleZ = randomBetween(-Math.PI, Math.PI);
    const baseQuaternion = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(
        randomBetween(-0.48, 0.48),
        randomBetween(-0.62, 0.62),
        angleZ,
        "YXZ",
      ),
    );
    const orbTheta = randomBetween(0, Math.PI * 2);
    const orbZ = randomBetween(-0.88, 0.88);
    const orbPlanarRadius = Math.sqrt(1 - orbZ * orbZ);
    const orbRadius = 0.48 + Math.pow(random(), 0.42) * 0.52;
    const cloudSizeRoll = random();
    const cloudSize =
      cloudSizeRoll < 0.74
        ? randomBetween(0.48, 0.76)
        : randomBetween(0.68, 0.94);
    let cloudPoint = { x: 0, y: 0, z: 0 };
    let cloudSatellite = 1;
    for (let cloudAttempt = 0; cloudAttempt < 28; cloudAttempt += 1) {
      const cloudLobe = CLOUD_LOBES[Math.floor(random() * CLOUD_LOBES.length)];
      const cloudAngle = randomBetween(0, Math.PI * 2);
      const cloudRadius = Math.pow(random(), 0.58);
      const satelliteRoll = random();
      cloudSatellite =
        satelliteRoll < 0.28
          ? randomBetween(1.16, 1.62)
          : satelliteRoll > 0.96
            ? randomBetween(0.48, 0.74)
            : 1;
      cloudPoint = {
        x:
          cloudLobe.x +
          Math.cos(cloudAngle) * cloudLobe.rx * cloudRadius * cloudSatellite,
        y:
          cloudLobe.y +
          Math.sin(cloudAngle) * cloudLobe.ry * cloudRadius * cloudSatellite,
        z: randomBetween(-1.2, 1.2),
      };
      const minimumSeparation = cloudSatellite > 1 ? 0.17 : 0.155;
      const separated = leaves.every((leaf) => {
        const dx = (cloudPoint.x - leaf.cloud.x) * 1.82;
        const dy = (cloudPoint.y - leaf.cloud.y) * 1.66;
        return Math.hypot(dx, dy) >= minimumSeparation;
      });
      if (separated) break;
    }
    leaves.push({
      fieldX: ((column + random()) / columns * 2 - 1) * fieldMargin,
      fieldY: ((row + random()) / rows * 2 - 1) * fieldMargin,
      fallY: ((row + random()) / rows * 2 - 1) * fieldMargin,
      fallDelay: 0,
      quaternion: baseQuaternion,
      size: randomBetween(0.42, 0.82) * lerp(0.68, 1.16, depth),
      z: randomBetween(-2.5, 2.3),
      phase: random() * Math.PI * 2,
      fallSpeed: randomBetween(0.055, 0.13),
      sway: randomBetween(0.01, 0.036),
      swaySpeed: randomBetween(0.18, 0.46),
      flutter: randomBetween(0.06, 0.22),
      spin: randomBetween(-0.28, 0.28),
      zSway: randomBetween(0.2, 0.48),
      tone: randomBetween(-1, 1),
      orb: {
        x: Math.cos(orbTheta) * orbPlanarRadius * orbRadius,
        y: Math.sin(orbTheta) * orbPlanarRadius * orbRadius,
        z: orbZ * orbRadius,
      },
      orbPhase: randomBetween(0, Math.PI * 2),
      orbDrift: randomBetween(0.035, 0.11),
      cloud: cloudPoint,
      cloudPhase: randomBetween(0, Math.PI * 2),
      cloudDrift: randomBetween(0.1, 0.34),
      cloudSpread: randomBetween(0.86, 1.15),
      cloudSize,
      cloudFlutter: randomBetween(0.72, 1.28),
      cloudDelay: randomBetween(0, 0.34),
      cloudArc: randomBetween(-0.42, 0.42),
      cloudLift: randomBetween(0.04, 0.18),
    });
  }
  return leaves;
}

function buildDigitPointPool(character) {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#ffffff";
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.font = '700 188px "Baskerville", "Times New Roman", serif';
  context.fillText(character, canvas.width * 0.5, canvas.height * 0.52);

  const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
  const samples = [];
  let minX = canvas.width;
  let minY = canvas.height;
  let maxX = 0;
  let maxY = 0;
  for (let y = 0; y < canvas.height; y += 2) {
    for (let x = 0; x < canvas.width; x += 2) {
      if (data[(y * canvas.width + x) * 4 + 3] < 96) continue;
      samples.push({ x, y });
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
  }

  if (!samples.length) return [{ x: 0, y: 0 }];
  const centerX = (minX + maxX) * 0.5;
  const centerY = (minY + maxY) * 0.5;
  const scale = 3.08 / Math.max(1, maxY - minY);
  return samples.map(({ x, y }) => ({
    x: (x - centerX) * scale,
    y: (centerY - y) * scale,
  }));
}

function makeParticleGeometry(count, model) {
  randomState = 0xa341316c;
  const idle = new Float32Array(count * 3);
  const single = new Float32Array(count * 3);
  const cluster = new Float32Array(count * 3);
  const digit = new Float32Array(count * 3);
  const digitFrom = new Float32Array(count * 3);
  const centers = new Float32Array(count * 2);
  const seeds = new Float32Array(count);
  const tones = new Float32Array(count);
  const sizes = new Float32Array(count);
  const kinds = new Float32Array(count);
  const freeDirections = new Float32Array(count * 3);
  const burstDistances = new Float32Array(count);
  const depthLayers = new Float32Array(count);
  const clusterLeaves = buildClusterLeaves(Math.max(168, Math.round(count / 205)), model);

  for (let i = 0; i < count; i += 1) {
    const index3 = i * 3;
    const index2 = i * 2;

    const radius = 4.8 + Math.pow(random(), 0.58) * 6.5;
    const theta = random() * Math.PI * 2;
    const phi = Math.acos(randomBetween(-1, 1));
    idle[index3] = Math.sin(phi) * Math.cos(theta) * radius;
    idle[index3 + 1] = Math.cos(phi) * radius * 0.78;
    idle[index3 + 2] = Math.sin(phi) * Math.sin(theta) * radius * 0.72;

    const singleSample = model.samplePoint();
    const singleWorld = model.toWorld(singleSample);
    single[index3] = singleWorld.x + randomBetween(-0.012, 0.012);
    single[index3 + 1] = singleWorld.y + randomBetween(-0.012, 0.012);
    single[index3 + 2] =
      randomBetween(-0.07, 0.07) + (singleSample.kind === 0 ? Math.sin(singleSample.x * 13.5) * 0.035 : 0);

    let leafIndex = Math.floor((i / count) * clusterLeaves.length + random() * 0.8);
    leafIndex %= clusterLeaves.length;
    const leaf = clusterLeaves[leafIndex];
    const clusterSample = model.samplePoint(0.3, 0.2);
    const cos = Math.cos(leaf.rotation);
    const sin = Math.sin(leaf.rotation);
    const localX = clusterSample.x * leaf.scale;
    const localY = clusterSample.y * leaf.scale;
    const rotatedX = localX * cos - localY * sin;
    const rotatedY = localX * sin + localY * cos;
    const clusterWorld = model.toWorld({
      x: leaf.x + rotatedX,
      y: leaf.y + rotatedY,
    });
    cluster[index3] = clusterWorld.x + randomBetween(-0.009, 0.009);
    cluster[index3 + 1] = clusterWorld.y + randomBetween(-0.009, 0.009);
    cluster[index3 + 2] = leaf.depth + randomBetween(-0.055, 0.055);
    const centerWorld = model.toWorld(leaf);
    centers[index2] = centerWorld.x;
    centers[index2 + 1] = centerWorld.y;

    seeds[i] = clusterSample.kind === 0 ? leaf.phase : random() * Math.PI * 2;
    tones[i] = randomBetween(-1, 1);
    sizes[i] = randomBetween(0.68, 1.58) * (clusterSample.kind === 2 ? 1.14 : 1);
    kinds[i] = clusterSample.kind;

    const directionTheta = random() * Math.PI * 2;
    const directionZ = randomBetween(-1, 1);
    const directionRadius = Math.sqrt(1 - directionZ * directionZ);
    freeDirections[index3] = Math.cos(directionTheta) * directionRadius;
    freeDirections[index3 + 1] = Math.sin(directionTheta) * directionRadius;
    freeDirections[index3 + 2] = directionZ;
    burstDistances[i] = randomBetween(0.72, 1.42);
    depthLayers[i] = random();
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geometry.setAttribute("aIdle", new THREE.BufferAttribute(idle, 3));
  geometry.setAttribute("aSingle", new THREE.BufferAttribute(single, 3));
  geometry.setAttribute("aCluster", new THREE.BufferAttribute(cluster, 3));
  geometry.setAttribute("aDigitTarget", new THREE.BufferAttribute(digit, 3));
  geometry.setAttribute("aDigitFrom", new THREE.BufferAttribute(digitFrom, 3));
  geometry.setAttribute("aClusterCenter", new THREE.BufferAttribute(centers, 2));
  geometry.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 1));
  geometry.setAttribute("aTone", new THREE.BufferAttribute(tones, 1));
  geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
  geometry.setAttribute("aKind", new THREE.BufferAttribute(kinds, 1));
  geometry.setAttribute("aFreeDirection", new THREE.BufferAttribute(freeDirections, 3));
  geometry.setAttribute("aBurstDistance", new THREE.BufferAttribute(burstDistances, 1));
  geometry.setAttribute("aDepthLayer", new THREE.BufferAttribute(depthLayers, 1));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 20);
  return geometry;
}

const particleVertexShader = `
  attribute vec3 aIdle;
  attribute vec3 aSingle;
  attribute vec3 aCluster;
  attribute vec3 aDigitTarget;
  attribute vec3 aDigitFrom;
  attribute vec2 aClusterCenter;
  attribute float aSeed;
  attribute float aTone;
  attribute float aSize;
  attribute float aKind;
  attribute vec3 aFreeDirection;
  attribute float aBurstDistance;
  attribute float aDepthLayer;

  uniform float uTime;
  uniform float uParticleTime;
  uniform float uMorph;
  uniform float uSpread;
  uniform float uScale;
  uniform float uScaleOpen;
  uniform float uPresetMix;
  uniform float uOpacity;
  uniform float uBaseHue;
  uniform float uHueShift;
  uniform float uPixelRatio;
  uniform float uParticleSize;
  uniform float uDigitMix;
  uniform float uDigitTransition;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vKind;
  varying float vDepthFactor;
  varying float vDigitMix;
  varying float vFlight;

  vec3 hsv2rgb(vec3 c) {
    vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
    return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
  }

  mat2 rotate2d(float angle) {
    float s = sin(angle);
    float c = cos(angle);
    return mat2(c, -s, s, c);
  }

  void main() {
    float morph = smoothstep(0.0, 1.0, clamp(uMorph, 0.0, 1.0));
    vec3 target = mix(aSingle, aCluster, smoothstep(0.0, 1.0, uPresetMix));
    float digitTransition = smoothstep(0.0, 1.0, clamp(uDigitTransition, 0.0, 1.0));
    float particleStagger = aSeed * 0.045;
    float rawTransition = clamp(
      (uDigitTransition - particleStagger) / max(0.001, 1.0 - particleStagger),
      0.0,
      1.0
    );
    float particleTransition = rawTransition * (2.0 - rawTransition);
    vec2 digitDelta = aDigitTarget.xy - aDigitFrom.xy;
    vec2 digitDirection = normalize(digitDelta + vec2(0.0001));
    vec2 digitPerpendicular = vec2(-digitDirection.y, digitDirection.x);
    float arcWeight = (0.11 + clamp(length(digitDelta) * 0.19, 0.0, 0.34)) *
      (0.58 + abs(aTone) * 0.42);
    vec3 digitPosition = mix(aDigitFrom, aDigitTarget, particleTransition);
    digitPosition.xy += digitPerpendicular * sin(3.14159265 * particleTransition) * arcWeight;
    digitPosition.z +=
      sin(3.14159265 * particleTransition) * (0.24 + aSeed * 0.82 + abs(aTone) * 0.2);
    float digitFlight = smoothstep(0.0, 1.0, uDigitMix) *
      sin(3.14159265 * particleTransition) *
      (1.0 - smoothstep(0.86, 1.0, digitTransition));
    target = mix(target, digitPosition, smoothstep(0.0, 1.0, uDigitMix));

    float clusterAmount = smoothstep(0.08, 0.92, uPresetMix);
    float flutterAngle =
      sin(uParticleTime * (0.72 + aSeed * 0.11) + aSeed) * 0.105 * clusterAmount;
    vec2 clusterCenter = aClusterCenter * clusterAmount;
    vec2 localDelta = target.xy - clusterCenter;
    target.xy = clusterCenter + rotate2d(flutterAngle) * localDelta;
    target.z +=
      sin(uParticleTime * (1.05 + aSeed * 0.08) + aSeed * 2.3) * 0.125 * clusterAmount;
    target *= uScale;

    float breath = sin(uParticleTime * 0.72 + aSeed * 0.9) * 0.018;
    vec3 targetWithBreath = target;
    targetWithBreath.xy *= 1.0 + breath;

    vec3 pos = mix(aIdle, targetWithBreath, morph);
    float radialWeight = 1.1 + length(target.xy) * 0.16 + aTone * 0.08;
    vec3 spreadDirection = normalize(pos + target * 0.18 + vec3(0.0001));
    pos += spreadDirection * uSpread * radialWeight * (1.0 + aKind * 0.12);
    pos += vec3(aTone, -aTone * 0.5, aSeed - 0.5) * uSpread * 0.18;

    float freedom = pow(uScaleOpen, 1.42);
    vec3 freeDrift = vec3(
      sin(uParticleTime * (0.72 + aSeed * 0.75) + aSeed * 17.0),
      cos(uParticleTime * (0.61 + aSeed * 0.68) + aSeed * 11.0),
      sin(uParticleTime * (0.83 + aSeed * 0.54) + aSeed * 7.0)
    ) * (0.012 + freedom * 0.14) * (0.72 + abs(aTone) * 0.28);
    freeDrift +=
      aFreeDirection * sin(uParticleTime * 0.9 + aSeed * 23.0) * freedom * 0.045;
    float digitHold = 1.0 - smoothstep(0.0, 1.0, uDigitMix);
    pos += freeDrift * digitHold;

    float depthLayer = smoothstep(0.0, 1.0, aDepthLayer);
    float depthBreath = sin(uParticleTime * (0.48 + aSeed * 0.42) + aSeed * 15.0);
    pos.z += uScaleOpen * mix(-1.55, 2.35, depthLayer) * digitHold;
    pos.z += uScaleOpen * depthBreath * (0.12 + abs(aTone) * 0.16) * digitHold;

    // The release begins quietly in the middle of the gesture and builds
    // continuously toward the fully open hand, so the silhouette never snaps
    // apart at a single threshold.
    float radialDistance = clamp(length(target.xy) / 2.6, 0.0, 1.0);
    float releaseStart = mix(0.58, 0.76, radialDistance) + aSeed * 0.035;
    float release = smoothstep(releaseStart, 1.0, uScaleOpen);
    float burst = release * (0.3 + smoothstep(0.0, 1.0, uScaleOpen) * 0.7) * morph;
    vec3 radialBurst = normalize(aFreeDirection + normalize(pos + target + vec3(0.0001)) * 0.72);
    vec3 tangentialBurst = normalize(vec3(-target.y, target.x, aTone * 2.4));
    pos += radialBurst * burst * (1.15 + aBurstDistance * 3.4) * digitHold;
    pos += tangentialBurst * burst * (0.1 + aBurstDistance * 0.26) * digitHold;

    float digitShimmer = sin(uParticleTime * 1.8 + aSeed * 28.0) * 0.012 * uDigitMix;
    pos.xy += normalize(aDigitTarget.xy + vec2(0.0001)) * digitShimmer;

    vec4 viewPosition = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * viewPosition;
    float growthPhase = clamp(uScaleOpen * 1.12 - (aSeed - 0.5) * 0.1, 0.0, 1.0);
    float particleGrowth = mix(0.34, 1.0, smoothstep(0.0, 1.0, growthPhase));
    float digitSizeScale = mix(1.0, 0.8, smoothstep(0.0, 1.0, uDigitMix));
    gl_PointSize = clamp(
      aSize * 40.0 * particleGrowth * (1.0 + digitFlight * 0.32) * digitSizeScale *
        uParticleSize / max(1.0, -viewPosition.z) * uPixelRatio,
      0.38,
      28.0
    );
    vDepthFactor = clamp(1.0 - (-viewPosition.z - 6.8) * 0.085, 0.5, 1.18);

    float hue = fract(uBaseHue + aTone * 0.065 + (aSeed - 0.5) * 0.038 + uHueShift);
    hue = fract(hue + aKind * 0.018);
    if (aTone > 0.88) hue = fract(hue + 0.1);
    if (aTone < -0.86) hue = fract(hue - 0.065);
    float saturation = mix(0.67, 0.98, smoothstep(-1.0, 1.0, aTone));
    saturation = mix(saturation, 0.76, aKind * 0.38);
    float brightness = 0.78 + (aTone + 1.0) * 0.105;
    brightness += aKind * 0.075;
    if (aKind > 1.5) {
      hue = fract(hue + 0.045 + aTone * 0.018);
      saturation = min(1.0, saturation + 0.12);
      brightness = min(1.0, brightness + 0.12);
    }
    vColor = hsv2rgb(vec3(hue, saturation, brightness));
    float growthAlpha = mix(0.72, 1.0, particleGrowth);
    float digitPresence = smoothstep(0.5, 0.74, aSeed);
    float digitDensityMask =
      1.0 - digitPresence * smoothstep(0.08, 0.82, uDigitMix) * 0.48;
    vAlpha =
      uOpacity *
      growthAlpha *
      (1.0 - smoothstep(0.0, 0.7, uPresetMix)) *
      digitDensityMask *
      mix(1.0, 0.86, smoothstep(0.0, 1.0, uDigitMix));
    vKind = aKind;
    vDigitMix = uDigitMix;
    vFlight = digitFlight;
  }
`;

const particleFragmentShader = `
  uniform float uOpacity;
  varying vec3 vColor;
  varying float vAlpha;
  varying float vKind;
  varying float vDepthFactor;
  varying float vDigitMix;
  varying float vFlight;

  void main() {
    vec2 point = gl_PointCoord - vec2(0.5);
    float radius = length(point) * 2.0;
    if (radius > 1.0) discard;
    float core = pow(max(0.0, 1.0 - radius), 2.25);
    float halo = exp(-radius * radius * 9.0) * 0.3;
    float alpha = (core + halo) * vAlpha;
    vec3 color = vColor * (0.88 + core * 0.62) * mix(0.78, 1.08, clamp(vDepthFactor, 0.0, 1.0));
    color = mix(color, vec3(1.0, 0.78, 0.5), smoothstep(0.8, 1.55, vKind) * 0.25);
    color += vec3(0.09, 0.025, 0.004) * core * vDigitMix;
    color += vec3(0.07, 0.018, 0.002) * core * vFlight;
    gl_FragColor = vec4(
      color,
      alpha * 0.83 * mix(0.55, 1.0, clamp(vDepthFactor, 0.0, 1.0)) *
        mix(1.0, 0.78, smoothstep(0.0, 1.0, vDigitMix))
    );
  }
`;

const ambientVertexShader = `
  attribute float aSeed;
  attribute float aSize;
  attribute float aHue;
  uniform float uTime;
  uniform vec2 uPointer;
  uniform float uPixelRatio;
  varying vec3 vColor;

  vec3 hsv2rgb(vec3 c) {
    vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
    return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
  }

  void main() {
    vec3 pos = position;
    float drift = uTime * (0.028 + aSeed * 0.03);
    pos.x += sin(drift + aSeed * 19.0) * 0.38;
    pos.y += cos(drift * 0.87 + aSeed * 12.0) * 0.3;
    pos.z += sin(drift * 0.61 + aSeed * 7.0) * 0.54;
    pos.xy += uPointer * (0.12 + aSeed * 0.3);

    vec4 viewPosition = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * viewPosition;
    gl_PointSize = clamp(aSize * (16.0 + aSeed * 15.0) / max(1.0, -viewPosition.z) * uPixelRatio, 0.65, 4.8);

    float twinkle = 0.64 + sin(uTime * (0.55 + aSeed * 0.7) + aSeed * 9.0) * 0.26;
    vColor = hsv2rgb(vec3(fract(aHue + uTime * 0.004), 0.38 + aSeed * 0.32, twinkle));
  }
`;

const ambientFragmentShader = `
  varying vec3 vColor;
  void main() {
    vec2 point = gl_PointCoord - vec2(0.5);
    float radius = length(point) * 2.0;
    if (radius > 1.0) discard;
    float glow = pow(1.0 - radius, 2.3);
    float halo = exp(-radius * radius * 10.0) * 0.2;
    gl_FragColor = vec4(vColor, (glow + halo) * 0.62);
  }
`;

const haloVertexShader = `
  attribute float aPhase;
  attribute float aOrbit;
  attribute float aSize;
  attribute float aTone;

  uniform float uTime;
  uniform float uMotionTime;
  uniform float uOpacity;
  uniform float uScale;
  uniform float uScaleOpen;
  uniform float uBaseHue;
  uniform float uHueShift;
  uniform float uPixelRatio;
  uniform float uParticleSize;

  varying vec3 vColor;

  vec3 hsv2rgb(vec3 c) {
    vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
    return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
  }

  void main() {
    float time = uMotionTime * (0.34 + aPhase * 0.4) + aPhase * 18.0;
    vec3 pos = position * uScale;
    float pulse = 0.72 + sin(time * 1.31) * 0.28;
    pos.x += cos(time) * aOrbit * pulse;
    pos.y += sin(time * 0.91) * aOrbit * 0.78;
    pos.z += sin(time * 1.17 + aPhase * 5.0) * aOrbit * 0.62;
    pos.z += uScaleOpen * mix(-0.9, 1.25, aPhase);
    pos += vec3(
      sin(time * 0.73),
      cos(time * 0.57),
      sin(time * 0.83)
    ) * (0.015 + uScaleOpen * 0.055);

    vec4 viewPosition = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * viewPosition;
    float haloGrowth = mix(0.48, 1.0, smoothstep(0.0, 1.0, uScaleOpen));
    gl_PointSize = clamp(
      aSize * 27.0 * haloGrowth * uParticleSize / max(1.0, -viewPosition.z) * uPixelRatio,
      0.42,
      7.5
    );

    float hue = fract(
      uBaseHue + uHueShift + aTone * 0.11 + sin(time * 0.2) * 0.025
    );
    vColor = hsv2rgb(vec3(hue, 0.6 + abs(aTone) * 0.36, 0.88 + aPhase * 0.12));
  }
`;

const haloFragmentShader = `
  uniform float uOpacity;
  varying vec3 vColor;

  void main() {
    vec2 point = gl_PointCoord - vec2(0.5);
    float radius = length(point) * 2.0;
    if (radius > 1.0) discard;
    float glow = pow(1.0 - radius, 2.2);
    gl_FragColor = vec4(vColor * (0.9 + glow * 0.45), glow * uOpacity * 0.62);
  }
`;

const clusterLeafVertexShader = `
  attribute float aTone;
  attribute float aPhase;

  uniform float uBaseHue;
  uniform float uHueShift;
  uniform float uFireMix;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vPhase;

  vec3 hsv2rgb(vec3 c) {
    vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
    return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
  }

  void main() {
    vUv = uv;
    vPhase = aPhase;
    float hue = fract(uBaseHue + aTone * 0.045 + uHueShift * 0.38);
    if (aTone > 0.82) hue = fract(hue + 0.05);
    if (aTone < -0.82) hue = fract(hue - 0.026);
    vColor = hsv2rgb(vec3(hue, 0.7 + abs(aTone) * 0.25, 0.88 + aPhase * 0.1));
    vec3 fireColor = hsv2rgb(vec3(fract(0.035 + aTone * 0.035), 0.88, 1.0));
    vColor = mix(vColor, fireColor, uFireMix * (0.3 + aPhase * 0.32));

    #ifdef USE_INSTANCING
      vec4 worldPosition = modelMatrix * instanceMatrix * vec4(position, 1.0);
    #else
      vec4 worldPosition = modelMatrix * vec4(position, 1.0);
    #endif
    gl_Position = projectionMatrix * viewMatrix * worldPosition;
  }
`;

const clusterLeafFragmentShader = `
  uniform sampler2D uMap;
  uniform float uOpacity;
  uniform float uFireMix;

  varying vec2 vUv;
  varying vec3 vColor;
  varying float vPhase;

  void main() {
    vec4 sprite = texture2D(uMap, vUv);
    if (sprite.a < 0.045) discard;
    float detail = dot(sprite.rgb, vec3(0.2126, 0.7152, 0.0722));
    vec3 color = vColor * (0.68 + detail * 0.4);
    color = mix(color, vec3(1.0, 0.82, 0.58), 0.06 + vPhase * 0.04);
    color *= 1.0 + uFireMix * (0.18 + vPhase * 0.16);
    gl_FragColor = vec4(color, sprite.a * uOpacity);
  }
`;

const cloudTrailVertexShader = `
  attribute float aAlpha;
  attribute float aSize;
  attribute float aTone;
  attribute float aPhase;

  uniform float uBaseHue;
  uniform float uHueShift;
  uniform float uPixelRatio;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vPhase;

  vec3 hsv2rgb(vec3 c) {
    vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
    return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
  }

  void main() {
    vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * viewPosition;
    gl_PointSize = clamp(
      aSize * (248.0 + aPhase * 64.0) * uPixelRatio / max(1.0, -viewPosition.z),
      1.2,
      50.0
    );
    float hue = fract(uBaseHue + aTone * 0.05 + uHueShift * 0.34);
    vColor = hsv2rgb(vec3(hue, 0.7 + abs(aTone) * 0.22, 0.86 + aPhase * 0.1));
    vAlpha = aAlpha;
    vPhase = aPhase;
  }
`;

const cloudTrailFragmentShader = `
  uniform sampler2D uMap;
  uniform float uOpacity;

  varying vec3 vColor;
  varying float vAlpha;
  varying float vPhase;

  void main() {
    vec4 sprite = texture2D(uMap, gl_PointCoord);
    if (sprite.a < 0.045) discard;
    float detail = dot(sprite.rgb, vec3(0.2126, 0.7152, 0.0722));
    vec3 color = vColor * (0.72 + detail * 0.34);
    color = mix(color, vec3(1.0, 0.88, 0.68), 0.04 + vPhase * 0.025);
    gl_FragColor = vec4(color, sprite.a * vAlpha * uOpacity);
  }
`;

const fireEmberVertexShader = `
  attribute float aAngle;
  attribute float aRadius;
  attribute float aHeight;
  attribute float aPhase;
  attribute float aSize;
  attribute float aSpeed;
  attribute float aTone;

  uniform vec3 uCenter;
  uniform float uRadius;
  uniform float uIntensity;
  uniform float uTime;
  uniform float uPixelRatio;

  varying vec3 vColor;
  varying float vAlpha;

  vec3 hsv2rgb(vec3 c) {
    vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
    return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
  }

  void main() {
    float angle = aAngle + uTime * aSpeed * (0.16 + aTone * 0.035);
    float orbit = uRadius * (0.82 + aRadius * 0.72);
    vec3 pos = uCenter;
    pos.x += cos(angle) * orbit;
    pos.z += sin(angle) * orbit * 0.7;
    pos.y +=
      (aHeight - 0.5) * uRadius * 1.9 +
      sin(angle * 1.7 + aPhase) * uRadius * 0.13;
    pos += vec3(
      sin(uTime * 0.9 + aPhase * 2.0),
      cos(uTime * 1.2 + aPhase * 1.7),
      sin(uTime * 0.7 + aPhase * 2.6)
    ) * uRadius * 0.055;

    vec4 viewPosition = modelViewMatrix * vec4(pos, 1.0);
    gl_Position = projectionMatrix * viewPosition;
    float flicker = 0.62 + sin(uTime * (2.1 + aTone * 0.8) + aPhase) * 0.38;
    gl_PointSize = clamp(
      aSize * flicker * uIntensity * (46.0 + aRadius * 44.0) /
        max(1.0, -viewPosition.z) * uPixelRatio,
      0.35,
      13.0
    );
    float hue = fract(0.015 + aTone * 0.035 + sin(angle) * 0.008);
    vColor = hsv2rgb(vec3(hue, 0.86, 1.0));
    vAlpha = uIntensity * flicker * (0.5 + aRadius * 0.5);
  }
`;

const fireEmberFragmentShader = `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec2 point = gl_PointCoord - vec2(0.5);
    float radius = length(point) * 2.0;
    if (radius > 1.0) discard;
    float core = pow(max(0.0, 1.0 - radius), 2.0);
    float halo = exp(-radius * radius * 7.0) * 0.25;
    gl_FragColor = vec4(vColor * (0.9 + core * 0.75), (core + halo) * vAlpha * 0.9);
  }
`;

class FallingLeaves {
  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.leaves = [];
    this.width = 0;
    this.height = 0;
    this.dpr = 1;
    this.sprite = null;
    this.active = false;
    this.lastDrawTimestamp = 0;
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.colors = [
      ["#9d2f17", "#ed6a2c", "#ffc06b"],
      ["#b73e1e", "#ff7a3d", "#f3a84d"],
      ["#7c2719", "#cc4925", "#f1a24a"],
      ["#a33b1d", "#e8632f", "#ffc585"],
      ["#8b3325", "#d85b34", "#e7a25b"],
      ["#8d4f1f", "#d9963f", "#f4ce82"],
    ];
    this.resize = this.resize.bind(this);
    this.draw = this.draw.bind(this);
    window.addEventListener("resize", this.resize, { passive: true });
    this.resize();
    this.reset();
    requestAnimationFrame(this.draw);
  }

  setLeafSprite(sprite) {
    this.sprite = sprite;
  }

  setActive(active) {
    this.active = active;
  }

  resize() {
    this.width = window.innerWidth;
    this.height = window.innerHeight;
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.context.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  reset() {
    const count = this.reducedMotion ? 10 : this.width < 760 ? 15 : 29;
    this.leaves = Array.from({ length: count }, (_, index) => this.makeLeaf(index, true));
  }

  makeLeaf(index, initial = false) {
    const depth = random();
    return {
      x: randomBetween(-80, this.width + 80),
      y: initial ? randomBetween(-this.height * 0.2, this.height * 0.94) : randomBetween(-220, -50),
      size: lerp(10, 39, Math.pow(depth, 0.75)) * (this.width < 760 ? 0.74 : 1),
      speed: lerp(12, 43, depth),
      sway: randomBetween(14, 68),
      swaySpeed: randomBetween(0.24, 0.58),
      phase: randomBetween(0, Math.PI * 2),
      angle: randomBetween(-Math.PI, Math.PI),
      spin: randomBetween(-0.42, 0.42),
      depth,
      opacity: lerp(0.13, 0.77, depth),
      colors: this.colors[index % this.colors.length],
      flip: randomBetween(0.33, 1),
      flipSpeed: randomBetween(0.4, 0.95),
      time: randomBetween(0, 40),
    };
  }

  drawLeaf(leaf) {
    const ctx = this.context;
    const sway = Math.sin(leaf.time * leaf.swaySpeed + leaf.phase) * leaf.sway;
    const localX = leaf.x + sway;
    const tilt = Math.sin(leaf.time * leaf.flipSpeed + leaf.phase) * 0.45 + 0.55;
    const scale = leaf.size;
    const gradient = ctx.createLinearGradient(-scale, -scale, scale, scale);
    gradient.addColorStop(0, leaf.colors[0]);
    gradient.addColorStop(0.56, leaf.colors[1]);
    gradient.addColorStop(1, leaf.colors[2]);

    ctx.save();
    ctx.translate(localX, leaf.y);
    ctx.rotate(leaf.angle);
    ctx.scale(leaf.flip * tilt, 0.72 + (1 - leaf.flip) * 0.2);
    ctx.globalAlpha = leaf.opacity;
    ctx.fillStyle = gradient;
    ctx.shadowColor = this.active ? "transparent" : "rgba(255, 104, 42, 0.12)";
    ctx.shadowBlur = this.active ? 0 : scale * 0.45;

    if (this.sprite) {
      const spriteHeight = scale * 2.4;
      const spriteWidth = spriteHeight * (this.sprite.width / this.sprite.height);
      ctx.drawImage(this.sprite, -spriteWidth * 0.5, -spriteHeight * 0.5, spriteWidth, spriteHeight);
      ctx.restore();
      return;
    }

    ctx.beginPath();
    LEAF_OUTLINE.forEach(([x, y], index) => {
      const px = (x / 2.05) * scale;
      const py = ((1.06 - y) / 2.15) * scale;
      if (index === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.closePath();
    ctx.fill();

    if (scale > 14) {
      ctx.shadowBlur = 0;
      ctx.globalAlpha = leaf.opacity * 0.34;
      ctx.strokeStyle = leaf.colors[2];
      ctx.lineWidth = Math.max(0.45, scale * 0.025);
      ctx.beginPath();
      ctx.moveTo(0, (1.06 + 0.18) / 2.15 * scale);
      ctx.lineTo(0, (1.06 - 2.2) / 2.15 * scale);
      ctx.moveTo(0, scale * 0.28);
      ctx.lineTo((-1.35 / 2.05) * scale, ((1.06 - 1.3) / 2.15) * scale);
      ctx.moveTo(0, scale * 0.31);
      ctx.lineTo((1.35 / 2.05) * scale, ((1.06 - 1.3) / 2.15) * scale);
      ctx.moveTo(0, scale * 0.47);
      ctx.lineTo((-1.66 / 2.05) * scale, ((1.06 - 0.78) / 2.15) * scale);
      ctx.moveTo(0, scale * 0.47);
      ctx.lineTo((1.66 / 2.05) * scale, ((1.06 - 0.78) / 2.15) * scale);
      ctx.stroke();
    }
    ctx.restore();
  }

  draw(timestamp) {
    const minimumFrameTime = this.active ? 1000 / 30 : 1000 / 60;
    if (timestamp - this.lastDrawTimestamp < minimumFrameTime - 1) {
      requestAnimationFrame(this.draw);
      return;
    }
    this.lastDrawTimestamp = timestamp;
    const delta = Math.min(0.04, (timestamp - (this.lastTimestamp || timestamp)) / 1000);
    this.lastTimestamp = timestamp;
    const ctx = this.context;
    ctx.clearRect(0, 0, this.width, this.height);

    this.leaves.sort((a, b) => a.depth - b.depth);
    for (const leaf of this.leaves) {
      leaf.time += delta;
      leaf.y += leaf.speed * delta;
      leaf.angle += leaf.spin * delta;
      leaf.x += Math.sin(leaf.time * 0.35 + leaf.phase) * 7 * delta;
      if (leaf.y > this.height + leaf.size * 2.2) {
        Object.assign(leaf, this.makeLeaf(Math.floor(random() * this.colors.length)));
      }
      this.drawLeaf(leaf);
    }
    requestAnimationFrame(this.draw);
  }
}

const POSE_ARM_SEGMENTS = [
  [11, 13],
  [13, 15],
  [15, 17],
  [15, 19],
  [12, 14],
  [14, 16],
  [16, 18],
  [16, 20],
];
const POSE_LEG_SEGMENTS = [
  [23, 25],
  [25, 27],
  [27, 29],
  [27, 31],
  [24, 26],
  [26, 28],
  [28, 30],
  [28, 32],
];
const POSE_TRACK_TTL = 950;
const POSE_IDENTITY_BREAK_MS = 320;

class PersonParticleVeil {
  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.width = 1;
    this.height = 1;
    this.dpr = 1;
    this.videoWidth = 0;
    this.videoHeight = 0;
    this.videoScale = 1;
    this.videoOffsetX = 0;
    this.videoOffsetY = 0;
    this.visible = true;
    this.cleared = false;
    this.trailBoostUntil = 0;
    this.lastFrameAt = performance.now();
    this.color = [255, 151, 93];
    this.secondaryColor = [255, 201, 139];
    const particleCount = window.matchMedia("(max-width: 820px)").matches ? 900 : 1400;
    this.poseSets = Array.from({ length: 4 }, (_, slot) => ({
      slot,
      lastSeenAt: 0,
      lastBodyCenterX: null,
      lastBodyCenterY: null,
      lastWidth: 0,
      particles: Array.from({ length: particleCount }, (_, index) => this.makeParticle(index)),
    }));
    this.resize();
    this.setColor(getComputedStyle(document.documentElement).getPropertyValue("--ember").trim());
  }

  makeParticle(index) {
    const kindRoll = random();
    const kind = kindRoll < 0.09 ? "head" : kindRoll < 0.4 ? "torso" : kindRoll < 0.68 ? "arm" : "leg";
    const segments = kind === "arm" ? POSE_ARM_SEGMENTS : kind === "leg" ? POSE_LEG_SEGMENTS : null;
    return {
      index,
      kind,
      segment: segments ? segments[Math.floor(random() * segments.length)] : null,
      u: random(),
      side: random() * 2 - 1,
      radial: Math.sqrt(random()),
      angle: random() * Math.PI * 2,
      phase: random() * Math.PI * 2,
      size: 0.82 + random() * 1.35,
      tone: random(),
      x: random() * window.innerWidth,
      y: random() * window.innerHeight,
      previousX: 0,
      previousY: 0,
      initialized: false,
    };
  }

  resize() {
    this.width = Math.max(1, window.innerWidth);
    this.height = Math.max(1, window.innerHeight);
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.context.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.updateVideoMapping();
    this.clear();
  }

  setVideoSize(width, height) {
    if (!width || !height) return;
    if (this.videoWidth === width && this.videoHeight === height) return;
    this.videoWidth = width;
    this.videoHeight = height;
    this.updateVideoMapping();
  }

  updateVideoMapping() {
    if (!this.videoWidth || !this.videoHeight) {
      this.videoScale = 1;
      this.videoOffsetX = 0;
      this.videoOffsetY = 0;
      return;
    }
    this.videoScale = Math.max(
      this.width / this.videoWidth,
      this.height / this.videoHeight,
    );
    this.videoOffsetX = (this.width - this.videoWidth * this.videoScale) * 0.5;
    this.videoOffsetY = (this.height - this.videoHeight * this.videoScale) * 0.5;
  }

  mapVideoPoint(x, y) {
    const mirroredX = 1 - x;
    return {
      x:
        (mirroredX * this.videoWidth * this.videoScale + this.videoOffsetX) /
        this.width,
      y:
        (y * this.videoHeight * this.videoScale + this.videoOffsetY) /
        this.height,
    };
  }

  setColor(hex) {
    const color = new THREE.Color(hex || "#ff572b");
    const passerby = color.clone().lerp(new THREE.Color("#6f9f98"), 0.36).offsetHSL(0, -0.1, 0.06);
    this.color = [
      Math.round(passerby.r * 255),
      Math.round(passerby.g * 255),
      Math.round(passerby.b * 255),
    ];
    const slotSeeds = ["#6f9f98", "#91a189", "#7295a1", "#9b897d"];
    this.slotColors = slotSeeds.map((seed) => {
      const slotColor = passerby.clone().lerp(new THREE.Color(seed), 0.22);
      return [
        Math.round(slotColor.r * 255),
        Math.round(slotColor.g * 255),
        Math.round(slotColor.b * 255),
      ];
    });
    const warm = color.clone().offsetHSL(0.02, 0.1, 0.24);
    this.secondaryColor = [
      Math.round(warm.r * 255),
      Math.round(warm.g * 255),
      Math.round(warm.b * 255),
    ];
  }

  setVisible(visible) {
    this.visible = visible;
    this.canvas.classList.toggle("is-suppressed", !visible);
    if (!visible) this.clear();
    this.cleared = !visible;
  }

  clear() {
    this.context.clearRect(0, 0, this.width, this.height);
  }

  pointForParticle(particle, landmarks, mirrored, time) {
    const point = (index) => {
      const landmark = landmarks[index];
      if (!landmark) return null;
      return mirrored
        ? this.mapVideoPoint(landmark.x, landmark.y)
        : { x: landmark.x, y: landmark.y };
    };
    const shoulderLeft = point(11);
    const shoulderRight = point(12);
    const hipLeft = point(23);
    const hipRight = point(24);
    if (!shoulderLeft || !shoulderRight || !hipLeft || !hipRight) return null;
    const shoulderWidth = Math.max(0.035, Math.hypot(
      shoulderRight.x - shoulderLeft.x,
      shoulderRight.y - shoulderLeft.y,
    ));

    if (particle.kind === "head") {
      const nose = point(0) || {
        x: (shoulderLeft.x + shoulderRight.x) * 0.5,
        y: (shoulderLeft.y + shoulderRight.y) * 0.5,
      };
      const earLeft = point(7) || shoulderLeft;
      const earRight = point(8) || shoulderRight;
      const centerX = (nose.x * 0.55 + (earLeft.x + earRight.x) * 0.225);
      const centerY = (nose.y * 0.6 + (earLeft.y + earRight.y) * 0.2);
      const radius = Math.max(0.022, shoulderWidth * 0.33);
      return {
        x: centerX + Math.cos(particle.angle) * particle.radial * radius * 1.08,
        y: centerY + Math.sin(particle.angle) * particle.radial * radius * 1.28,
      };
    }

    if (particle.kind === "torso") {
      const t = particle.u;
      const leftX = lerp(shoulderLeft.x, hipLeft.x, t);
      const rightX = lerp(shoulderRight.x, hipRight.x, t);
      const centerX = lerp(leftX, rightX, 0.5 + particle.side * 0.38);
      const centerY = lerp(
        (shoulderLeft.y + shoulderRight.y) * 0.5,
        (hipLeft.y + hipRight.y) * 0.5,
        t,
      );
      return {
        x: centerX + Math.sin(time * 0.8 + particle.phase) * 0.0015,
        y: centerY + Math.cos(time * 0.7 + particle.phase) * 0.0015,
      };
    }

    const [fromIndex, toIndex] = particle.segment;
    const from = point(fromIndex);
    const to = point(toIndex);
    if (!from || !to) return null;
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.max(0.001, Math.hypot(dx, dy));
    const thickness = Math.min(0.018, length * (particle.kind === "arm" ? 0.22 : 0.2));
    const offset =
      particle.side * thickness +
      Math.sin(time * 1.3 + particle.phase) * thickness * 0.16;
    return {
      x: lerp(from.x, to.x, particle.u) - (dy / length) * offset,
      y: lerp(from.y, to.y, particle.u) + (dx / length) * offset,
    };
  }

  pointForMaskParticle(particle, maskPoints, time) {
    if (!maskPoints?.length) return null;
    const pointCount = Math.floor(maskPoints.length / 3);
    const pointIndex = Math.floor(
      ((particle.index * 0.6180339887498949) % 1) * pointCount,
    );
    const offset = pointIndex * 3;
    const mapped = this.mapVideoPoint(maskPoints[offset], maskPoints[offset + 1]);
    particle.maskEdge = maskPoints[offset + 2] > 1.5;
    const jitter = particle.maskEdge ? 0.00035 : 0.00115;
    return {
      x: mapped.x + Math.sin(time * 1.4 + particle.phase) * jitter,
      y: mapped.y + Math.cos(time * 1.2 + particle.phase) * jitter,
    };
  }

  resetPoseSetParticles(poseSet) {
    for (const particle of poseSet.particles) {
      particle.initialized = false;
      particle.previousX = particle.x;
      particle.previousY = particle.y;
    }
  }

  updatePoseSetIdentity(poseSet, pose, now) {
    const previousSeenAt = poseSet.lastSeenAt;
    const previousX = poseSet.lastBodyCenterX;
    const previousY = poseSet.lastBodyCenterY;
    const stale = Boolean(previousSeenAt) && now - previousSeenAt > POSE_IDENTITY_BREAK_MS;
    const centerJump = previousX === null
      ? 0
      : Math.hypot(
          pose.bodyCenterX - previousX,
          pose.bodyCenterY - previousY,
        );
    const maximumJump = clamp(
      0.105 + Math.max(pose.width, poseSet.lastWidth || 0) * 0.28,
      0.13,
      0.23,
    );
    if (stale || centerJump > maximumJump) {
      this.resetPoseSetParticles(poseSet);
      this.trailBoostUntil = now + 220;
    }
    poseSet.lastSeenAt = now;
    poseSet.lastBodyCenterX = pose.bodyCenterX;
    poseSet.lastBodyCenterY = pose.bodyCenterY;
    poseSet.lastWidth = pose.width;
  }

  renderPoseSet(
    poseSet,
    pose,
    primary,
    delta,
    time,
    connectionProgress,
  ) {
    const now = performance.now();
    this.updatePoseSetIdentity(poseSet, pose, now);
    const { landmarks, maskPoints } = pose;
    const context = this.context;
    const baseColor = primary
      ? this.secondaryColor
      : this.slotColors?.[poseSet.slot % this.slotColors.length] || this.color;
    const primaryAlpha = 0.76 + connectionProgress * 0.2;
    context.fillStyle = `rgba(${baseColor[0]}, ${baseColor[1]}, ${baseColor[2]}, ${primary ? primaryAlpha : 0.64})`;
    context.strokeStyle = `rgba(${baseColor[0]}, ${baseColor[1]}, ${baseColor[2]}, ${primary ? 0.3 + connectionProgress * 0.12 : 0.21})`;
    context.lineWidth = primary ? 0.9 + connectionProgress * 0.2 : 0.7;
    const response = 1 - Math.exp(-(primary ? 19 + connectionProgress * 4 : 15) * delta);

    for (const particle of poseSet.particles) {
      const target =
        this.pointForMaskParticle(particle, maskPoints, time) ||
        this.pointForParticle(particle, landmarks, true, time);
      if (!target) continue;
      const targetX = target.x * this.width;
      const targetY = target.y * this.height;
      if (!particle.initialized) {
        particle.x = targetX;
        particle.y = targetY;
        particle.initialized = true;
      }
      particle.previousX = particle.x;
      particle.previousY = particle.y;
      particle.x = lerp(particle.x, targetX, response);
      particle.y = lerp(particle.y, targetY, response);
      const velocity = Math.hypot(particle.x - particle.previousX, particle.y - particle.previousY);
      if (velocity > 1.15 && particle.index % 7 === 0) {
        context.beginPath();
        context.moveTo(particle.previousX, particle.previousY);
        context.lineTo(particle.x, particle.y);
        context.stroke();
      }
      const size =
        particle.size *
        (primary ? 1.12 + connectionProgress * 0.34 : 0.9) *
        (0.85 + particle.tone * 0.28);
      context.fillRect(particle.x - size * 0.5, particle.y - size * 0.5, size, size);
      if (particle.maskEdge) {
        context.fillRect(
          particle.x - size * 0.82,
          particle.y - size * 0.82,
          size * 1.64,
          size * 1.64,
        );
      }
      if (particle.index % 31 === 0) {
        context.fillRect(particle.x - size, particle.y - size, size * 2, size * 2);
      }
    }
  }

  render(time, poses, primarySlot, delta, connectionProgress = 0) {
    if (!this.visible) {
      if (!this.cleared) {
        this.clear();
        this.cleared = true;
      }
      return;
    }
    this.cleared = false;
    const context = this.context;
    const trailBoosted = performance.now() < this.trailBoostUntil;
    const fade = clamp(
      1 - Math.exp(-(trailBoosted ? 8.5 : 4.25) * delta),
      0.045,
      trailBoosted ? 0.32 : 0.2,
    );
    context.globalCompositeOperation = "destination-out";
    context.fillStyle = `rgba(0, 0, 0, ${fade})`;
    context.fillRect(0, 0, this.width, this.height);
    context.globalCompositeOperation = "source-over";

    const livePoses = Array.isArray(poses) && poses.length ? poses : null;
    if (livePoses) {
      for (const pose of livePoses.slice(0, this.poseSets.length)) {
        this.renderPoseSet(
          this.poseSets[pose.slot],
          pose,
          pose.slot === primarySlot,
          delta,
          time,
          connectionProgress,
        );
      }
    }
    context.globalCompositeOperation = "source-over";
  }
}

class MapleExperience {
  constructor() {
    this.app = document.querySelector("#app");
    this.landing = document.querySelector("#landing");
    this.canvas = document.querySelector("#webglCanvas");
    this.personParticleCanvas = document.querySelector("#personParticleCanvas");
    this.webglAvailable = true;
    this.stage = "idle";
    this.occludedHandGateEnabled =
      new URL(window.location.href).searchParams.get("handGate") !== "off";
    this.preset = "single";
    this.presetTarget = 0;
    this.presetMix = 0;
    this.backgroundMode = "black";
    this.presetSettings = {
      single: { color: "#ff572b", density: 0.85, particleSize: 1.7 },
      cluster: { color: "#ff572b", density: 0.85, particleSize: 1.7 },
    };
    this.density = this.presetSettings.single.density;
    this.particleSize = this.presetSettings.single.particleSize;
    this.isCameraStarting = false;
    this.cameraReady = false;
    this.visionReady = false;
    this.poseReady = false;
    this.cameraStream = null;
    this.visionFilesetPromise = null;
    this.handLandmarkerPromise = null;
    this.poseLandmarkerPromise = null;
    this.visionModelBufferPromises = new Map();
    this.supportVisionPromise = null;
    this.video = document.querySelector("#cameraVideo");
    this.cameraBackdrop = document.querySelector("#cameraBackdrop");
    this.cameraBackdropVideo = document.querySelector("#cameraBackdropVideo");
    this.music = document.querySelector("#backgroundMusic");
    this.audioContext = null;
    this.musicGain = null;
    this.musicSource = null;
    this.musicPrimed = false;
    this.musicStarting = false;
    this.landmarkCanvas = document.querySelector("#landmarkCanvas");
    this.landmarkContext = this.landmarkCanvas.getContext("2d");
    this.handLandmarker = null;
    this.poseLandmarker = null;
    this.activePoseLandmarker = null;
    this.faceDetector = null;
    this.faceDetectorReady = false;
    this.poses = [];
    this.poseTracks = Array.from({ length: 4 }, (_, slot) => ({
      slot,
      centerX: 0,
      centerY: 0,
      velocityX: 0,
      velocityY: 0,
      width: 0,
      height: 0,
      lastSeenAt: 0,
      generation: 0,
    }));
    this.faces = [];
    this.poseCount = 0;
    this.primaryPose = null;
    this.lastPoseDetectionAt = 0;
    this.lastPoseCheckAt = 0;
    this.lastPoseSeenAt = 0;
    this.nextPoseDetectionAt = 0;
    this.lastPoseErrorAt = 0;
    this.primaryFace = null;
    this.faceCount = 0;
    this.lastFaceDetectionAt = 0;
    this.lastFaceSeenAt = 0;
    this.lastVideoTime = -1;
    this.lastDetectionAt = 0;
    this.lastHandMeasureAt = 0;
    this.nextHandDetectionAt = 0;
    this.lastHandDetectionDuration = 0;
    this.lastHandFrameTimestamp = 0;
    this.lastLandmarkDrawAt = 0;
    this.hands = [];
    this.activationHold = 0;
    this.activationPoseSlot = null;
    this.activationOpenHandGrace = 0;
    this.resetCooldown = 0;
    this.fistHold = 0;
    this.lastHandSeen = 0;
    this.toastTimer = 0;
    this.confettiTime = 0;
    this.digitCount = 0;
    this.digitCandidate = 0;
    this.digitCandidateSince = 0;
    this.digitLastSeenAt = 0;
    this.digitLastChangeAt = 0;
    this.digitMix = 0;
    this.digitTransition = 1;
    this.digitPointPools = new Map();
    this.digitTargetCache = new Map();
    this.spread = 0.15;
    this.targetSpread = 0.15;
    this.minModelScale = 0.68;
    this.singleMinModelScale = 0.82;
    this.maxModelScale = 1.04;
    this.modelScale = 0.9;
    this.targetScale = 0.9;
    this.autoRotateTarget = false;
    this.autoRotateBlend = 0;
    this.orbGesture = false;
    this.orbGestureCandidate = null;
    this.orbGestureCandidateSince = 0;
    this.orbBlend = 0;
    this.orbCenterScreen = new THREE.Vector2(0.5, 0.5);
    this.orbCenterSmooth = new THREE.Vector2(0.5, 0.5);
    this.orbRadius = 1.4;
    this.orbRadiusTarget = 1.4;
    this.orbPalmBaseline = 0;
    this.orbHandScale = 1;
    this.orbHandScaleTarget = 1;
    this.cloudGesture = false;
    this.cloudGestureCandidate = null;
    this.cloudGestureCandidateSince = 0;
    this.cloudGestureLastReadyAt = 0;
    this.cloudGuideActive = false;
    this.cloudBlend = 0;
    this.cloudCenterScreen = new THREE.Vector2(0.5, 0.5);
    this.cloudCenterSmooth = new THREE.Vector2(0.5, 0.5);
    this.cloudCenterPrevious = new THREE.Vector2(0.5, 0.5);
    this.cloudCenterVelocity = new THREE.Vector2();
    this.cloudHandBaseline = 0;
    this.cloudSizeScale = 1;
    this.cloudSizeScaleTarget = 1;
    this.cloudTrailSpawnDebt = 0;
    this.cloudTrailCursor = 0;
    this.cloudTrailPoints = [];
    this.cloudTrailPositionAttribute = null;
    this.cloudTrailAlphaAttribute = null;
    this.leafFlowBlend = 0;
    this.leafFlowOffset = 0;
    this.targetLeafMotionSpeed = 1;
    this.leafMotionSpeed = 1;
    this.leafMotionTime = 0;
    this.targetParticleMotionSpeed = 1;
    this.particleMotionSpeed = 1;
    this.particleMotionTime = 0;
    this.clusterFieldQuaternion = new THREE.Quaternion();
    this.rotationTargetQuaternion = new THREE.Quaternion();
    this.idleRotationQuaternion = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(-0.18, -0.24, 0.035, "YXZ"),
    );
    this.positionTiltQuaternion = new THREE.Quaternion();
    this.currentEuler = new THREE.Euler(0, 0, 0, "YXZ");
    this.pointer = new THREE.Vector2();
    this.isMobile = window.matchMedia("(max-width: 820px)").matches;
    this.baseRenderPixelRatio = Math.min(
      window.devicePixelRatio || 1,
      this.isMobile ? 1.4 : 1.6,
    );
    this.minRenderPixelRatio = this.isMobile ? 1 : 1.2;
    this.renderPixelRatio = this.baseRenderPixelRatio;
    this.renderFpsTarget = 60;
    this.renderAccumulator = 1;
    this.lastRenderTimestamp = 0;
    this.detectionLoad = 0;
    this.nextQualityCheckAt = 0;
    this.qualityRecoveryChecks = 0;
    this.lastFrameTime = performance.now();
    this.frameTime = 0;
    this.leafFall = new FallingLeaves(document.querySelector("#fallingLeafCanvas"));
    this.personParticles = new PersonParticleVeil(this.personParticleCanvas);
    this.poeticText = new PoeticParticleFlow(document.querySelector("#poeticTextCanvas"));
    this.bindUI();
    this.initScene();
    this.setupCameraInteraction();
    this.animate = this.animate.bind(this);
    requestAnimationFrame(this.animate);
  }

  bindUI() {
    this.presetButtons = [...document.querySelectorAll(".preset-card")];
    this.presetButtons.forEach((button) => {
      button.addEventListener("click", () => this.selectPreset(button.dataset.preset));
    });

    this.colorInput = document.querySelector("#baseColor");
    this.colorOutput = document.querySelector("#colorOutput");
    this.densitySlider = document.querySelector("#densitySlider");
    this.densityOutput = document.querySelector("#densityOutput");
    this.particleSizeSlider = document.querySelector("#particleSizeSlider");
    this.particleSizeOutput = document.querySelector("#particleSizeOutput");
    this.backgroundOutput = document.querySelector("#backgroundOutput");
    this.backgroundButtons = [...document.querySelectorAll(".background-option")];
    this.controlDock = document.querySelector("#controlDock");
    this.dockToggle = document.querySelector("#dockToggle");
    this.handCountOutput = document.querySelector("#handCount");
    this.cameraHintOutput = document.querySelector("#cameraHint");
    this.statusTextOutput = document.querySelector("#statusText");

    this.colorInput.addEventListener("input", () => this.applyColor(this.colorInput.value));
    document.querySelectorAll(".swatches button").forEach((button) => {
      button.addEventListener("click", () => this.applyColor(button.dataset.color));
    });

    const updateDensity = () => {
      const settings = this.presetSettings[this.preset];
      settings.density = Number(this.densitySlider.value) / 100;
      this.density = settings.density;
      const percent = Math.round(settings.density * 100);
      this.densityOutput.textContent = `${percent}%`;
      this.densitySlider.style.setProperty("--range-progress", `${percent}%`);
      if (this.preset === "single" && this.points) {
        this.points.geometry.setDrawRange(0, Math.floor(this.maxParticles * settings.density));
      }
      if (this.preset === "cluster" && this.clusterMesh && this.clusterLeaves) {
        this.clusterMesh.count = Math.max(
          100,
          Math.floor(this.clusterLeaves.length * (0.38 + settings.density * 0.62)),
        );
      }
    };
    this.densitySlider.addEventListener("input", updateDensity);
    updateDensity();

    const updateParticleSize = () => {
      const settings = this.presetSettings[this.preset];
      settings.particleSize = Number(this.particleSizeSlider.value) / 100;
      this.particleSize = settings.particleSize;
      const percent = Math.round(settings.particleSize * 100);
      this.particleSizeOutput.textContent = `${percent}%`;
      this.particleSizeSlider.style.setProperty("--range-progress", `${percent}%`);
      if (this.preset === "single" && this.particleUniforms) {
        this.particleUniforms.uParticleSize.value = settings.particleSize;
      }
      if (this.preset === "single" && this.haloUniforms) {
        this.haloUniforms.uParticleSize.value = settings.particleSize;
      }
    };
    this.particleSizeSlider.addEventListener("input", updateParticleSize);
    updateParticleSize();

    this.backgroundButtons.forEach((button) => {
      button.addEventListener("click", () => this.selectBackground(button.dataset.background));
    });
    this.cameraBackdropVideo.addEventListener("loadeddata", () => this.updateCameraBackdrop());
    this.syncBackgroundControls();

    this.dockToggle.addEventListener("click", () => {
      this.setControlDockCollapsed(!this.controlDock.classList.contains("is-collapsed"));
    });

    document.querySelector("#previewButton").addEventListener("click", async () => {
      if (this.stage === "active") return;
      await this.primeMusic();
      this.showToast("预览模式已开启 · 可试玩预设、颜色、密度与粒子大小");
      this.enterActive();
      document.querySelector("#statusText").textContent = "预览模式";
      document.querySelector("#liveStatus").classList.add("is-live");
    });

    document.querySelector("#fullscreenButton").addEventListener("click", () => this.toggleFullscreen());
    document.addEventListener("fullscreenchange", () => {
      const isFullscreen = Boolean(document.fullscreenElement);
      document.querySelector("#fullscreenButton span").textContent = isFullscreen ? "退出" : "全屏";
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.video.pause();
        this.cameraBackdropVideo.pause();
        return;
      }
      if (this.cameraReady) {
        this.video.play().catch(() => {});
        this.updateCameraBackdrop();
      }
      this.lastFrameTime = performance.now();
      this.lastVideoTime = -1;
    });

    window.addEventListener("keydown", (event) => {
      const target = event.target;
      const editingText =
        target instanceof HTMLElement &&
        (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
      if (event.code === "Space" && this.stage === "active" && !event.repeat && !editingText) {
        event.preventDefault();
        this.selectPreset(this.preset === "single" ? "cluster" : "single");
        return;
      }
      if (event.key.toLowerCase() === "r" && this.stage === "active") {
        this.resetToStandby("已重置");
      }
      if (event.key.toLowerCase() === "f") this.toggleFullscreen();
    });
  }

  initScene() {
    try {
      this.renderer = new THREE.WebGLRenderer({
        canvas: this.canvas,
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch (error) {
      this.webglAvailable = false;
      this.showToast("当前浏览器无法启动 WebGL，请尝试使用 Chrome 或 Safari。");
      console.error(error);
      return;
    }

    this.renderer.setPixelRatio(this.renderPixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setClearColor(0x040607, 1);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 90);
    this.camera.position.set(0, 0, 9.3);
    this.modelGroup = new THREE.Group();
    this.modelGroup.rotation.set(-0.18, -0.24, 0.035);
    this.rotationTargetQuaternion.copy(this.idleRotationQuaternion);
    this.scene.add(this.modelGroup);

    this.maxParticles = this.isMobile ? 26000 : 46000;
    const base = new THREE.Color(this.colorInput.value);
    const hsl = {};
    base.getHSL(hsl);
    this.baseHue = hsl.h;

    this.particleUniforms = {
      uTime: { value: 0 },
      uParticleTime: { value: 0 },
      uMorph: { value: 0 },
      uSpread: { value: this.spread },
      uScale: { value: this.modelScale },
      uScaleOpen: { value: 0 },
      uPresetMix: { value: 0 },
      uOpacity: { value: 0 },
      uBaseHue: { value: this.baseHue },
      uHueShift: { value: 0 },
      uPixelRatio: { value: this.renderPixelRatio },
      uParticleSize: { value: this.particleSize },
      uDigitMix: { value: 0 },
      uDigitTransition: { value: 1 },
    };

    this.particleMaterial = new THREE.ShaderMaterial({
      uniforms: this.particleUniforms,
      vertexShader: particleVertexShader,
      fragmentShader: particleFragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
    });

    this.points = new THREE.Points(new THREE.BufferGeometry(), this.particleMaterial);
    this.points.frustumCulled = false;
    this.modelGroup.add(this.points);

    this.createAmbientField(this.isMobile ? 850 : 1900);
    window.addEventListener("resize", () => this.onResize(), { passive: true });

    const pointerHandler = (event) => {
      this.pointer.set(
        (event.clientX / window.innerWidth) * 2 - 1,
        -((event.clientY / window.innerHeight) * 2 - 1),
      );
    };
    window.addEventListener("pointermove", pointerHandler, { passive: true });
    this.initializeLeafReference();
  }

  setControlDockCollapsed(collapsed) {
    this.controlDock.classList.toggle("is-collapsed", collapsed);
    this.dockToggle.setAttribute("aria-expanded", String(!collapsed));
    this.dockToggle.setAttribute("aria-label", collapsed ? "展开控制面板" : "收起控制面板");
    this.dockToggle.querySelector(".toggle-label").textContent = collapsed ? "展开" : "收起";
  }

  syncBackgroundControls() {
    this.backgroundButtons.forEach((button) => {
      button.classList.toggle("is-selected", button.dataset.background === this.backgroundMode);
    });
    this.backgroundOutput.textContent = this.backgroundMode === "camera" ? "摄像头" : "纯黑";
  }

  selectBackground(mode) {
    if (mode !== "black" && mode !== "camera") return;
    this.backgroundMode = mode;
    this.syncBackgroundControls();

    if (mode === "camera" && !this.cameraReady) {
      this.showToast("正在打开全屏摄像头背景");
      this.startCamera();
      return;
    }
    this.updateCameraBackdrop();
  }

  updateCameraBackdrop() {
    const live = this.backgroundMode === "camera" && this.cameraReady;
    this.cameraBackdrop.classList.toggle("is-visible", live);
    if (this.renderer) {
      this.renderer.setClearColor(0x040607, live ? 0 : 1);
    }

    if (live) {
      this.cameraBackdropVideo.play().catch(() => {});
    } else {
      this.cameraBackdropVideo.pause();
    }
  }

  syncPresetControls() {
    const settings = this.presetSettings[this.preset];
    const densityPercent = Math.round(settings.density * 100);
    const sizePercent = Math.round(settings.particleSize * 100);
    this.density = settings.density;
    this.particleSize = settings.particleSize;

    this.colorInput.value = settings.color;
    this.colorOutput.textContent = settings.color.toUpperCase();
    this.densitySlider.value = String(densityPercent);
    this.densityOutput.textContent = `${densityPercent}%`;
    this.densitySlider.style.setProperty("--range-progress", `${densityPercent}%`);
    this.particleSizeSlider.value = String(sizePercent);
    this.particleSizeOutput.textContent = `${sizePercent}%`;
    this.particleSizeSlider.style.setProperty("--range-progress", `${sizePercent}%`);
    document.documentElement.style.setProperty("--ember", settings.color);
    document.querySelectorAll(".swatches button").forEach((button) => {
      button.classList.toggle(
        "is-selected",
        button.dataset.color.toLowerCase() === settings.color.toLowerCase(),
      );
    });

    const color = new THREE.Color(settings.color);
    const hsl = {};
    color.getHSL(hsl);
    if (this.preset === "single") {
      this.baseHue = hsl.h;
      if (this.particleUniforms) {
        this.particleUniforms.uBaseHue.value = hsl.h;
        this.particleUniforms.uParticleSize.value = settings.particleSize;
      }
      if (this.haloUniforms) {
        this.haloUniforms.uBaseHue.value = hsl.h;
        this.haloUniforms.uParticleSize.value = settings.particleSize;
      }
      if (this.points) {
        this.points.geometry.setDrawRange(
          0,
          Math.floor(this.maxParticles * settings.density),
        );
      }
    } else {
      if (this.clusterUniforms) this.clusterUniforms.uBaseHue.value = hsl.h;
      if (this.cloudTrailUniforms) this.cloudTrailUniforms.uBaseHue.value = hsl.h;
      if (this.clusterMesh && this.clusterLeaves) {
        this.clusterMesh.count = Math.max(
          100,
          Math.floor(this.clusterLeaves.length * (0.38 + settings.density * 0.62)),
        );
      }
    }
  }

  async initializeLeafReference() {
    try {
      this.leafModel = await LeafReferenceModel.load(
        new URL("../assets/maple-reference.jpg", import.meta.url).href,
      );
      this.particleGeometry = makeParticleGeometry(this.maxParticles, this.leafModel);
      this.points.geometry.dispose();
      this.points.geometry = this.particleGeometry;
      this.points.geometry.setDrawRange(
        0,
        Math.floor(this.maxParticles * this.presetSettings.single.density),
      );
      this.prepareDigitTargetCache();
      this.setDigitTarget(this.digitCount);
      this.createLeafHalo(this.leafModel);
      this.createLeafCluster(this.leafModel);
      this.leafFall.setLeafSprite(this.leafModel.sprite);
    } catch (error) {
      console.error("Unable to extract the maple reference silhouette", error);
      this.showToast("参考图加载失败，请确认 assets 文件夹完整。");
    }
  }

  prepareDigitTargetCache() {
    for (let digit = 1; digit <= 3; digit += 1) {
      if (!this.digitPointPools.has(digit)) {
        this.digitPointPools.set(digit, buildDigitPointPool(String(digit)));
      }
      const pool = this.digitPointPools.get(digit);
      const positions = new Float32Array(this.maxParticles * 3);
      for (let i = 0; i < this.maxParticles; i += 1) {
        const point = pool[Math.floor(random() * pool.length)];
        const index3 = i * 3;
        positions[index3] = point.x + randomBetween(-0.032, 0.032);
        positions[index3 + 1] = point.y + randomBetween(-0.032, 0.032);
        positions[index3 + 2] = randomBetween(-0.1, 0.1);
      }
      this.digitTargetCache.set(digit, positions);
    }
  }

  captureCurrentDigitPositions() {
    const targetAttribute = this.particleGeometry?.getAttribute("aDigitTarget");
    const fromAttribute = this.particleGeometry?.getAttribute("aDigitFrom");
    const seedAttribute = this.particleGeometry?.getAttribute("aSeed");
    const toneAttribute = this.particleGeometry?.getAttribute("aTone");
    if (!targetAttribute || !fromAttribute || !seedAttribute || !toneAttribute) return;

    if (this.digitTransition >= 0.999) {
      fromAttribute.array.set(targetAttribute.array);
    } else {
      const from = fromAttribute.array;
      const target = targetAttribute.array;
      const seeds = seedAttribute.array;
      const tones = toneAttribute.array;
      const transition = clamp(this.digitTransition, 0, 1);
      for (let i = 0; i < this.maxParticles; i += 1) {
        const index3 = i * 3;
        const local = digitParticleProgress(transition, seeds[i]);
        const startX = from[index3];
        const startY = from[index3 + 1];
        const startZ = from[index3 + 2];
        const deltaX = target[index3] - startX;
        const deltaY = target[index3 + 1] - startY;
        const deltaLength = Math.max(0.0001, Math.hypot(deltaX, deltaY));
        const arc =
          (0.11 + clamp(deltaLength * 0.19, 0, 0.34)) *
          (0.58 + Math.abs(tones[i]) * 0.42) *
          Math.sin(Math.PI * local);
        const perpendicularX = -deltaY / deltaLength;
        const perpendicularY = deltaX / deltaLength;
        from[index3] = lerp(startX, target[index3], local) + perpendicularX * arc;
        from[index3 + 1] = lerp(startY, target[index3 + 1], local) + perpendicularY * arc;
        from[index3 + 2] =
          lerp(startZ, target[index3 + 2], local) +
          Math.sin(Math.PI * local) *
            (0.24 + seeds[i] * 0.82 + Math.abs(tones[i]) * 0.2);
      }
    }
    fromAttribute.needsUpdate = true;
  }

  setDigitTarget(count) {
    const digit = Math.round(clamp(count, 0, 3));
    const previousDigit = this.digitCount;
    if (!digit) {
      this.digitCount = 0;
      this.digitTransition = 1;
      return;
    }
    if (previousDigit === digit) return;
    if (!this.particleGeometry) {
      this.digitCount = digit;
      return;
    }
    const attribute = this.particleGeometry.getAttribute("aDigitTarget");
    const fromAttribute = this.particleGeometry.getAttribute("aDigitFrom");
    if (!attribute || !fromAttribute) return;
    if (!this.digitTargetCache.has(digit)) {
      this.prepareDigitTargetCache();
    }
    if (previousDigit > 0) {
      this.captureCurrentDigitPositions();
      this.digitTransition = 0;
    } else {
      this.digitTransition = 1;
    }
    attribute.array.set(this.digitTargetCache.get(digit));
    attribute.needsUpdate = true;
    this.digitCount = digit;
    this.digitLastChangeAt = performance.now();
  }

  createLeafHalo(model) {
    const count = this.isMobile ? 420 : 780;
    const positions = new Float32Array(count * 3);
    const phases = new Float32Array(count);
    const orbits = new Float32Array(count);
    const sizes = new Float32Array(count);
    const tones = new Float32Array(count);

    for (let i = 0; i < count; i += 1) {
      const index3 = i * 3;
      const boundaryPoint = model.pick(model.boundaryPixels);
      const world = model.toWorld(boundaryPoint);
      const radialLength = Math.max(0.001, Math.hypot(world.x, world.y));
      const offset = 0.035 + Math.pow(random(), 1.8) * 0.68;
      positions[index3] = world.x + (world.x / radialLength) * offset + randomBetween(-0.035, 0.035);
      positions[index3 + 1] =
        world.y + (world.y / radialLength) * offset + randomBetween(-0.035, 0.035);
      positions[index3 + 2] = randomBetween(-0.34, 0.46);
      phases[i] = random();
      orbits[i] = randomBetween(0.018, 0.145);
      sizes[i] = randomBetween(0.55, 1.45);
      tones[i] = randomBetween(-1, 1);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
    geometry.setAttribute("aOrbit", new THREE.BufferAttribute(orbits, 1));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute("aTone", new THREE.BufferAttribute(tones, 1));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 12);

    this.haloUniforms = {
      uTime: { value: 0 },
      uMotionTime: { value: 0 },
      uOpacity: { value: 0 },
      uScale: { value: 1 },
      uScaleOpen: { value: 0 },
      uBaseHue: { value: this.baseHue },
      uHueShift: { value: 0 },
      uPixelRatio: { value: this.renderPixelRatio },
      uParticleSize: { value: this.particleSize },
    };
    const material = new THREE.ShaderMaterial({
      uniforms: this.haloUniforms,
      vertexShader: haloVertexShader,
      fragmentShader: haloFragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
    });
    this.haloPoints = new THREE.Points(geometry, material);
    this.haloPoints.frustumCulled = false;
    this.modelGroup.add(this.haloPoints);
  }

  createLeafCluster(model) {
    const count = this.isMobile ? 170 : 290;
    const aspect = Math.max(0.55, window.innerWidth / Math.max(1, window.innerHeight));
    const leaves = buildLeafField(count, aspect);
    const clusterSettings = this.presetSettings.cluster;
    const clusterColor = new THREE.Color(clusterSettings.color);
    const clusterHsl = {};
    clusterColor.getHSL(clusterHsl);
    const texture = new THREE.CanvasTexture(model.sprite);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    texture.needsUpdate = true;
    this.clusterLeafTexture = texture;

    const textureAspect = model.sprite.width / model.sprite.height;
    const geometry = new THREE.PlaneGeometry(textureAspect, 1);
    const tones = new THREE.InstancedBufferAttribute(
      new Float32Array(leaves.map((leaf) => leaf.tone)),
      1,
    );
    const phases = new THREE.InstancedBufferAttribute(
      new Float32Array(leaves.map((leaf) => leaf.phase / (Math.PI * 2))),
      1,
    );
    geometry.setAttribute("aTone", tones);
    geometry.setAttribute("aPhase", phases);

    this.clusterUniforms = {
      uMap: { value: texture },
      uOpacity: { value: 0 },
      uBaseHue: { value: clusterHsl.h },
      uHueShift: { value: 0 },
      uFireMix: { value: 0 },
    };
    const material = new THREE.ShaderMaterial({
      uniforms: this.clusterUniforms,
      vertexShader: clusterLeafVertexShader,
      fragmentShader: clusterLeafFragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });

    this.clusterLeaves = leaves;
    this.clusterMesh = new THREE.InstancedMesh(geometry, material, leaves.length);
    this.clusterMesh.count = Math.max(
      100,
      Math.floor(leaves.length * (0.38 + clusterSettings.density * 0.62)),
    );
    this.clusterMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.clusterMesh.frustumCulled = false;
    this.clusterMesh.visible = false;
    this.modelGroup.add(this.clusterMesh);
    this.clusterDummy = new THREE.Object3D();
    this.clusterFlutterQuaternion = new THREE.Quaternion();
    this.clusterFlutterEuler = new THREE.Euler(0, 0, 0, "YXZ");
    this.createCloudTrail(texture, clusterHsl.h);
    this.createFireballEffects();
  }

  createCloudTrail(texture, baseHue) {
    const count = this.isMobile ? 72 : 144;
    const positions = new Float32Array(count * 3);
    const alphas = new Float32Array(count);
    const sizes = new Float32Array(count);
    const tones = new Float32Array(count);
    const phases = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      sizes[i] = randomBetween(0.3, 0.78);
      tones[i] = randomBetween(-1, 1);
      phases[i] = random();
      this.cloudTrailPoints.push({
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        age: 0,
        life: 1,
        alive: false,
      });
    }
    const geometry = new THREE.BufferGeometry();
    this.cloudTrailPositionAttribute = new THREE.BufferAttribute(positions, 3);
    this.cloudTrailAlphaAttribute = new THREE.BufferAttribute(alphas, 1);
    this.cloudTrailPositionAttribute.setUsage(THREE.DynamicDrawUsage);
    this.cloudTrailAlphaAttribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute("position", this.cloudTrailPositionAttribute);
    geometry.setAttribute("aAlpha", this.cloudTrailAlphaAttribute);
    geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute("aTone", new THREE.BufferAttribute(tones, 1));
    geometry.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 18);

    this.cloudTrailUniforms = {
      uMap: { value: texture },
      uOpacity: { value: 0 },
      uBaseHue: { value: baseHue },
      uHueShift: { value: 0 },
      uPixelRatio: { value: this.renderPixelRatio },
    };
    const material = new THREE.ShaderMaterial({
      uniforms: this.cloudTrailUniforms,
      vertexShader: cloudTrailVertexShader,
      fragmentShader: cloudTrailFragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
      blending: THREE.NormalBlending,
    });
    this.cloudTrail = new THREE.Points(geometry, material);
    this.cloudTrail.visible = false;
    this.cloudTrail.frustumCulled = false;
    this.cloudTrail.renderOrder = 3;
    this.modelGroup.add(this.cloudTrail);
  }

  createFireballEffects() {
    const glowCanvas = document.createElement("canvas");
    glowCanvas.width = 256;
    glowCanvas.height = 256;
    const glowContext = glowCanvas.getContext("2d");
    const gradient = glowContext.createRadialGradient(128, 128, 4, 128, 128, 126);
    gradient.addColorStop(0, "rgba(255, 235, 180, 0.9)");
    gradient.addColorStop(0.16, "rgba(255, 144, 54, 0.62)");
    gradient.addColorStop(0.44, "rgba(255, 72, 18, 0.22)");
    gradient.addColorStop(1, "rgba(255, 40, 0, 0)");
    glowContext.fillStyle = gradient;
    glowContext.fillRect(0, 0, 256, 256);
    const glowTexture = new THREE.CanvasTexture(glowCanvas);
    glowTexture.colorSpace = THREE.SRGBColorSpace;
    this.fireGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTexture,
        color: 0xff8a3d,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.fireGlow.visible = false;
    this.fireGlow.renderOrder = 1;
    this.modelGroup.add(this.fireGlow);

    const count = this.isMobile ? 520 : 960;
    const angles = new Float32Array(count);
    const radii = new Float32Array(count);
    const heights = new Float32Array(count);
    const phases = new Float32Array(count);
    const sizes = new Float32Array(count);
    const speeds = new Float32Array(count);
    const tones = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      angles[i] = randomBetween(0, Math.PI * 2);
      radii[i] = Math.pow(random(), 0.62);
      heights[i] = random();
      phases[i] = randomBetween(0, Math.PI * 2);
      sizes[i] = randomBetween(0.42, 1.7);
      speeds[i] = randomBetween(0.65, 1.9);
      tones[i] = randomBetween(-1, 1);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geometry.setAttribute("aAngle", new THREE.BufferAttribute(angles, 1));
    geometry.setAttribute("aRadius", new THREE.BufferAttribute(radii, 1));
    geometry.setAttribute("aHeight", new THREE.BufferAttribute(heights, 1));
    geometry.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute("aSpeed", new THREE.BufferAttribute(speeds, 1));
    geometry.setAttribute("aTone", new THREE.BufferAttribute(tones, 1));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 12);

    this.fireEmberUniforms = {
      uCenter: { value: new THREE.Vector3() },
      uRadius: { value: 1.4 },
      uIntensity: { value: 0 },
      uTime: { value: 0 },
      uPixelRatio: { value: this.renderPixelRatio },
    };
    const material = new THREE.ShaderMaterial({
      uniforms: this.fireEmberUniforms,
      vertexShader: fireEmberVertexShader,
      fragmentShader: fireEmberFragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    this.fireEmbers = new THREE.Points(geometry, material);
    this.fireEmbers.frustumCulled = false;
    this.fireEmbers.visible = false;
    this.fireEmbers.renderOrder = 4;
    this.modelGroup.add(this.fireEmbers);
  }

  updateLeafCluster(delta) {
    if (!this.clusterMesh || !this.clusterLeaves) return;
    this.cloudBlend = damp(
      this.cloudBlend,
      this.stage === "active" && this.presetTarget > 0.5 && this.cloudGesture ? 1 : 0,
      this.cloudGesture ? 5.4 : 5.8,
      delta,
    );
    this.orbBlend = damp(
      this.orbBlend,
      this.stage === "active" &&
        this.presetTarget > 0.5 &&
        this.orbGesture &&
        !this.cloudGesture
        ? 1
        : 0,
      this.orbGesture ? 9.5 : 12,
      delta,
    );
    this.orbCenterSmooth.x = damp(this.orbCenterSmooth.x, this.orbCenterScreen.x, 26, delta);
    this.orbCenterSmooth.y = damp(this.orbCenterSmooth.y, this.orbCenterScreen.y, 26, delta);
    this.cloudCenterPrevious.copy(this.cloudCenterSmooth);
    const cloudFollowRate = this.cloudGuideActive ? 34 : 22;
    this.cloudCenterSmooth.x = damp(
      this.cloudCenterSmooth.x,
      this.cloudCenterScreen.x,
      cloudFollowRate,
      delta,
    );
    this.cloudCenterSmooth.y = damp(
      this.cloudCenterSmooth.y,
      this.cloudCenterScreen.y,
      cloudFollowRate,
      delta,
    );
    this.cloudSizeScale = damp(
      this.cloudSizeScale,
      this.cloudSizeScaleTarget,
      12.5,
      delta,
    );
    if (delta > 0.0001) {
      const velocityX = (this.cloudCenterSmooth.x - this.cloudCenterPrevious.x) / delta;
      const velocityY = (this.cloudCenterSmooth.y - this.cloudCenterPrevious.y) / delta;
      const velocityBlend = 1 - Math.exp(-18 * delta);
      this.cloudCenterVelocity.x = lerp(this.cloudCenterVelocity.x, velocityX, velocityBlend);
      this.cloudCenterVelocity.y = lerp(this.cloudCenterVelocity.y, velocityY, velocityBlend);
    }
    const visibility =
      this.particleUniforms.uOpacity.value * THREE.MathUtils.smoothstep(this.presetMix, 0.12, 0.92);
    this.clusterUniforms.uOpacity.value =
      visibility * lerp(0.86, 0.98, Math.max(this.orbBlend, this.cloudBlend));
    this.clusterUniforms.uFireMix.value = this.orbBlend;
    this.clusterMesh.visible = visibility > 0.01;

    const time = this.leafMotionTime;
    const viewHeight = 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5)) * this.camera.position.z;
    const viewWidth = viewHeight * this.camera.aspect;
    const halfWidth = viewWidth * 0.5;
    const halfHeight = viewHeight * 0.5;
    const glowVisibility = visibility * this.orbBlend;
    this.orbRadius = damp(this.orbRadius, this.orbRadiusTarget, 9.2, delta);
    this.orbHandScale = damp(
      this.orbHandScale,
      this.orbHandScaleTarget,
      12.5,
      delta,
    );
    const orbVisualRadius = this.orbRadius * this.orbHandScale;
    const orbCenterX = clamp(
      (this.orbCenterSmooth.x - 0.5) * viewWidth * 0.92,
      -halfWidth * 0.48,
      halfWidth * 0.48,
    );
    const orbCenterY = clamp(
      (0.5 - this.orbCenterSmooth.y) * viewHeight * 0.92,
      -halfHeight * 0.46,
      halfHeight * 0.46,
    );
    const cloudCenterX = clamp(
      (this.cloudCenterSmooth.x - 0.5) * viewWidth * 0.9,
      -halfWidth * 0.68,
      halfWidth * 0.68,
    );
    const cloudCenterY = clamp(
      (0.5 - this.cloudCenterSmooth.y) * viewHeight * 0.9,
      -halfHeight * 0.62,
      halfHeight * 0.62,
    );
    this.fireGlow.position.set(orbCenterX, orbCenterY, 0.25);
    this.fireGlow.scale.setScalar(orbVisualRadius * 3.05);
    this.fireGlow.material.opacity = glowVisibility * 0.9;
    this.fireGlow.visible = glowVisibility > 0.01;
    this.fireEmbers.visible = glowVisibility > 0.01;
    this.fireEmberUniforms.uCenter.value.set(orbCenterX, orbCenterY, 0.12);
    this.fireEmberUniforms.uRadius.value = orbVisualRadius;
    this.fireEmberUniforms.uIntensity.value = glowVisibility;
    this.fireEmberUniforms.uTime.value = time;

    if (!this.clusterMesh.visible) {
      if (this.cloudTrail) {
        this.cloudTrail.visible = false;
        this.cloudTrailUniforms.uOpacity.value = 0;
      }
      return;
    }

    const flowing =
      this.stage === "active" &&
      this.presetTarget > 0.5 &&
      this.autoRotateTarget &&
      !this.orbGesture &&
      !this.cloudGesture;
    this.leafFlowBlend = damp(
      this.leafFlowBlend,
      flowing ? 1 : 0,
      flowing ? 5.4 : 7.4,
      delta,
    );
    this.leafFlowOffset +=
      delta * 1.8 * this.leafFlowBlend * this.leafMotionSpeed;
    const fieldMotionActive =
      this.stage === "active" &&
      this.presetTarget > 0.5 &&
      this.orbBlend < 0.25 &&
      this.cloudBlend < 0.18;
    const fieldSpan = halfWidth * 2.4;
    const dummy = this.clusterDummy;
    const orbLeafScale =
      0.9 *
      this.orbHandScale *
      lerp(0.86, 1.14, clamp((this.orbRadius - 1.15) / 1.2, 0, 1));
    for (let i = 0; i < this.clusterLeaves.length; i += 1) {
      const leaf = this.clusterLeaves[i];
      if (!Number.isFinite(leaf.fallY)) leaf.fallY = leaf.fieldY;
      if (fieldMotionActive) {
        if (leaf.fallDelay > 0) {
          leaf.fallDelay = Math.max(0, leaf.fallDelay - delta);
        } else {
          leaf.fallY -= delta * leaf.fallSpeed;
          if (leaf.fallY < -1.22) {
            leaf.fallY = randomBetween(1.08, 1.46);
            leaf.fallDelay = randomBetween(0.35, 1.8);
            leaf.fieldX = clamp(
              leaf.fieldX + randomBetween(-0.12, 0.12),
              -1.2,
              1.2,
            );
            leaf.fallSpeed = randomBetween(0.055, 0.13);
            leaf.size =
              randomBetween(0.42, 0.82) *
              lerp(0.68, 1.16, random());
            leaf.z = randomBetween(-2.5, 2.3);
            leaf.phase = random() * Math.PI * 2;
            leaf.swaySpeed = randomBetween(0.18, 0.46);
            leaf.spin = randomBetween(-0.28, 0.28);
            leaf.quaternion.setFromEuler(
              new THREE.Euler(
                randomBetween(-0.48, 0.48),
                randomBetween(-0.62, 0.62),
                randomBetween(-Math.PI, Math.PI),
                "YXZ",
              ),
            );
          }
        }
      }
      const fallingY = leaf.fallY;
      const naturalX =
        leaf.fieldX * halfWidth +
        Math.sin(time * leaf.swaySpeed + leaf.phase) * halfWidth * leaf.sway +
        Math.sin(time * leaf.swaySpeed * 0.57 + leaf.phase * 1.9) * halfWidth * leaf.sway * 0.42;
      const flowingX =
        THREE.MathUtils.euclideanModulo(
          naturalX + this.leafFlowOffset + fieldSpan * 0.5,
          fieldSpan,
        ) -
        fieldSpan * 0.5;
      const fieldY =
        fallingY * halfHeight +
        Math.sin(time * leaf.swaySpeed * 0.73 + leaf.phase) * halfHeight * leaf.sway * 0.9 +
        Math.cos(time * leaf.swaySpeed * 0.48 + leaf.phase * 1.4) *
          halfHeight *
          leaf.sway *
          0.35;
      const fieldZ = leaf.z + Math.sin(time * 0.52 + leaf.phase * 2.8) * leaf.zSway;

      const swirl = time * 0.24 + leaf.orbPhase * 0.13;
      const cos = Math.cos(swirl);
      const sin = Math.sin(swirl);
      const orbBaseX = leaf.orb.x * cos - leaf.orb.z * sin;
      const orbBaseZ = leaf.orb.x * sin + leaf.orb.z * cos;
      const orbBreath = 1 + Math.sin(time * 0.82 + leaf.orbPhase) * 0.045;
      const orbLocalX =
        orbBaseX * this.orbRadius * orbBreath +
        Math.sin(time * 1.25 + leaf.orbPhase * 2.3) * leaf.orbDrift * this.orbRadius;
      const orbLocalY =
        leaf.orb.y * this.orbRadius * orbBreath +
        Math.cos(time * 1.08 + leaf.orbPhase * 1.8) * leaf.orbDrift * this.orbRadius;
      const orbLocalZ =
        orbBaseZ * this.orbRadius * 0.78 +
        Math.sin(time * 0.94 + leaf.orbPhase * 2.7) * leaf.orbDrift * this.orbRadius * 1.4;
      const orbLayoutScale = lerp(1, this.orbHandScale, this.orbBlend);
      const orbX = orbCenterX + orbLocalX * orbLayoutScale;
      const orbY = orbCenterY + orbLocalY * orbLayoutScale;
      const orbZ = 0.1 + orbLocalZ * orbLayoutScale;
      const cloudBreath = 1 + Math.sin(time * 0.62 + leaf.cloudPhase) * 0.052;
      const cloudLocalX =
        leaf.cloud.x * 1.82 * cloudBreath * leaf.cloudSpread +
        Math.sin(time * 0.88 + leaf.cloudPhase * 2.1) * leaf.cloudDrift +
        Math.cos(time * 0.47 + leaf.cloudPhase * 3.2) * leaf.cloudDrift * 0.34;
      const cloudLocalY =
        leaf.cloud.y * 1.66 * cloudBreath * leaf.cloudSpread +
        Math.cos(time * 0.73 + leaf.cloudPhase * 1.6) * leaf.cloudDrift * 0.82 +
        Math.sin(time * 0.39 + leaf.cloudPhase * 2.7) * leaf.cloudDrift * 0.28;
      const cloudLocalZ =
        leaf.cloud.z * 1.16 +
        Math.sin(time * 0.81 + leaf.cloudPhase * 2.7) * leaf.cloudDrift * 1.65;
      const ambientX = lerp(flowingX, orbX, this.orbBlend);
      const ambientY = lerp(fieldY, orbY, this.orbBlend);
      const ambientZ = lerp(fieldZ, orbZ, this.orbBlend);
      const cloudProgress = smootherstep01(
        clamp(
          (this.cloudBlend - leaf.cloudDelay) / Math.max(0.001, 1 - leaf.cloudDelay),
          0,
          1,
        ),
      );
      const cloudLayoutScale = lerp(1, this.cloudSizeScale, cloudProgress);
      const cloudX = cloudCenterX + cloudLocalX * cloudLayoutScale;
      const cloudY = cloudCenterY + cloudLocalY * cloudLayoutScale;
      const cloudZ = 0.12 + cloudLocalZ * cloudLayoutScale;
      const transitionArc = Math.sin(Math.PI * cloudProgress);
      const travelX = cloudX - ambientX;
      const travelY = cloudY - ambientY;
      const travelLength = Math.max(0.001, Math.hypot(travelX, travelY));
      const curl = leaf.cloudArc * transitionArc;
      const positionX =
        lerp(ambientX, cloudX, cloudProgress) - (travelY / travelLength) * curl;
      const positionY =
        lerp(ambientY, cloudY, cloudProgress) +
        (travelX / travelLength) * curl +
        leaf.cloudLift * transitionArc;
      const positionZ =
        lerp(ambientZ, cloudZ, cloudProgress) + transitionArc * leaf.cloudLift * 0.9;
      const gatheredBlend = Math.max(this.orbBlend, cloudProgress);

      const flutter = Math.sin(time * (0.55 + leaf.sway) + leaf.phase) * leaf.flutter;
      this.clusterFlutterEuler.set(
        Math.sin(time * 0.43 + leaf.phase) *
            leaf.flutter *
            lerp(0.45, 1.12, cloudProgress) *
            lerp(1, leaf.cloudFlutter, cloudProgress) +
          Math.sin(time * 1.08 + leaf.cloudPhase) * 0.11 * cloudProgress,
        Math.cos(time * 0.37 + leaf.phase * 1.3) *
            leaf.flutter *
            lerp(0.58, 1.3, cloudProgress) *
            lerp(1, leaf.cloudFlutter, cloudProgress) +
          Math.cos(time * 1.16 + leaf.cloudPhase * 1.4) * 0.115 * cloudProgress,
        flutter + time * leaf.spin * lerp(1, 0.58, gatheredBlend),
      );
      this.clusterFlutterQuaternion.setFromEuler(this.clusterFlutterEuler);
      dummy.position.set(positionX, positionY, positionZ);
      dummy.quaternion.copy(leaf.quaternion).multiply(this.clusterFlutterQuaternion);
      const size =
        leaf.size *
        this.particleSize *
        (1 + Math.sin(time * 0.5 + leaf.phase) * 0.035) *
        lerp(lerp(1, orbLeafScale, this.orbBlend), leaf.cloudSize, cloudProgress) *
        lerp(1, this.cloudSizeScale, cloudProgress) *
        (1 + transitionArc * 0.035);
      dummy.scale.setScalar(size);
      dummy.updateMatrix();
      this.clusterMesh.setMatrixAt(i, dummy.matrix);
    }
    this.clusterMesh.instanceMatrix.needsUpdate = true;
    this.updateCloudTrail(delta, cloudCenterX, cloudCenterY, visibility);
  }

  updateCloudTrail(delta, centerX, centerY, visibility) {
    if (!this.cloudTrail || !this.cloudTrailPoints.length) return;
    const trailOpacity = visibility * this.cloudBlend;
    const targetUniformOpacity = trailOpacity > 0.004 ? 0.94 : 0;
    this.cloudTrailUniforms.uOpacity.value = damp(
      this.cloudTrailUniforms.uOpacity.value,
      targetUniformOpacity,
      targetUniformOpacity > 0 ? 15 : 8,
      delta,
    );
    this.cloudTrail.visible =
      trailOpacity > 0.004 || this.cloudTrailUniforms.uOpacity.value > 0.004;
    if (!this.cloudTrail.visible) return;

    const viewHeight =
      2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5)) * this.camera.position.z;
    const viewWidth = viewHeight * this.camera.aspect;
    const velocityX = clamp(this.cloudCenterVelocity.x * viewWidth * 0.9, -5.8, 5.8);
    const velocityY = clamp(-this.cloudCenterVelocity.y * viewHeight * 0.9, -4.8, 4.8);
    const previousCenterX = (this.cloudCenterPrevious.x - 0.5) * viewWidth * 0.9;
    const previousCenterY = (0.5 - this.cloudCenterPrevious.y) * viewHeight * 0.9;
    const worldSpeed = Math.hypot(velocityX, velocityY);
    this.cloudTrailSpawnDebt +=
      delta * this.cloudBlend * (23 + Math.min(78, worldSpeed * 18));

    let spawnCount = 0;
    while (this.cloudTrailSpawnDebt >= 1 && spawnCount < 7) {
      this.cloudTrailSpawnDebt -= 1;
      spawnCount += 1;
      const point = this.cloudTrailPoints[this.cloudTrailCursor];
      this.cloudTrailCursor = (this.cloudTrailCursor + 1) % this.cloudTrailPoints.length;
      const radius =
        Math.sqrt(random()) *
        randomBetween(0.42, 1.18) *
        lerp(1, this.cloudSizeScale, this.cloudBlend);
      const angle = randomBetween(0, Math.PI * 2);
      point.x =
        lerp(previousCenterX, centerX, randomBetween(0.04, 0.24)) +
        Math.cos(angle) * radius * 1.12 +
        randomBetween(-0.08, 0.08);
      point.y =
        lerp(previousCenterY, centerY, randomBetween(0.04, 0.24)) +
        Math.sin(angle) * radius * 0.68 +
        randomBetween(-0.08, 0.08);
      point.z = randomBetween(-0.32, 0.62);
      point.vx = -velocityX * 0.075 + randomBetween(-0.16, 0.16);
      point.vy = -velocityY * 0.06 + randomBetween(-0.12, 0.12);
      point.vz = randomBetween(-0.08, 0.1);
      point.age = 0;
      point.life = randomBetween(0.84, 1.58);
      point.alive = true;
    }

    const positions = this.cloudTrailPositionAttribute.array;
    const alphas = this.cloudTrailAlphaAttribute.array;
    for (let i = 0; i < this.cloudTrailPoints.length; i += 1) {
      const point = this.cloudTrailPoints[i];
      const index3 = i * 3;
      if (!point.alive) {
        alphas[i] = 0;
        continue;
      }
      point.age += delta;
      if (point.age >= point.life) {
        point.alive = false;
        alphas[i] = 0;
        continue;
      }
      const lifeProgress = point.age / point.life;
      const drift = 1 - lifeProgress;
      point.x +=
        point.vx * delta +
        Math.sin(this.leafMotionTime * 1.7 + i * 2.1) * 0.045 * drift * delta;
      point.y +=
        point.vy * delta +
        Math.cos(this.leafMotionTime * 1.35 + i * 1.7) * 0.035 * drift * delta;
      point.z += point.vz * delta;
      point.vx *= Math.exp(-1.25 * delta);
      point.vy =
        point.vy * Math.exp(-1.1 * delta) +
        Math.sin(this.leafMotionTime * 1.2 + i) * 0.018 * delta;
      positions[index3] = point.x;
      positions[index3 + 1] = point.y;
      positions[index3 + 2] = point.z;
      const fadeIn = clamp(point.age / 0.075, 0, 1);
      alphas[i] = fadeIn * Math.pow(1 - lifeProgress, 1.35) * this.cloudBlend * 0.9;
    }
    this.cloudTrailPositionAttribute.needsUpdate = true;
    this.cloudTrailAlphaAttribute.needsUpdate = true;
  }

  createAmbientField(count) {
    const positions = new Float32Array(count * 3);
    const seeds = new Float32Array(count);
    const sizes = new Float32Array(count);
    const hues = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      const index3 = i * 3;
      positions[index3] = randomBetween(-20, 20);
      positions[index3 + 1] = randomBetween(-12, 12);
      positions[index3 + 2] = randomBetween(-28, 3.8);
      seeds[i] = random();
      sizes[i] = randomBetween(0.45, 1.55);
      hues[i] = random();
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("aSeed", new THREE.BufferAttribute(seeds, 1));
    geometry.setAttribute("aSize", new THREE.BufferAttribute(sizes, 1));
    geometry.setAttribute("aHue", new THREE.BufferAttribute(hues, 1));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 40);

    this.ambientUniforms = {
      uTime: { value: 0 },
      uPointer: { value: new THREE.Vector2() },
      uPixelRatio: { value: this.renderPixelRatio },
    };
    const material = new THREE.ShaderMaterial({
      uniforms: this.ambientUniforms,
      vertexShader: ambientVertexShader,
      fragmentShader: ambientFragmentShader,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      blending: THREE.AdditiveBlending,
    });
    this.ambientPoints = new THREE.Points(geometry, material);
    this.ambientPoints.frustumCulled = false;
    this.scene.add(this.ambientPoints);
  }

  onResize() {
    if (!this.webglAvailable) return;
    const width = window.innerWidth;
    const height = window.innerHeight;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(this.renderPixelRatio);
    this.renderer.setSize(width, height, false);
    this.particleUniforms.uPixelRatio.value = this.renderPixelRatio;
    this.ambientUniforms.uPixelRatio.value = this.renderPixelRatio;
    if (this.haloUniforms) {
      this.haloUniforms.uPixelRatio.value = this.renderPixelRatio;
    }
    if (this.fireEmberUniforms) {
      this.fireEmberUniforms.uPixelRatio.value = this.renderPixelRatio;
    }
    this.personParticles?.resize();
    this.poeticText?.resize();
  }

  setRenderPixelRatio(value) {
    const next = clamp(
      Number(value) || this.minRenderPixelRatio,
      this.minRenderPixelRatio,
      this.baseRenderPixelRatio,
    );
    if (Math.abs(next - this.renderPixelRatio) < 0.01) return;
    this.renderPixelRatio = next;
    if (this.renderer) this.renderer.setPixelRatio(next);
    if (this.particleUniforms) this.particleUniforms.uPixelRatio.value = next;
    if (this.ambientUniforms) this.ambientUniforms.uPixelRatio.value = next;
    if (this.haloUniforms) this.haloUniforms.uPixelRatio.value = next;
    if (this.fireEmberUniforms) this.fireEmberUniforms.uPixelRatio.value = next;
  }

  setRenderFpsTarget(target) {
    if (this.renderFpsTarget === target) return;
    this.renderFpsTarget = target;
    this.renderAccumulator = 1;
    this.lastRenderTimestamp = 0;
  }

  updatePerformanceMode(now) {
    if (now < this.nextQualityCheckAt) return;
    this.nextQualityCheckAt = now + 1800;

    const active = this.stage === "active";
    const threshold = active ? 18 : 28;
    const underLoad =
      this.cameraReady &&
      this.visionReady &&
      this.detectionLoad > threshold;

    if (underLoad) {
      this.qualityRecoveryChecks = 0;
      this.setRenderFpsTarget(
        active ? (this.preset === "single" ? 36 : 30) : 30,
      );
      if (this.renderPixelRatio > this.minRenderPixelRatio + 0.01) {
        this.setRenderPixelRatio(this.renderPixelRatio - 0.1);
      }
      return;
    }

    this.qualityRecoveryChecks += 1;
    this.setRenderFpsTarget(
      active ? (this.preset === "single" ? 54 : 30) : 60,
    );
    if (
      this.qualityRecoveryChecks >= 3 &&
      this.renderPixelRatio < this.baseRenderPixelRatio - 0.01
    ) {
      this.setRenderPixelRatio(this.renderPixelRatio + 0.05);
      this.qualityRecoveryChecks = 0;
    }
  }

  setupCameraInteraction() {
    this.cameraButton = document.querySelector("#cameraButton");
    this.scanState = document.querySelector("#scanState");
    this.scanText = document.querySelector("#scanText");
    this.scanProgressBar = document.querySelector("#scanProgressBar");
    this.cameraError = document.querySelector("#cameraError");
    this.cameraErrorText = document.querySelector("#cameraErrorText");
    this.cameraButton.addEventListener("click", () => {
      this.primeMusic();
      this.startCamera();
    });
  }

  async primeMusic() {
    if (!this.music) return false;
    try {
      if (!this.audioContext) {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return false;
        this.audioContext = new AudioContextClass();
        this.musicGain = this.audioContext.createGain();
        this.musicGain.gain.value = 0;
        this.musicSource = this.audioContext.createMediaElementSource(this.music);
        this.musicSource.connect(this.musicGain);
        this.musicGain.connect(this.audioContext.destination);
        this.music.volume = 1;
      }

      if (this.audioContext.state === "suspended") {
        await this.audioContext.resume();
      }
      if (!this.musicPrimed) {
        this.music.currentTime = 0;
        await this.music.play();
        this.musicPrimed = true;
      }
      return true;
    } catch (error) {
      console.warn("Background music could not be primed", error);
      this.showToast("背景音乐未获得浏览器播放权限，请再次点击页面后重试");
      return false;
    }
  }

  startMusic() {
    if (!this.music || this.musicStarting) return;
    this.musicStarting = true;
    this.primeMusic()
      .then((ready) => {
        if (!ready) return;
        this.music.currentTime = 0;
        const playPromise = this.music.play();
        if (playPromise?.catch) playPromise.catch(() => {});
        const now = this.audioContext.currentTime;
        this.musicGain.gain.cancelScheduledValues(now);
        this.musicGain.gain.setValueAtTime(0, now);
        this.musicGain.gain.linearRampToValueAtTime(
          BACKGROUND_MUSIC_GAIN,
          now + 1.4,
        );
      })
      .catch((error) => console.warn("Background music could not start", error))
      .finally(() => {
        this.musicStarting = false;
      });
  }

  stopMusic() {
    if (!this.music) return;
    this.music.pause();
    this.music.currentTime = 0;
    if (this.musicGain && this.audioContext) {
      const now = this.audioContext.currentTime;
      this.musicGain.gain.cancelScheduledValues(now);
      this.musicGain.gain.setValueAtTime(0, now);
    }
  }

  async startCamera() {
    if (this.isCameraStarting) return;
    if (this.cameraReady) {
      if (!this.visionReady) {
        await this.initializeHandVision();
      } else if (!this.poseReady) {
        this.initSupportingVision().catch((error) => {
          console.error("Support vision retry failed", error);
          this.cameraButton.classList.remove("is-loading");
          this.cameraButton.querySelector(".button-label").textContent = "重试多人姿态";
          this.showToast("多人姿态尚未就绪；摄像头和手势识别仍可使用。");
        });
      }
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      this.showCameraError("当前页面无法调用摄像头。请使用 start.command 启动本地服务，并通过 localhost 打开。");
      return;
    }

    this.isCameraStarting = true;
    this.cameraButton.classList.add("is-loading");
    this.cameraButton.querySelector(".button-label").textContent = "正在连接";
    this.scanState.classList.add("is-visible");
    this.scanText.textContent = "正在请求摄像头权限";
    this.app.classList.add("has-camera");
    this.cameraError.classList.remove("is-visible");

    let stream = null;
    try {
      const cameraConstraints = {
        audio: false,
        video: {
          facingMode: "user",
          width: { ideal: 960 },
          height: { ideal: 540 },
          frameRate: { ideal: 30, max: 30 },
        },
      };
      try {
        stream = await this.withTimeout(
          navigator.mediaDevices.getUserMedia(cameraConstraints),
          24000,
          "CAMERA_PERMISSION_TIMEOUT",
        );
      } catch (error) {
        if (error?.name !== "OverconstrainedError") throw error;
        stream = await this.withTimeout(
          navigator.mediaDevices.getUserMedia({ audio: false, video: true }),
          16000,
          "CAMERA_PERMISSION_TIMEOUT",
        );
      }

      this.cameraStream = stream;
      const poseModelWarmup = this.getPoseModelBuffer(
        new URL("../vendor/pose_landmarker_lite.task", import.meta.url).href,
      );
      poseModelWarmup.catch(() => {});
      const handModelWarmup = this.initHandLandmarker();
      handModelWarmup.catch(() => {});
      this.video.srcObject = stream;
      this.cameraBackdropVideo.srcObject = stream;
      stream.getVideoTracks().forEach((track) => {
        track.addEventListener("ended", () => {
          if (this.cameraStream !== stream) return;
          this.stopCameraStream();
          this.showCameraError("摄像头连接已断开，请重新连接。");
        }, { once: true });
      });

      this.scanText.textContent = "摄像头已授权，正在读取画面";
      await this.waitForVideoReady(this.video, 9000);
      await this.withTimeout(this.video.play(), 5000, "CAMERA_VIDEO_TIMEOUT");
      this.cameraBackdropVideo.play().catch(() => {});
      this.cameraReady = true;
      this.isCameraStarting = false;
      this.resizeLandmarkCanvas();
      this.updateCameraBackdrop();
      document.querySelector("#cameraMode").textContent = "CAMERA READY · LOADING HAND AI";
      this.cameraButton.querySelector(".button-label").textContent = "加载手势识别";
      this.scanText.textContent = "摄像头已连接，正在加载手势识别模型…";
      this.scanState.classList.add("is-visible");

      await new Promise((resolve) => requestAnimationFrame(resolve));
      await this.initializeHandVision(handModelWarmup);
    } catch (error) {
      console.error(error);
      if (stream) stream.getTracks().forEach((track) => track.stop());
      this.stopCameraStream();
      this.isCameraStarting = false;
      this.cameraButton.classList.remove("is-loading");
      this.cameraButton.querySelector(".button-label").textContent = "重新连接摄像头";
      this.showCameraError(this.getCameraErrorMessage(error));
    }
  }

  async getVisionFileset() {
    if (!this.visionFilesetPromise) {
      const wasmPath = new URL("../vendor/wasm", import.meta.url).href;
      this.visionFilesetPromise = FilesetResolver.forVisionTasks(wasmPath)
        .catch((error) => {
          this.visionFilesetPromise = null;
          throw error;
        });
    }
    return this.visionFilesetPromise;
  }

  withTimeout(promise, timeoutMs, timeoutCode) {
    let timer = 0;
    const timeout = new Promise((_, reject) => {
      timer = window.setTimeout(() => {
        const error = new Error(timeoutCode);
        error.code = timeoutCode;
        reject(error);
      }, timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => window.clearTimeout(timer));
  }

  waitForVideoReady(video, timeoutMs) {
    if (video.readyState >= 2 && video.videoWidth > 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        cleanup();
        const error = new Error("CAMERA_VIDEO_TIMEOUT");
        error.code = "CAMERA_VIDEO_TIMEOUT";
        reject(error);
      }, timeoutMs);
      const cleanup = () => {
        window.clearTimeout(timeout);
        video.removeEventListener("loadeddata", onReady);
        video.removeEventListener("loadedmetadata", onReady);
        video.removeEventListener("error", onError);
      };
      const onReady = () => {
        if (video.readyState < 2 || video.videoWidth <= 0) return;
        cleanup();
        resolve();
      };
      const onError = () => {
        cleanup();
        const error = new Error("CAMERA_VIDEO_FAILED");
        error.code = "CAMERA_VIDEO_FAILED";
        reject(error);
      };
      video.addEventListener("loadeddata", onReady);
      video.addEventListener("loadedmetadata", onReady);
      video.addEventListener("error", onError, { once: true });
    });
  }

  stopCameraStream() {
    const stream = this.cameraStream;
    this.cameraStream = null;
    if (stream) stream.getTracks().forEach((track) => track.stop());
    this.video.srcObject = null;
    this.cameraBackdropVideo.srcObject = null;
    this.cameraReady = false;
    this.visionReady = false;
    this.poseReady = Boolean(this.poseLandmarker);
    this.updateCameraBackdrop();
  }

  getCameraErrorMessage(error) {
    if (error?.code === "CAMERA_PERMISSION_TIMEOUT") {
      return "摄像头没有及时响应，请检查系统摄像头权限后重试。";
    }
    if (error?.code === "CAMERA_VIDEO_TIMEOUT" || error?.code === "CAMERA_VIDEO_FAILED") {
      return "摄像头已授权，但没有收到画面。请关闭其他占用摄像头的应用后重试。";
    }
    if (error?.code === "HAND_MODEL_TIMEOUT") {
      return "摄像头已连接，但手势模型加载超时。请刷新页面后重试。";
    }
    const name = error?.name || "";
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      return "摄像头权限被拒绝，请在浏览器网站设置中允许后重试。";
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return "没有检测到可用摄像头，请连接摄像头后重试。";
    }
    if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
      return "摄像头正被其他应用占用，请关闭占用程序后重试。";
    }
    return "摄像头连接失败。请确认页面通过 HTTPS 或 localhost 打开，并检查系统摄像头权限。";
  }

  async createVisionTask(factory, options, label) {
    try {
      return await factory(options);
    } catch (gpuError) {
      console.warn(`${label} GPU delegate unavailable, falling back to CPU.`, gpuError);
      options.baseOptions.delegate = "CPU";
      return factory(options);
    }
  }

  async initializeHandVision(handModelPromise = null) {
    if (!this.cameraReady || this.isCameraStarting || this.visionReady) return;
    this.isCameraStarting = true;
    this.cameraButton.classList.add("is-loading");
    this.refreshCameraVisionStatus();
    try {
      await this.withTimeout(
        handModelPromise || this.initHandLandmarker(),
        120000,
        "HAND_MODEL_TIMEOUT",
      );
      this.visionReady = true;
      this.refreshCameraVisionStatus();
      this.initSupportingVision().catch((error) => {
        console.error("Support vision initialization failed", error);
        this.isCameraStarting = false;
        this.refreshCameraVisionStatus();
        this.showToast("手势交互已可用；多人姿态会在后台继续加载。");
      });
    } catch (error) {
      console.error("Hand model initialization failed", error);
      this.cameraButton.classList.remove("is-loading");
      this.cameraButton.querySelector(".button-label").textContent = "重试手势识别";
      document.querySelector("#cameraMode").textContent = "CAMERA READY · HAND AI RETRY";
      document.querySelector("#cameraHint").textContent = "摄像头画面已开启 · 点击按钮重试手势识别";
      this.scanText.textContent = "摄像头已连接，手势模型仍在准备，可点击重试";
      this.scanState.classList.add("is-visible");
      this.showToast(
        error?.code === "HAND_MODEL_TIMEOUT"
          ? "手势模型首次加载较慢；摄像头画面保持开启，可点击重试。"
          : "手势模型加载失败；摄像头画面保持开启，可点击重试。",
      );
    } finally {
      this.isCameraStarting = false;
    }
  }

  async initHandLandmarker() {
    if (this.handLandmarker) return this.handLandmarker;
    if (this.handLandmarkerPromise) return this.handLandmarkerPromise;
    this.handLandmarkerPromise = (async () => {
      const modelPath = new URL("../vendor/hand_landmarker.task", import.meta.url).href;
      const [vision, modelBuffer] = await Promise.all([
        this.getVisionFileset(),
        this.getHandModelBuffer(modelPath),
      ]);
      const options = {
        baseOptions: {
          modelAssetBuffer: modelBuffer,
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: 0.4,
        minHandPresenceConfidence: 0.4,
        minTrackingConfidence: 0.36,
      };
      this.handLandmarker = await this.createVisionTask(
        (taskOptions) => HandLandmarker.createFromOptions(vision, taskOptions),
        options,
        "Hand landmarker",
      );
      return this.handLandmarker;
    })().catch((error) => {
      this.handLandmarkerPromise = null;
      throw error;
    });
    return this.handLandmarkerPromise;
  }

  getHandModelBuffer(modelPath) {
    return this.getVisionModelBuffer(modelPath);
  }

  getPoseModelBuffer(modelPath) {
    return this.getVisionModelBuffer(modelPath);
  }

  getVisionModelBuffer(modelPath) {
    if (!this.visionModelBufferPromises.has(modelPath)) {
      const modelBufferPromise = fetch(modelPath, { cache: "force-cache" })
        .then((response) => {
          if (!response.ok) {
            throw new Error(`VISION_MODEL_HTTP_${response.status}`);
          }
          return response.arrayBuffer();
        })
        .then((buffer) => new Uint8Array(buffer));
      this.visionModelBufferPromises.set(modelPath, modelBufferPromise);
      modelBufferPromise.catch(() => {
        this.visionModelBufferPromises.delete(modelPath);
      });
    }
    return this.visionModelBufferPromises.get(modelPath);
  }

  async initPoseLandmarker() {
    if (this.poseLandmarker) return this.poseLandmarker;
    if (this.poseLandmarkerPromise) return this.poseLandmarkerPromise;

    this.poseLandmarkerPromise = (async () => {
      const modelPath = new URL(
        "../vendor/pose_landmarker_lite.task",
        import.meta.url,
      ).href;
      const [vision, modelBuffer] = await Promise.all([
        this.getVisionFileset(),
        this.getPoseModelBuffer(modelPath),
      ]);
      const options = {
        baseOptions: {
          modelAssetBuffer: modelBuffer,
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        numPoses: 4,
        minPoseDetectionConfidence: 0.48,
        minPosePresenceConfidence: 0.48,
        minTrackingConfidence: 0.45,
        outputSegmentationMasks: true,
      };
      const landmarker = await this.createVisionTask(
        (taskOptions) => PoseLandmarker.createFromOptions(vision, taskOptions),
        options,
        "Pose landmarker",
      );
      this.poseLandmarker = landmarker;
      this.poseReady = true;
      this.refreshCameraVisionStatus();
      return landmarker;
    })().catch((error) => {
      this.poseLandmarkerPromise = null;
      throw error;
    });

    return this.poseLandmarkerPromise;
  }

  refreshCameraVisionStatus() {
    if (!this.cameraReady) return;
    if (this.visionReady) {
      this.cameraButton.classList.remove("is-loading");
      this.cameraButton.querySelector(".button-label").textContent = "等待启动手势";
      document.querySelector("#cameraMode").textContent = this.poseReady
        ? "MULTI-PERSON POSE"
        : "HAND AI READY · POSE AI CACHING";
      document.querySelector("#cameraHint").textContent = this.poseReady
        ? "站到中央 · 双手五指张开"
        : "手势已连接 · 站到中央张开双手";
      this.scanText.textContent = this.poseReady
        ? "站到画面中央，双手五指完全张开"
        : "手势已连接，站到画面中央并张开双手五指";
      this.scanState.classList.add("is-visible");
      return;
    }
    this.cameraButton.classList.add("is-loading");
    this.cameraButton.querySelector(".button-label").textContent = this.visionReady
      ? "加载多人姿态"
      : "加载手势识别";
    document.querySelector("#cameraMode").textContent = this.visionReady
      ? "CAMERA READY · LOADING POSE AI"
      : "CAMERA READY · LOADING HAND AI";
    this.scanText.textContent = this.visionReady
      ? "手势识别已连接，正在加载多人姿态模型…"
      : "摄像头已连接，正在加载手势识别模型…";
    this.scanState.classList.add("is-visible");
  }

  async initSupportingVision() {
    if (this.poseReady) {
      this.refreshCameraVisionStatus();
      return;
    }
    if (this.supportVisionPromise) return this.supportVisionPromise;

    this.supportVisionPromise = (async () => {
      const vision = await this.getVisionFileset();
      const faceModelPath = new URL("../vendor/blaze_face_short_range.tflite", import.meta.url).href;
      await this.withTimeout(
        this.initPoseLandmarker(),
        180000,
        "POSE_MODEL_TIMEOUT",
      );

      const faceModelBuffer = await this.getVisionModelBuffer(faceModelPath);
      const faceOptions = {
        baseOptions: {
          modelAssetBuffer: faceModelBuffer,
          delegate: "GPU",
        },
        runningMode: "VIDEO",
        minDetectionConfidence: 0.55,
        minSuppressionThreshold: 0.3,
      };
      this.createVisionTask(
        (taskOptions) => FaceDetector.createFromOptions(vision, taskOptions),
        faceOptions,
        "Face detector",
      ).then((detector) => {
        this.faceDetector = detector;
        this.faceDetectorReady = Boolean(detector);
      }).catch((error) => {
        console.warn("Face detector unavailable; pose tracking remains active.", error);
      });
    })().catch((error) => {
      this.supportVisionPromise = null;
      throw error;
    });

    return this.supportVisionPromise;
  }

  showCameraError(message) {
    this.isCameraStarting = false;
    this.cameraButton.classList.remove("is-loading");
    this.cameraButton.querySelector(".button-label").textContent = "重新连接摄像头";
    this.app.classList.add("has-camera");
    this.cameraError.classList.add("is-visible");
    this.cameraErrorText.textContent = message;
    this.scanState.classList.add("is-visible");
    this.scanText.textContent = "摄像头未连接 · 可先使用无摄像头预览";
    this.showToast(message);
  }

  selectPreset(preset) {
    this.preset = preset;
    this.presetTarget = preset === "cluster" ? 1 : 0;
    if (this.stage === "active") {
      this.setRenderFpsTarget(preset === "single" ? 54 : 30);
    }
    this.presetButtons.forEach((button) => {
      button.classList.toggle("is-selected", button.dataset.preset === preset);
    });
    this.syncPresetControls();
    this.showToast(preset === "single" ? "已切换 · 一叶知秋" : "已切换 · 满屏秋叶");
  }

  applyColor(hex) {
    this.presetSettings[this.preset].color = hex;
    this.colorInput.value = hex;
    const color = new THREE.Color(hex);
    const hsl = {};
    color.getHSL(hsl);
    if (this.preset === "single") {
      this.baseHue = hsl.h;
      if (this.particleUniforms) this.particleUniforms.uBaseHue.value = hsl.h;
      if (this.haloUniforms) this.haloUniforms.uBaseHue.value = hsl.h;
    } else if (this.clusterUniforms) {
      this.clusterUniforms.uBaseHue.value = hsl.h;
      if (this.cloudTrailUniforms) this.cloudTrailUniforms.uBaseHue.value = hsl.h;
    }
    this.colorOutput.textContent = hex.toUpperCase();
    document.documentElement.style.setProperty("--ember", hex);
    this.personParticles?.setColor(hex);
    document.querySelectorAll(".swatches button").forEach((button) => {
      button.classList.toggle("is-selected", button.dataset.color.toLowerCase() === hex.toLowerCase());
    });
  }

  enterActive() {
    if (this.stage === "active") return;
    this.stage = "active";
    this.setRenderFpsTarget(this.preset === "single" ? 54 : 30);
    this.detectionLoad = 0;
    this.nextQualityCheckAt = performance.now() + 1800;
    this.activationHold = 0;
    this.activationPoseSlot = null;
    this.activationOpenHandGrace = 0;
    this.fistHold = 0;
    this.digitCandidate = 0;
    this.digitCandidateSince = performance.now();
    this.cloudGestureCandidate = null;
    this.cloudGestureLastReadyAt = 0;
    this.app.classList.add("is-active");
    this.landing.classList.add("is-hidden");
    this.personParticles.setVisible(false);
    this.poeticText.setActive(false);
    if (this.cameraReady) {
      this.backgroundMode = "camera";
      this.syncBackgroundControls();
      this.updateCameraBackdrop();
    }
    this.leafFall.setActive(true);
    document.querySelector("#fallingLeafCanvas").style.opacity = "0.16";
    this.startMusic();
    document.querySelector("#statusText").textContent = this.cameraReady
      ? this.poseReady
        ? "多人姿态已连接"
        : "手势交互已连接"
      : "预览模式";
    document.querySelector("#liveStatus").classList.add("is-live");
  }

  resetToStandby(message = "已归零") {
    if (this.stage !== "active") return;
    this.stage = "idle";
    this.setRenderFpsTarget(60);
    this.detectionLoad = 0;
    this.nextQualityCheckAt = performance.now() + 1800;
    this.activationHold = 0;
    this.activationPoseSlot = null;
    this.activationOpenHandGrace = 0;
    this.fistHold = 0;
    this.digitCount = 0;
    this.digitCandidate = 0;
    this.orbGesture = false;
    this.orbPalmBaseline = 0;
    this.orbHandScale = 1;
    this.orbHandScaleTarget = 1;
    this.cloudGesture = false;
    this.cloudGestureCandidate = null;
    this.cloudGuideActive = false;
    this.cloudBlend = 0;
    this.cloudHandBaseline = 0;
    this.cloudSizeScale = 1;
    this.cloudSizeScaleTarget = 1;
    this.cloudTrailSpawnDebt = 0;
    if (this.cloudTrail) {
      this.cloudTrail.visible = false;
      this.cloudTrailUniforms.uOpacity.value = 0;
    }
    this.targetScale = 0.9;
    this.resetCooldown = 1.15;
    this.backgroundMode = "black";
    this.syncBackgroundControls();
    this.updateCameraBackdrop();
    this.app.classList.remove("is-active");
    this.landing.classList.remove("is-hidden");
    this.personParticles.setVisible(true);
    this.poeticText.setActive(true);
    this.leafFall.setActive(false);
    this.stopMusic();
    document.querySelector("#fallingLeafCanvas").style.opacity = "1";
    document.querySelector("#liveStatus").classList.remove("is-live");
    document.querySelector("#statusText").textContent = "等待开始";
    this.scanState.classList.add("is-visible");
    this.scanText.textContent = this.cameraReady
      ? "回到画面中央，再次张开双手五指"
      : "站到画面中央，双手五指完全张开";
    if (this.cameraReady) {
      this.cameraButton.querySelector(".button-label").textContent = "等待启动手势";
    }
    this.showToast(`${message} · 光叶已散入秋夜`);
  }

  showToast(message) {
    const toast = document.querySelector("#toast");
    toast.textContent = message;
    toast.classList.add("is-visible");
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 2600);
  }

  toggleFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen?.();
      return;
    }
    const request = this.app.requestFullscreen || this.app.webkitRequestFullscreen;
    request?.call(this.app).catch(() => this.showToast("浏览器未允许进入全屏"));
  }

  resizeLandmarkCanvas() {
    const bounds = this.landmarkCanvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const width = Math.max(1, Math.round(bounds.width * dpr));
    const height = Math.max(1, Math.round(bounds.height * dpr));
    if (this.landmarkCanvas.width !== width || this.landmarkCanvas.height !== height) {
      this.landmarkCanvas.width = width;
      this.landmarkCanvas.height = height;
    }
  }

  detectHands(timestamp) {
    if (document.hidden || !this.cameraReady || !this.visionReady || this.video.readyState < 2) return;
    if (this.video.currentTime === this.lastVideoTime) return;
    const now = performance.now();
    if (now < this.nextHandDetectionAt) return;
    this.lastVideoTime = this.video.currentTime;
    this.nextHandDetectionAt = now + 40;
    this.lastHandMeasureAt = now;
    const startedAt = now;

    try {
      const result = this.handLandmarker.detectForVideo(this.video, timestamp);
      const allHands = result.landmarks.map((landmarks, index) =>
        this.analyzeHand(landmarks, result, index),
      );
      this.hands = this.smoothHands(this.filterHandsForPrimaryPerson(allHands), timestamp);
      this.lastDetectionAt = performance.now();
      if (this.lastDetectionAt - this.lastLandmarkDrawAt >= 40) {
        this.drawLandmarks(this.hands);
        this.lastLandmarkDrawAt = this.lastDetectionAt;
      }
      if (this.poseLandmarker && now >= this.nextPoseDetectionAt) {
        this.detectPoses(timestamp);
      }
    } catch (error) {
      console.error("Hand detection failed", error);
    } finally {
      this.lastHandDetectionDuration = performance.now() - startedAt;
      this.detectionLoad = this.detectionLoad
        ? lerp(this.detectionLoad, this.lastHandDetectionDuration, 0.16)
        : this.lastHandDetectionDuration;
      if (this.stage !== "active") this.detectPrimaryFace(timestamp);
    }
  }

  detectPoses(timestamp) {
    const detector =
      this.stage === "active"
        ? this.activePoseLandmarker || this.poseLandmarker
        : this.poseLandmarker;
    if (!detector || !this.cameraReady) return;
    const segmentationEnabled =
      detector === this.poseLandmarker && this.stage !== "active";
    this.nextPoseDetectionAt =
      performance.now() + (this.stage === "active" ? 320 : 140);
    this.lastPoseDetectionAt = performance.now();
    this.lastPoseCheckAt = this.lastPoseDetectionAt;
    try {
      const result = detector.detectForVideo(this.video, timestamp);
      const segmentationMasks = result.segmentationMasks || [];
      const detectedPoses = result.landmarks
        .map((landmarks, slot) => {
          const pose = this.analyzePose(landmarks, slot);
          if (pose && segmentationEnabled) {
            pose.maskPoints = this.samplePoseMask(segmentationMasks[slot]);
          }
          return pose;
        })
        .filter(Boolean);
      segmentationMasks.forEach((mask) => mask.close?.());
      const poses = this.assignStablePoseSlots(
        detectedPoses,
        this.lastPoseDetectionAt,
      );
      for (const pose of poses) {
        pose.maskPoints = this.separatePoseMaskPoints(pose, poses);
      }
      this.poses = poses;
      this.poseCount = poses.length;
      if (poses.length) {
        const ranked = [...poses].sort((a, b) => b.area - a.area);
        this.primaryPose = ranked[0];
        this.lastPoseSeenAt = performance.now();
        document.querySelector("#cameraMode").textContent =
          poses.length > 1 ? `${poses.length} PEOPLE · POSE TRACE` : "POSE TRACE · LOCKED";
      } else {
        this.primaryPose = null;
        document.querySelector("#cameraMode").textContent = "MULTI-PERSON POSE";
      }
    } catch (error) {
      const now = performance.now();
      if (now - this.lastPoseErrorAt > 2500) {
        console.warn("Pose detection failed", error);
        this.lastPoseErrorAt = now;
      }
    }
  }

  assignStablePoseSlots(poses, measuredAt) {
    if (!poses.length) return [];
    const tracks = this.poseTracks;
    const matches = [];

    poses.forEach((pose, poseIndex) => {
      tracks.forEach((track, trackIndex) => {
        if (!track.lastSeenAt || measuredAt - track.lastSeenAt > POSE_TRACK_TTL) return;
        const elapsed = clamp((measuredAt - track.lastSeenAt) / 1000, 0.03, 0.65);
        const predictedX = track.centerX + clamp(track.velocityX * elapsed, -0.16, 0.16);
        const predictedY = track.centerY + clamp(track.velocityY * elapsed, -0.12, 0.12);
        const centerDistance = Math.hypot(
          pose.bodyCenterX - predictedX,
          pose.bodyCenterY - predictedY,
        );
        const maximumDistance = clamp(
          0.12 + Math.max(pose.width, track.width) * 0.52,
          0.2,
          0.43,
        );
        const sizeChange = Math.abs(Math.log(
          Math.max(0.025, pose.height) / Math.max(0.025, track.height || pose.height),
        ));
        if (centerDistance > maximumDistance || sizeChange > 0.48) return;
        matches.push({
          poseIndex,
          trackIndex,
          score: centerDistance / maximumDistance + sizeChange * 0.55,
        });
      });
    });

    matches.sort((a, b) => a.score - b.score);
    const assignedPoses = new Map();
    const assignedTracks = new Set();
    for (const match of matches) {
      if (assignedPoses.has(match.poseIndex) || assignedTracks.has(match.trackIndex)) continue;
      assignedPoses.set(match.poseIndex, match.trackIndex);
      assignedTracks.add(match.trackIndex);
    }

    poses.forEach((pose, poseIndex) => {
      if (assignedPoses.has(poseIndex)) return;
      let freeTrackIndex = -1;
      let oldestSeenAt = Infinity;
      tracks.forEach((track, trackIndex) => {
        if (assignedTracks.has(trackIndex)) return;
        if (track.lastSeenAt < oldestSeenAt) {
          oldestSeenAt = track.lastSeenAt;
          freeTrackIndex = trackIndex;
        }
      });
      if (freeTrackIndex >= 0) {
        assignedPoses.set(poseIndex, freeTrackIndex);
        assignedTracks.add(freeTrackIndex);
      }
    });

    poses.forEach((pose, poseIndex) => {
      const trackIndex = assignedPoses.get(poseIndex);
      if (trackIndex === undefined) return;
      const track = tracks[trackIndex];
      const elapsed = Math.max(0.03, (measuredAt - (track.lastSeenAt || measuredAt - 140)) / 1000);
      const reusedIdentity = !track.lastSeenAt || measuredAt - track.lastSeenAt > POSE_TRACK_TTL;
      if (reusedIdentity) track.generation += 1;
      const rawVelocityX = (pose.bodyCenterX - track.centerX) / elapsed;
      const rawVelocityY = (pose.bodyCenterY - track.centerY) / elapsed;
      if (reusedIdentity) {
        track.velocityX = 0;
        track.velocityY = 0;
      } else {
        track.velocityX = lerp(track.velocityX || 0, rawVelocityX, 0.42);
        track.velocityY = lerp(track.velocityY || 0, rawVelocityY, 0.42);
      }
      track.centerX = pose.bodyCenterX;
      track.centerY = pose.bodyCenterY;
      track.width = pose.width;
      track.height = pose.height;
      track.lastSeenAt = measuredAt;
      pose.detectorSlot = pose.slot;
      pose.slot = track.slot;
      pose.trackGeneration = track.generation;
    });

    return poses
      .filter((pose) => Number.isInteger(pose.slot))
      .sort((a, b) => a.slot - b.slot);
  }

  separatePoseMaskPoints(pose, poses) {
    if (!pose.maskPoints?.length || poses.length < 2) return pose.maskPoints;
    const nearbyPoses = poses.filter(
      (other) =>
        other !== pose &&
        Math.hypot(
          other.bodyCenterX - pose.bodyCenterX,
          other.bodyCenterY - pose.bodyCenterY,
        ) < Math.max(0.32, (pose.width + other.width) * 0.62),
    );
    if (!nearbyPoses.length) return pose.maskPoints;

    const filtered = new Float32Array(pose.maskPoints.length);
    let writeIndex = 0;
    for (let index = 0; index < pose.maskPoints.length; index += 3) {
      const mapped = this.personParticles.mapVideoPoint(
        pose.maskPoints[index],
        pose.maskPoints[index + 1],
      );
      const poseDistance = Math.hypot(
        (mapped.x - pose.bodyCenterX) / Math.max(0.075, pose.width * 0.36),
        (mapped.y - pose.bodyCenterY) / Math.max(0.11, pose.height * 0.56),
      );
      let ownedByPose = true;
      for (const other of nearbyPoses) {
        const otherDistance = Math.hypot(
          (mapped.x - other.bodyCenterX) / Math.max(0.075, other.width * 0.36),
          (mapped.y - other.bodyCenterY) / Math.max(0.11, other.height * 0.56),
        );
        if (otherDistance < 0.92 && otherDistance + 0.13 < poseDistance) {
          ownedByPose = false;
          break;
        }
      }
      if (!ownedByPose) continue;
      filtered[writeIndex] = pose.maskPoints[index];
      filtered[writeIndex + 1] = pose.maskPoints[index + 1];
      filtered[writeIndex + 2] = pose.maskPoints[index + 2];
      writeIndex += 3;
    }
    return writeIndex > 240 ? filtered.slice(0, writeIndex) : pose.maskPoints;
  }

  samplePoseMask(mask) {
    if (!mask?.getAsFloat32Array || !mask.width || !mask.height) return null;
    const pixels = mask.getAsFloat32Array();
    const columns = 168;
    const rows = 120;
    const threshold = 0.42;
    const stepX = Math.max(1, Math.floor(mask.width / columns));
    const stepY = Math.max(1, Math.floor(mask.height / rows));
    let count = 0;
    for (let row = 0; row < rows; row += 1) {
      const pixelY = Math.min(
        mask.height - 1,
        Math.floor(((row + 0.5) / rows) * mask.height),
      );
      for (let column = 0; column < columns; column += 1) {
        const pixelX = Math.min(
          mask.width - 1,
          Math.floor(((column + 0.5) / columns) * mask.width),
        );
        if (pixels[pixelY * mask.width + pixelX] >= threshold) count += 1;
      }
    }
    if (!count) return null;
    const points = new Float32Array(count * 3);
    let writeIndex = 0;
    for (let row = 0; row < rows; row += 1) {
      const pixelY = Math.min(
        mask.height - 1,
        Math.floor(((row + 0.5) / rows) * mask.height),
      );
      for (let column = 0; column < columns; column += 1) {
        const pixelX = Math.min(
          mask.width - 1,
          Math.floor(((column + 0.5) / columns) * mask.width),
        );
        const confidence = pixels[pixelY * mask.width + pixelX];
        if (confidence < threshold) continue;
        const isEdge =
          pixels[pixelY * mask.width + Math.max(0, pixelX - stepX)] < threshold ||
          pixels[pixelY * mask.width + Math.min(mask.width - 1, pixelX + stepX)] < threshold ||
          pixels[Math.max(0, pixelY - stepY) * mask.width + pixelX] < threshold ||
          pixels[Math.min(mask.height - 1, pixelY + stepY) * mask.width + pixelX] < threshold;
        points[writeIndex] = (pixelX + 0.5) / mask.width;
        points[writeIndex + 1] = (pixelY + 0.5) / mask.height;
        points[writeIndex + 2] = confidence + (isEdge ? 2 : 0);
        writeIndex += 3;
      }
    }
    return points;
  }

  analyzePose(landmarks, slot) {
    if (!landmarks?.length) return null;
    const points = landmarks.map((landmark) => ({
      x: 1 - landmark.x,
      y: landmark.y,
      visibility: landmark.visibility ?? 1,
    }));
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const left = Math.min(...xs);
    const right = Math.max(...xs);
    const top = Math.min(...ys);
    const bottom = Math.max(...ys);
    const width = Math.max(0.001, right - left);
    const height = Math.max(0.001, bottom - top);
    const coreIndexes = [0, 11, 12, 23, 24];
    const coreVisibility =
      coreIndexes.reduce((total, index) => total + (landmarks[index]?.visibility ?? 1), 0) /
      coreIndexes.length;
    const shoulderWidth = distance2D(points[11], points[12]);
    const visibleBodyPoints = [0, 11, 12, 23, 24]
      .map((index) => points[index])
      .filter((point) => point && point.visibility >= 0.2);
    const bodyCenter = visibleBodyPoints.reduce(
      (center, point) => ({
        x: center.x + point.x / visibleBodyPoints.length,
        y: center.y + point.y / visibleBodyPoints.length,
      }),
      { x: 0, y: 0 },
    );
    const visibleShoulders = [points[11], points[12]].filter(
      (point) => point && point.visibility >= 0.2,
    );
    return {
      landmarks,
      slot,
      left,
      right,
      top,
      bottom,
      width,
      height,
      area: width * height,
      centerX: (left + right) * 0.5,
      centerY: (top + bottom) * 0.5,
      bodyCenterX: bodyCenter.x,
      bodyCenterY: bodyCenter.y,
      headY: points[0]?.y ?? top,
      shoulderY: visibleShoulders.length
        ? visibleShoulders.reduce((total, point) => total + point.y, 0) /
          visibleShoulders.length
        : bodyCenter.y,
      coreVisibility,
      shoulderWidth,
    };
  }

  evaluatePrimaryPerson(now = performance.now()) {
    const pose = this.primaryPose;
    if (!pose || now - this.lastPoseSeenAt > 420) {
      return { ready: false, reason: "请站到画面中央，让镜头看见身体" };
    }
    const centered =
      Math.abs(pose.bodyCenterX - 0.5) <= 0.2 &&
      pose.headY >= -0.02 &&
      pose.headY <= 0.78 &&
      pose.shoulderY >= 0.08 &&
      pose.shoulderY <= 0.92;
    if (!centered) {
      return { ready: false, reason: "请移动到画面正中央" };
    }
    const isDominant = this.poses.every(
      (other) => other.slot === pose.slot || pose.area >= other.area * 1.05,
    );
    if (!isDominant) {
      return { ready: false, reason: "请靠近镜头，成为画面中面积最大的人物" };
    }
    if (pose.area < 0.055 || pose.shoulderWidth < 0.07) {
      return { ready: false, reason: "请靠近镜头，让身体占据更完整的画面" };
    }
    if (pose.coreVisibility < 0.4) {
      return { ready: false, reason: "请正面朝向镜头，露出双肩与躯干" };
    }
    const faceRecentlyVisible =
      now - this.lastFaceSeenAt < 1800 && this.faces.length > 0;
    if (faceRecentlyVisible) {
      const faceAligned = this.faces.some(
        (face) =>
          Math.abs(face.centerX - pose.bodyCenterX) <= Math.max(0.22, pose.width * 0.68) &&
          face.centerY >= pose.top - 0.16 &&
          face.centerY <= pose.bottom + 0.12,
      );
      if (!faceAligned) {
        return { ready: false, reason: "请让面部落回中央人物范围内" };
      }
    }
    return { ready: true, reason: "中央人物已锁定" };
  }

  smoothHands(hands, timestamp) {
    const previousHands = this.hands || [];
    const measuredAt = this.lastHandMeasureAt || timestamp;
    const frameDelta = clamp(
      (measuredAt - (this.lastHandFrameTimestamp || measuredAt - 32)) / 1000,
      0.012,
      0.075,
    );
    this.lastHandFrameTimestamp = measuredAt;
    if (!hands.length) {
      return previousHands
        .filter((hand) => measuredAt - (hand.lastSeenAt || 0) < 95)
        .map((hand) => {
          const x = clamp(hand.x + (hand.velocityX || 0) * frameDelta * 0.72, 0, 1);
          const y = clamp(hand.y + (hand.velocityY || 0) * frameDelta * 0.72, 0, 1);
          return {
            ...hand,
            x,
            y,
            screenX: x,
            gestureEligible: false,
            completeness: Math.min(0.52, hand.completeness || 0),
          };
        });
    }
    if (!previousHands.length) {
      return hands.map((hand) => ({
        ...hand,
        rawX: hand.x,
        rawY: hand.y,
        velocityX: 0,
        velocityY: 0,
        lastSeenAt: measuredAt,
      }));
    }

    const available = previousHands.map((hand) => ({ hand, used: false }));

    const smoothedHands = hands.map((hand) => {
      let best = null;
      let bestDistance = Infinity;
      for (const entry of available) {
        if (entry.used) continue;
        const distance = distance2D(hand, entry.hand);
        const handednessPenalty = entry.hand.handedness === hand.handedness ? 0 : 0.12;
        if (distance + handednessPenalty < bestDistance) {
          bestDistance = distance + handednessPenalty;
          best = entry;
        }
      }
      if (!best || bestDistance > 0.3) {
        return {
          ...hand,
          rawX: hand.x,
          rawY: hand.y,
          velocityX: 0,
          velocityY: 0,
          lastSeenAt: measuredAt,
        };
      }
      best.used = true;
      const previous = best.hand;
      const rawVelocityX = (hand.x - (previous.rawX ?? previous.x)) / frameDelta;
      const rawVelocityY = (hand.y - (previous.rawY ?? previous.y)) / frameDelta;
      const velocityAlpha = 1 - Math.exp(-18 * frameDelta);
      const velocityX = clamp(
        lerp(previous.velocityX || 0, rawVelocityX, velocityAlpha),
        -6,
        6,
      );
      const velocityY = clamp(
        lerp(previous.velocityY || 0, rawVelocityY, velocityAlpha),
        -6,
        6,
      );
      const speed = Math.hypot(velocityX, velocityY);
      const response = smootherstep01(clamp(speed / 0.75, 0, 1));
      const positionAlpha = 1 - Math.exp(-lerp(27, 72, response) * frameDelta);
      const opennessAlpha = 1 - Math.exp(-lerp(26, 40, response) * frameDelta);
      const pinchAlpha = 1 - Math.exp(-lerp(34, 48, response) * frameDelta);
      const palmScaleAlpha = 1 - Math.exp(-lerp(24, 42, response) * frameDelta);
      const rotationAlpha = 1 - Math.exp(-lerp(20, 32, response) * frameDelta);
      const completenessAlpha = 1 - Math.exp(-25 * frameDelta);
      const leadTime = response * frameDelta * 0.82;
      const targetX = clamp(
        hand.x + clamp(velocityX * leadTime, -0.022, 0.022),
        0,
        1,
      );
      const targetY = clamp(
        hand.y + clamp(velocityY * leadTime, -0.022, 0.022),
        0,
        1,
      );
      const x = lerp(previous.x, targetX, positionAlpha);
      const y = lerp(previous.y, targetY, positionAlpha);
      const completeness = lerp(
        previous.completeness ?? hand.completeness,
        hand.completeness,
        completenessAlpha,
      );
      return {
        ...hand,
        x,
        y,
        screenX: x,
        rawX: hand.x,
        rawY: hand.y,
        velocityX,
        velocityY,
        lastSeenAt: measuredAt,
        openness: lerp(previous.openness, hand.openness, opennessAlpha),
        pinchOpenness: lerp(previous.pinchOpenness, hand.pinchOpenness, pinchAlpha),
        pinchRatio: lerp(previous.pinchRatio, hand.pinchRatio, pinchAlpha),
        palmScale: lerp(
          previous.palmScale ?? hand.palmScale,
          hand.palmScale,
          palmScaleAlpha,
        ),
        orientation: previous.orientation.clone().slerp(hand.orientation, rotationAlpha),
        completeness,
        gestureEligible: hand.gestureEligible,
      };
    });

    for (const entry of available) {
      if (entry.used || measuredAt - (entry.hand.lastSeenAt || 0) >= 95) continue;
      const hand = entry.hand;
      const x = clamp(hand.x + (hand.velocityX || 0) * frameDelta * 0.72, 0, 1);
      const y = clamp(hand.y + (hand.velocityY || 0) * frameDelta * 0.72, 0, 1);
      smoothedHands.push({
        ...hand,
        x,
        y,
        screenX: x,
        gestureEligible: false,
        completeness: Math.min(0.52, hand.completeness || 0),
      });
    }
    return smoothedHands;
  }

  detectPrimaryFace(timestamp) {
    if (this.stage === "active" || !this.faceDetectorReady || !this.faceDetector) return;
    if (timestamp - this.lastFaceDetectionAt < 700) return;
    this.lastFaceDetectionAt = timestamp;

    try {
      const result = this.faceDetector.detectForVideo(this.video, timestamp);
      const videoWidth = Math.max(1, this.video.videoWidth);
      const videoHeight = Math.max(1, this.video.videoHeight);
      const faces = result.detections
        .filter((detection) => detection.boundingBox)
        .map((detection) => {
          const box = detection.boundingBox;
          const width = box.width / videoWidth;
          const height = box.height / videoHeight;
          const centerX = (box.originX + box.width * 0.5) / videoWidth;
          const centerY = (box.originY + box.height * 0.5) / videoHeight;
          const confidence = detection.categories?.[0]?.score || 0;
          const centerScore = 1 - Math.min(1, Math.abs(centerX - 0.5) * 1.85);
          const sizeScore = clamp((width * height) / 0.075, 0, 1);
          return {
            width,
            height,
            area: width * height,
            centerX: 1 - centerX,
            centerY,
            top: box.originY / videoHeight,
            bottom: (box.originY + box.height) / videoHeight,
            left: 1 - (box.originX + box.width) / videoWidth,
            right: 1 - box.originX / videoWidth,
            confidence,
            score: centerScore * 0.55 + sizeScore * 0.35 + confidence * 0.1,
          };
        })
        .sort((a, b) => b.score - a.score);

      this.faceCount = faces.length;
      if (faces.length) {
        this.faces = faces;
        this.primaryFace = this.primaryPose
          ? [...faces].sort((a, b) => {
              const aDistance =
                Math.abs(a.centerX - this.primaryPose.centerX) +
                Math.abs(a.centerY - this.primaryPose.centerY) * 0.4;
              const bDistance =
                Math.abs(b.centerX - this.primaryPose.centerX) +
                Math.abs(b.centerY - this.primaryPose.centerY) * 0.4;
              return aDistance - bDistance || b.area - a.area;
            })[0]
          : faces[0];
        this.lastFaceSeenAt = performance.now();
        document.querySelector("#cameraMode").textContent =
          this.poseCount > 1
            ? `${this.poseCount} PEOPLE · POSE TRACE`
            : this.poseCount
              ? "POSE TRACE · LOCKED"
              : `${faces.length} FACE${faces.length > 1 ? "S" : ""} · SCANNING`;
      } else if (performance.now() - this.lastFaceSeenAt > 1100) {
        this.faces = [];
        this.primaryFace = null;
        this.faceCount = 0;
        document.querySelector("#cameraMode").textContent =
          this.poseCount > 1
            ? `${this.poseCount} PEOPLE · POSE TRACE`
            : this.poseCount
              ? "POSE TRACE · LOCKED"
              : "MULTI-PERSON POSE";
      }
    } catch (error) {
      console.warn("Primary-person face detection failed", error);
    }
  }

  filterHandsForPrimaryPerson(hands) {
    const now = performance.now();
    if (this.primaryPose && now - this.lastPoseSeenAt < 420) {
      const singlePose = this.poses.length <= 1;
      const bodyMargin = singlePose ? 0.2 : 0.12;
      const wristTolerance = singlePose ? 0.5 : 0.46;
      const wrists = [15, 16, 19, 20]
        .map((index) => this.primaryPose.landmarks[index])
        .filter(Boolean)
        .map((landmark) => ({ x: 1 - landmark.x, y: landmark.y }));
      return hands.filter((hand) => {
        const nearestWrist = wrists.reduce(
          (nearest, wrist) => Math.min(nearest, distance2D(hand, wrist)),
          Infinity,
        );
        const insideReach =
          hand.x >= this.primaryPose.left - bodyMargin &&
          hand.x <= this.primaryPose.right + bodyMargin &&
          hand.y >= this.primaryPose.top - bodyMargin &&
          hand.y <= this.primaryPose.bottom + bodyMargin;
        return insideReach && (singlePose || nearestWrist < wristTolerance);
      });
    }
    if (!this.primaryFace || !this.faces?.length) return hands;
    const maxDistance = Math.max(0.22, this.primaryFace.width * 2.5);
    return hands.filter((hand) => {
      let closestFace = this.faces[0];
      let closestDistance = Infinity;
      for (const face of this.faces) {
        const faceDistance =
          Math.abs(hand.x - face.centerX) / Math.max(0.055, face.width) +
          Math.max(0, face.top - hand.y) * 0.8;
        if (faceDistance < closestDistance) {
          closestDistance = faceDistance;
          closestFace = face;
        }
      }
      return (
        closestFace === this.primaryFace &&
        Math.abs(hand.x - this.primaryFace.centerX) <= maxDistance &&
        hand.y >= Math.max(0, this.primaryFace.top - this.primaryFace.height * 1.9)
      );
    });
  }

  analyzeHand(landmarks, result, index) {
    const wrist = landmarks[0];
    const middleMcp = landmarks[9];
    const palmSize = Math.max(0.025, distance3D(wrist, middleMcp));
    const palmBreadth = distance3D(landmarks[5], landmarks[17]);
    const apparentPalmSize = Math.max(palmSize, palmBreadth * 0.92);
    const tips = [8, 12, 16, 20];
    const mcps = [5, 9, 13, 17];
    const extensions = tips.map((tipIndex, fingerIndex) =>
      clamp(
        (distance3D(wrist, landmarks[tipIndex]) / Math.max(0.01, distance3D(wrist, landmarks[mcps[fingerIndex]])) -
          1.1) /
          0.82,
        0,
        1,
      ),
    );
    const fingerExtension =
      extensions.reduce((total, value) => total + value, 0) / extensions.length;
    const extendedFingerCount = extensions.filter((extension) => extension > 0.36).length;
    const thumbIndexDistance = distance2D(landmarks[4], landmarks[8]);
    const thumbReach =
      distance3D(landmarks[4], landmarks[17]) /
      Math.max(0.01, distance3D(landmarks[2], landmarks[17]));
    const thumbExtended = thumbReach > 1.04 && thumbIndexDistance / palmSize > 0.5;
    const fingerCount =
      extendedFingerCount === 4 && thumbExtended ? 5 : extendedFingerCount;
    const palmWidth2D = Math.max(0.028, distance2D(wrist, middleMcp));
    const pinchRatio = thumbIndexDistance / palmWidth2D;
    const pinchLinear = clamp((pinchRatio - 0.16) / 0.98, 0, 1);
    const pinchOpenness = clamp((smootherstep01(pinchLinear) - 0.025) / 0.975, 0, 1);
    const palmPoints = [0, 5, 9, 13, 17];
    const palmCenter = palmPoints.reduce(
      (center, pointIndex) => {
        center.x += landmarks[pointIndex].x / palmPoints.length;
        center.y += landmarks[pointIndex].y / palmPoints.length;
        return center;
      },
      { x: 0, y: 0 },
    );
    const toWorldPoint = (point) => new THREE.Vector3(1 - point.x, 1 - point.y, -point.z);
    const wristWorld = toWorldPoint(landmarks[0]);
    const indexMcpWorld = toWorldPoint(landmarks[5]);
    const pinkyMcpWorld = toWorldPoint(landmarks[17]);
    const middleMcpWorld = toWorldPoint(landmarks[9]);
    const across = indexMcpWorld.clone().sub(pinkyMcpWorld).normalize();
    const along = middleMcpWorld.clone().sub(wristWorld).normalize();
    const normal = new THREE.Vector3().crossVectors(across, along);
    if (normal.lengthSq() < 0.00001) normal.set(0, 0, 1);
    normal.normalize();
    const up = new THREE.Vector3().crossVectors(normal, across).normalize();
    const orientation = new THREE.Quaternion().setFromRotationMatrix(
      new THREE.Matrix4().makeBasis(across, up, normal),
    );
    const openness = clamp(
      fingerExtension * 0.82 + clamp((thumbIndexDistance / palmSize - 0.42) / 0.82, 0, 1) * 0.18,
      0,
      1,
    );
    const averageTipRadius =
      tips.reduce(
        (total, tipIndex) =>
          total + distance3D(landmarks[tipIndex], { x: palmCenter.x, y: palmCenter.y, z: wrist.z }),
        0,
      ) /
      (tips.length * palmSize);
    const foldedFingers = extensions.filter((extension) => extension < 0.22).length;
    const fist =
      fingerExtension < 0.14 &&
      foldedFingers >= 3 &&
      averageTipRadius < 1.02 &&
      thumbIndexDistance / palmSize < 0.78;
    const handedness = result.handedness?.[index]?.[0]?.categoryName || "Unknown";
    const minimumX = Math.min(...landmarks.map((point) => point.x));
    const maximumX = Math.max(...landmarks.map((point) => point.x));
    const minimumY = Math.min(...landmarks.map((point) => point.y));
    const maximumY = Math.max(...landmarks.map((point) => point.y));
    const frameClearance = Math.min(
      minimumX,
      1 - maximumX,
      minimumY,
      1 - maximumY,
    );
    const frameCompleteness = smootherstep01(
      clamp((frameClearance - 0.003) / 0.022, 0, 1),
    );
    const palmPolygon = [0, 5, 9, 13, 17];
    let palmArea = 0;
    for (let pointIndex = 0; pointIndex < palmPolygon.length; pointIndex += 1) {
      const current = landmarks[palmPolygon[pointIndex]];
      const next = landmarks[palmPolygon[(pointIndex + 1) % palmPolygon.length]];
      palmArea += current.x * next.y - next.x * current.y;
    }
    palmArea = Math.abs(palmArea) * 0.5;
    const palmAreaScore = smootherstep01(
      clamp(
        (palmArea / Math.max(0.0001, palmSize * palmSize) - 0.28) / 0.82,
        0,
        1,
      ),
    );
    const fingerChains = [
      [5, 6, 7, 8],
      [9, 10, 11, 12],
      [13, 14, 15, 16],
      [17, 18, 19, 20],
    ];
    const chainLengths = fingerChains.flatMap((chain) =>
      chain.slice(1).map((pointIndex, chainIndex) =>
        distance2D(landmarks[chain[chainIndex]], landmarks[pointIndex]),
      ),
    );
    const shortestChainSegment = Math.min(...chainLengths);
    const longestChainSegment = Math.max(...chainLengths);
    const anatomyScore = clamp(
      palmAreaScore * 0.58 +
        smootherstep01(
          clamp(
            (shortestChainSegment / Math.max(0.001, palmSize) - 0.035) / 0.12,
            0,
            1,
          ),
        ) *
          0.3 +
        smootherstep01(
          clamp(
            (3.1 - longestChainSegment / Math.max(0.001, palmSize)) / 1.4,
            0,
            1,
          ),
        ) *
          0.12,
      0,
      1,
    );
    const declaredConfidenceValues = landmarks
      .map((landmark) => {
        const candidates = [landmark.visibility, landmark.presence].filter(
          (value) => Number.isFinite(value),
        );
        return candidates.length ? Math.max(...candidates) : null;
      })
      .filter((value) => value !== null);
    const confidenceAvailable =
      declaredConfidenceValues.length >= 12 &&
      declaredConfidenceValues.some((value) => value > 0.001);
    const confidenceValues = confidenceAvailable ? declaredConfidenceValues : [];
    const averageLandmarkConfidence = confidenceAvailable
      ? confidenceValues.reduce((total, value) => total + value, 0) /
        confidenceValues.length
      : 1;
    const wellObservedLandmarks = confidenceValues.filter((value) => value >= 0.34).length;
    const landmarkConfidenceScore = confidenceAvailable
      ? clamp((averageLandmarkConfidence - 0.2) / 0.62, 0, 1) *
        clamp(wellObservedLandmarks / 18, 0, 1)
      : 1;
    const completeness = confidenceAvailable
      ? clamp(
          frameCompleteness * 0.34 +
            anatomyScore * 0.24 +
            landmarkConfidenceScore * 0.42,
          0,
          1,
        )
      : clamp(frameCompleteness * 0.58 + anatomyScore * 0.42, 0, 1);
    const frameComplete = frameClearance >= -0.008;
    const anatomyComplete = palmAreaScore > 0.08 && shortestChainSegment > palmSize * 0.012;
    const confidenceComplete =
      !confidenceAvailable || averageLandmarkConfidence > 0.1;
    const gestureEligible = frameComplete && confidenceComplete;

    return {
      landmarks,
      x: 1 - palmCenter.x,
      y: palmCenter.y,
      openness,
      pinchOpenness,
      pinchRatio,
      fist,
      extensions,
      extendedFingerCount,
      fingerCount,
      thumbExtended,
      orientation,
      handedness,
      screenX: 1 - palmCenter.x,
      palmScale: apparentPalmSize,
      completeness,
      frameClearance,
      landmarkConfidence: averageLandmarkConfidence,
      gestureEligible,
    };
  }

  drawLandmarks(hands) {
    this.resizeLandmarkCanvas();
    const ctx = this.landmarkContext;
    const width = this.landmarkCanvas.width;
    const height = this.landmarkCanvas.height;
    ctx.clearRect(0, 0, width, height);
    if (this.faceCount > 1 && this.primaryFace) {
      const left = this.primaryFace.left * width;
      const right = this.primaryFace.right * width;
      const top = this.primaryFace.top * height;
      const bottom = this.primaryFace.bottom * height;
      const corner = Math.max(5, width * 0.022);
      ctx.strokeStyle = "rgba(124, 224, 192, 0.7)";
      ctx.lineWidth = Math.max(1, width * 0.004);
      ctx.beginPath();
      ctx.moveTo(left, top + corner);
      ctx.lineTo(left, top);
      ctx.lineTo(left + corner, top);
      ctx.moveTo(right - corner, top);
      ctx.lineTo(right, top);
      ctx.lineTo(right, top + corner);
      ctx.moveTo(left, bottom - corner);
      ctx.lineTo(left, bottom);
      ctx.lineTo(left + corner, bottom);
      ctx.moveTo(right - corner, bottom);
      ctx.lineTo(right, bottom);
      ctx.lineTo(right, bottom - corner);
      ctx.stroke();
    }
    if (!hands.length) return;
    const sorted = [...hands].sort((a, b) => a.screenX - b.screenX);
    const connections = HandLandmarker.HAND_CONNECTIONS;
    sorted.forEach((hand, handIndex) => {
      const accent = sorted.length > 1 && handIndex === 0 ? "#7ce0c0" : "#ff9d66";
      const gestureEligible = hand.gestureEligible !== false;
      ctx.lineWidth = Math.max(1, width * 0.005);
      ctx.strokeStyle = gestureEligible
        ? "rgba(255, 169, 112, 0.45)"
        : "rgba(188, 180, 173, 0.2)";
      ctx.beginPath();
      for (const connection of connections) {
        const from = hand.landmarks[connection.start];
        const to = hand.landmarks[connection.end];
        ctx.moveTo((1 - from.x) * width, from.y * height);
        ctx.lineTo((1 - to.x) * width, to.y * height);
      }
      ctx.stroke();

      for (let i = 0; i < hand.landmarks.length; i += 1) {
        const point = hand.landmarks[i];
        const x = (1 - point.x) * width;
        const y = point.y * height;
        ctx.beginPath();
        ctx.arc(x, y, Math.max(1.3, width * 0.0065), 0, Math.PI * 2);
        ctx.fillStyle = gestureEligible
          ? i === 4 || i === 8
            ? accent
            : "rgba(255, 226, 201, 0.7)"
          : "rgba(188, 180, 173, 0.3)";
        ctx.fill();
      }
    });
  }

  findCountingHand(hands) {
    if (!hands.length) return null;
    const rightHands = hands.filter((hand) => hand.handedness === "Right");
    if (rightHands.length) {
      return rightHands.sort((a, b) => b.fingerCount - a.fingerCount)[0];
    }
    if (hands.length === 1) return hands[0];
    // In the mirrored selfie preview, the user's right hand is the left-most hand.
    return [...hands].sort((a, b) => a.screenX - b.screenX)[0];
  }

  updateDigitGesture(recentHands, now) {
    if (this.stage !== "active") return;
    const countingHand = this.findCountingHand(recentHands);
    const rawCount = countingHand?.fingerCount || 0;
    const digitShapeReady =
      rawCount === 3
        ? isThreeFingerDigitHand(countingHand)
        : rawCount !== 1 || isSingleFingerDigitHand(countingHand);
    const candidate =
      rawCount >= 1 && rawCount <= 3 && digitShapeReady ? rawCount : 0;
    if (candidate !== this.digitCandidate) {
      this.digitCandidate = candidate;
      this.digitCandidateSince = now;
    }
    if (!candidate) {
      if (
        this.digitCount &&
        now - this.digitCandidateSince > 210 &&
        now - this.digitLastChangeAt > 260
      ) {
        this.setDigitTarget(0);
      }
      return;
    }
    const transitionReady =
      now - this.digitLastChangeAt > 260 || this.digitTransition > 0.72;
    if (
      candidate !== this.digitCount &&
      now - this.digitCandidateSince > 115 &&
      transitionReady
    ) {
      this.setDigitTarget(candidate);
    }
  }

  updateOrbGesture(recentHands) {
    if (
      this.preset !== "cluster" ||
      recentHands.length < 2 ||
      this.cloudGesture ||
      this.cloudGestureCandidate === true
    ) {
      this.orbGesture = false;
      this.orbGestureCandidate = null;
      this.orbPalmBaseline = 0;
      this.orbHandScaleTarget = 1;
      return;
    }
    const pair = [...recentHands].sort((a, b) => a.screenX - b.screenX);
    const first = pair[0];
    const second = pair[pair.length - 1];
    const dx = Math.abs(first.x - second.x);
    const dy = Math.abs(first.y - second.y);
    const pairSpan = Math.hypot(dx, dy);
    const bothReady =
      first.openness > 0.075 &&
      second.openness > 0.075 &&
      !first.fist &&
      !second.fist &&
      pairSpan < 0.62;
    this.orbCenterScreen.set((first.x + second.x) * 0.5, (first.y + second.y) * 0.5);
    const now = performance.now();
    const requestGesture = (desired, hold = 68) => {
      if (desired === this.orbGesture) {
        this.orbGestureCandidate = null;
        return;
      }
      if (this.orbGestureCandidate !== desired) {
        this.orbGestureCandidate = desired;
        this.orbGestureCandidateSince = now;
        return;
      }
      if (now - this.orbGestureCandidateSince >= hold) {
        this.orbGesture = desired;
        this.orbGestureCandidate = null;
      }
    };

    if (!bothReady) {
      this.orbPalmBaseline = 0;
      this.orbHandScaleTarget = 1;
      requestGesture(false, 90);
      return;
    }
    const averagePalmScale =
      ((first.palmScale || 0) + (second.palmScale || 0)) * 0.5;
    if (this.orbPalmBaseline <= 0) {
      this.orbPalmBaseline = Math.max(0.025, averagePalmScale);
    }
    this.orbHandScaleTarget = mapPalmProximityScale(
      averagePalmScale,
      this.orbPalmBaseline,
    );
    const verticalThreshold = this.orbGesture ? 0.04 : 0.05;
    const verticalRatio = this.orbGesture ? 0.72 : 0.88;
    const clearlyVertical =
      dy > verticalThreshold && dy > dx * verticalRatio;
    const clearlyHorizontal = dx > 0.086 && dx > dy * 1.03;
    if (clearlyVertical) requestGesture(true);
    else if (clearlyHorizontal) {
      requestGesture(false);
      this.orbPalmBaseline = 0;
      this.orbHandScaleTarget = 1;
    } else this.orbGestureCandidate = null;
    const pairSpanProgress = smootherstep01(
      clamp((pairSpan - 0.07) / 0.28, 0, 1),
    );
    this.orbRadiusTarget = lerp(1.15, 2.35, pairSpanProgress);
  }

  updateCloudGesture(recentHands) {
    if (this.preset !== "cluster" || this.stage !== "active") {
      this.cloudGesture = false;
      this.cloudGestureCandidate = null;
      this.cloudGuideActive = false;
      this.cloudHandBaseline = 0;
      this.cloudSizeScaleTarget = 1;
      return;
    }
    const multipleOpenPalms =
      recentHands.length >= 2 && recentHands.every(isFiveFingerOpen);
    const cloudHand =
      recentHands.length === 1 && isFiveFingerOpen(recentHands[0])
        ? recentHands[0]
        : null;
    const ready = Boolean(cloudHand);
    const now = performance.now();
    if (multipleOpenPalms) {
      this.cloudGesture = false;
      this.cloudGestureCandidate = null;
      this.cloudGuideActive = false;
      this.cloudHandBaseline = 0;
      this.cloudSizeScaleTarget = 1;
      return;
    }
    if (ready) {
      this.cloudGestureLastReadyAt = now;
      this.cloudCenterScreen.set(cloudHand.x, cloudHand.y);
      this.cloudGuideActive = true;
      if (this.cloudHandBaseline <= 0) {
        this.cloudHandBaseline = Math.max(0.025, cloudHand.palmScale || 0);
      }
      this.cloudSizeScaleTarget = mapPalmProximityScale(
        cloudHand.palmScale,
        this.cloudHandBaseline,
      );
    } else {
      this.cloudGuideActive = false;
      this.cloudSizeScaleTarget = 1;
    }

    if (!ready) {
      if (this.cloudGesture && now - this.cloudGestureLastReadyAt >= 145) {
        this.cloudGesture = false;
      }
      if (!this.cloudGesture) {
        this.cloudHandBaseline = 0;
      }
      this.cloudGestureCandidate = null;
      return;
    }
    if (this.cloudGesture) return;
    if (this.cloudGestureCandidate !== true) {
      this.cloudGestureCandidate = true;
      this.cloudGestureCandidateSince = now;
      return;
    }
    if (now - this.cloudGestureCandidateSince >= 85) {
      this.cloudGesture = true;
      this.cloudGestureCandidate = null;
    }
  }

  updateGestureState(delta, now) {
    const trackedHands = now - this.lastDetectionAt < 220 ? this.hands : [];
    const eligibleHands = this.occludedHandGateEnabled
      ? trackedHands.filter((hand) => hand.gestureEligible)
      : trackedHands;
    const bestCompleteness = trackedHands.reduce(
      (best, hand) => Math.max(best, hand.completeness || 0),
      0,
    );
    const fallbackHands = trackedHands.filter(
      (hand) => (hand.completeness || 0) >= Math.max(0.18, bestCompleteness - 0.14),
    );
    const gestureHands = eligibleHands.length
      ? eligibleHands
      : fallbackHands;
    const ignoredHands = trackedHands.filter((hand) => !gestureHands.includes(hand));
    const handCount = gestureHands.length;
    const sorted = [...gestureHands].sort((a, b) => a.screenX - b.screenX);
    const ignoredHandLabel = ignoredHands
      .map((hand) => hand.handedness === "Right" ? "右手" : hand.handedness === "Left" ? "左手" : "一侧手")
      .join("、");
    this.handCountOutput.textContent = ignoredHands.length
      ? `${handCount} 有效 / ${trackedHands.length} 识别 · ${this.poseCount} PEOPLE`
      : `${handCount} / 2 · ${this.poseCount} PEOPLE`;

    if (this.stage !== "active") {
      this.autoRotateTarget = false;
      this.targetLeafMotionSpeed = 1;
      this.targetParticleMotionSpeed = 1;
      this.resetCooldown = Math.max(0, this.resetCooldown - delta);
      if (this.cameraReady && this.visionReady) {
        const bothHandsFullyOpen =
          gestureHands.length === 2 && gestureHands.every(isFiveFingerOpen);
        const targetState = this.poseReady
          ? this.evaluatePrimaryPerson(now)
          : {
              ready: gestureHands.length === 2,
              reason:
                gestureHands.length === 2
                  ? "手势模式已就绪"
                  : "请同时伸出双手，五指完全张开",
            };
        const activationKey = this.poseReady
          ? this.primaryPose?.slot
          : "hand-only";
        this.activationOpenHandGrace = bothHandsFullyOpen
          ? 0.26
          : Math.max(0, this.activationOpenHandGrace - delta);
        if (targetState.ready && this.activationPoseSlot !== activationKey) {
          this.activationHold = 0;
          this.activationPoseSlot = activationKey;
        } else if (!targetState.ready) {
          this.activationPoseSlot = null;
        }
        const canActivate =
          targetState.ready &&
          (bothHandsFullyOpen || this.activationOpenHandGrace > 0) &&
          this.resetCooldown <= 0;
        const bridgingDetectionGap =
          targetState.ready && !bothHandsFullyOpen && this.activationOpenHandGrace > 0;
        this.activationHold = clamp(
          this.activationHold +
            delta * (canActivate ? 1 : bridgingDetectionGap ? -0.25 : -2.4),
          0,
          ACTIVATION_DURATION,
        );
        const progress = this.activationHold / ACTIVATION_DURATION;
        this.scanProgressBar.style.transform = `scaleX(${progress})`;
        this.scanState.classList.add("is-visible");
        this.statusTextOutput.textContent = this.poseReady
          ? "等待启动手势"
          : "手势交互已连接";
        if (progress > 0.02) {
          this.scanText.textContent =
            progress > 0.62
              ? this.poseReady
                ? "中央人物与双手五指已确认，正在唤醒光叶"
                : "双手五指已确认，正在唤醒光叶"
              : "启动手势确认中，请保持双手张开";
          this.scanState.classList.toggle("is-ready", canActivate && progress > 0.45);
        } else if (!targetState.ready) {
          this.scanText.textContent = targetState.reason;
          this.scanState.classList.remove("is-ready");
        } else if (ignoredHands.length) {
          this.scanText.textContent = `${ignoredHandLabel}未完整可见，暂不参与启动手势`;
          this.scanState.classList.remove("is-ready");
        } else if (handCount < 2) {
          this.scanText.textContent = "中央人物已锁定，请同时伸出双手";
          this.scanState.classList.remove("is-ready");
        } else if (!bothHandsFullyOpen) {
          this.scanText.textContent = "请让双手五指全部伸直并完全张开";
          this.scanState.classList.remove("is-ready");
        } else {
          this.scanText.textContent = "保持中央占位，停留片刻即可启动";
          this.scanState.classList.remove("is-ready");
        }
        this.cameraHintOutput.textContent =
          !targetState.ready
            ? targetState.reason
            : ignoredHands.length
              ? `${ignoredHandLabel}被遮挡 · 已暂时忽略`
            : bothHandsFullyOpen
              ? this.poseReady
                ? `${this.poseCount} 人追踪 · 启动手势确认中`
                : "双手已识别 · 启动手势确认中"
              : this.poseReady
                ? "中央人物已锁定 · 请张开双手五指"
                : "请张开双手五指";
        if (progress >= 1) this.enterActive();
      }
      return;
    }

    if (gestureHands.length) this.lastHandSeen = now;
    this.rotationTargetQuaternion.copy(this.idleRotationQuaternion);
    this.targetLeafMotionSpeed = 1;
    this.targetParticleMotionSpeed = 1;
    this.updateDigitGesture(gestureHands, now);
    this.updateCloudGesture(gestureHands);
    this.updateOrbGesture(gestureHands);
    const autoRotateThreshold = this.autoRotateTarget ? 0.2 : 0.31;
    this.autoRotateTarget =
      gestureHands.length >= 2 &&
      gestureHands.every((hand) => hand.openness > autoRotateThreshold);

    if (gestureHands.length >= 2) {
      const scaleHand = sorted[0];
      const handDistance = distance2D(sorted[0], sorted[sorted.length - 1]);
      const gesture = smootherstep01(scaleHand.pinchOpenness);
      const minimumScale =
        this.preset === "single" ? this.singleMinModelScale : this.minModelScale;
      this.targetScale = lerp(minimumScale, this.maxModelScale, gesture);
      this.targetSpread = 0.012;
      if (this.autoRotateTarget) {
        const distanceProgress = smootherstep01(clamp((handDistance - 0.12) / 0.58, 0, 1));
        if (this.preset === "single") {
          this.targetParticleMotionSpeed = lerp(1, 7, distanceProgress);
        } else if (this.orbGesture) {
          this.targetLeafMotionSpeed = 0.82;
        } else {
          this.targetLeafMotionSpeed = lerp(1, 10, distanceProgress);
        }
      }
      if (this.preset === "cluster") {
        if (this.cloudGesture) {
          this.statusTextOutput.textContent = "单手张掌 · 叶云随身";
          this.cameraHintOutput.textContent =
            "移动手掌牵引叶云 · 远近控制大小 · 松指散回秋林";
        } else if (this.orbGesture) {
          this.statusTextOutput.textContent = "双手纵向 · 神火叶团";
          this.cameraHintOutput.textContent =
            "上下抱球聚叶 · 手距与远近控制大小 · 横向展开散落";
        } else if (this.autoRotateTarget) {
          this.statusTextOutput.textContent = "双手横向 · 秋叶散落";
          this.cameraHintOutput.textContent = "横向拉开，整片叶场向右流动加快";
        } else {
          this.statusTextOutput.textContent = "层林尽染 · 调整纵深";
          this.cameraHintOutput.textContent = "单手张掌成云 · 双手张开叶流 · 上下抱球聚叶";
        }
      } else if (this.digitCount > 0) {
        this.statusTextOutput.textContent =
          `右手 ${this.digitCount} 指 · 粒子聚成数字`;
        this.cameraHintOutput.textContent =
          `数字 ${this.digitCount} · 左手捏合可调整纵深`;
      } else if (this.autoRotateTarget) {
        this.statusTextOutput.textContent = "双手张开 · 粒子随间距加速";
        this.cameraHintOutput.textContent = "拉开双手，粒子移动逐渐加快";
      } else {
        const rotationHand = sorted[sorted.length - 1];
        if (!this.digitCount) this.applyHandOrientation(rotationHand);
        this.statusTextOutput.textContent = "左手捏合 · 右手翻掌";
        this.cameraHintOutput.textContent = "右手伸指 1–3 · 粒子飞舞重构数字";
      }
    } else if (gestureHands.length === 1) {
      const hand = gestureHands[0];
      const gesture = smootherstep01(hand.pinchOpenness);
      const minimumScale =
        this.preset === "single" ? this.singleMinModelScale : this.minModelScale;
      this.targetScale = lerp(minimumScale, this.maxModelScale, gesture);
      this.targetSpread = 0.012;
      if (!this.digitCount) this.applyHandOrientation(hand);
      if (this.digitCount > 0 && this.preset === "single") {
        this.statusTextOutput.textContent =
          `右手 ${this.digitCount} 指 · 粒子聚成数字`;
        this.cameraHintOutput.textContent =
          `数字 ${this.digitCount} · 拇指与食指捏合调整纵深`;
      } else {
        if (this.preset === "cluster" && this.cloudGesture) {
          this.statusTextOutput.textContent = "单手张掌 · 叶云随身";
          this.cameraHintOutput.textContent =
            "移动手掌牵引叶云 · 远近控制大小 · 松指散回秋林";
        } else {
          this.statusTextOutput.textContent = "单手模式 · 纵深缩放与移动";
          this.cameraHintOutput.textContent =
            "右手伸指 1–3 聚字 · 捏合调整纵深";
        }
      }
      if (ignoredHands.length) {
        this.cameraHintOutput.textContent =
          `${ignoredHandLabel}未完整可见 · 已忽略 · 剩余单手继续控制`;
      }
    } else if (now - this.lastHandSeen > 480) {
      this.targetScale = 0.9 + Math.sin(this.frameTime * 0.55) * 0.016;
      this.targetSpread = 0.012;
      this.statusTextOutput.textContent = "寻找双手";
      this.cameraHintOutput.textContent = "将双手放回镜头";
    }

    const fistTriggered =
      gestureHands.length >= 2 &&
      Boolean(sorted[0]?.fist) &&
      Boolean(sorted[sorted.length - 1]?.fist);
    this.fistHold = clamp(this.fistHold + delta * (fistTriggered ? 1 : -3), 0, 0.23);
    if (this.fistHold >= 0.22) this.resetToStandby("双手握拳识别");
  }

  applyHandOrientation(hand) {
    const yaw = (hand.x - 0.5) * 0.52;
    const pitch = (0.5 - hand.y) * 0.32;
    this.positionTiltQuaternion.setFromEuler(
      new THREE.Euler(pitch, yaw, 0, "YXZ"),
    );
    this.rotationTargetQuaternion
      .copy(this.positionTiltQuaternion)
      .multiply(hand.orientation);
  }

  animate(timestamp) {
    requestAnimationFrame(this.animate);
    if (document.hidden) return;
    const previousRenderTimestamp = this.lastRenderTimestamp || timestamp - 1000 / 60;
    this.lastRenderTimestamp = timestamp;
    const elapsed = Math.min(0.05, (timestamp - previousRenderTimestamp) / 1000);
    this.renderAccumulator = Math.min(
      1.5,
      this.renderAccumulator + elapsed * this.renderFpsTarget,
    );
    if (this.renderAccumulator < 1) return;
    this.renderAccumulator -= 1;
    const delta = Math.min(0.05, (timestamp - this.lastFrameTime) / 1000 || 0.016);
    this.lastFrameTime = timestamp;
    this.frameTime += delta;
    this.leafFallTime = this.frameTime;

    this.detectHands(timestamp);
    this.updateGestureState(delta, performance.now());
    this.poeticText.update(delta);
    const livePoses =
      this.cameraReady &&
      this.visionReady &&
      performance.now() - this.lastPoseSeenAt < 420
        ? this.poses
        : null;
    this.personParticles.setVideoSize(this.video.videoWidth, this.video.videoHeight);
    this.personParticles.render(
      this.frameTime,
      livePoses,
      this.primaryPose?.slot ?? 0,
      delta,
      this.stage === "active" ? 0 : clamp(this.activationHold / ACTIVATION_DURATION, 0, 1),
    );
    this.updatePerformanceMode(performance.now());

    if (!this.webglAvailable) return;

    this.particleUniforms.uTime.value = this.frameTime;
    this.particleMotionSpeed = damp(
      this.particleMotionSpeed,
      this.targetParticleMotionSpeed,
      3.6,
      delta,
    );
    this.particleMotionTime += delta * this.particleMotionSpeed;
    this.particleUniforms.uParticleTime.value = this.particleMotionTime;
    this.leafMotionSpeed = damp(
      this.leafMotionSpeed,
      this.targetLeafMotionSpeed,
      3.8,
      delta,
    );
    this.leafMotionTime += delta * this.leafMotionSpeed;
    this.ambientUniforms.uTime.value = this.frameTime;
    this.presetMix = damp(this.presetMix, this.presetTarget, 3.2, delta);
    this.particleUniforms.uPresetMix.value = this.presetMix;
    const digitActive =
      this.stage === "active" && this.presetTarget < 0.5 && this.digitCount > 0;
    this.digitMix = damp(this.digitMix, digitActive ? 1 : 0, digitActive ? 8.5 : 7.2, delta);
    if (digitActive && this.digitTransition < 1) {
      this.digitTransition = clamp(this.digitTransition + delta * 2.35, 0, 1);
    }
    this.particleUniforms.uDigitMix.value = this.digitMix;
    this.particleUniforms.uDigitTransition.value = this.digitTransition;
    this.spread = damp(this.spread, this.targetSpread, 4.2, delta);
    this.particleUniforms.uSpread.value = this.spread;
    const scaleLambda = this.targetScale > this.modelScale ? 6.1 : 8.4;
    this.modelScale = damp(this.modelScale, this.targetScale, scaleLambda, delta);
    const minimumScale =
      this.preset === "single" ? this.singleMinModelScale : this.minModelScale;
    const scaleProgress = clamp(
      (this.modelScale - minimumScale) / (this.maxModelScale - minimumScale),
      0,
      1,
    );
    this.scaleOpen = smootherstep01(scaleProgress);
    this.particleUniforms.uScale.value = 1;
    this.particleUniforms.uScaleOpen.value = this.scaleOpen;

    const active = this.stage === "active";
    this.particleUniforms.uMorph.value = damp(
      this.particleUniforms.uMorph.value,
      active ? 1 : 0,
      active ? 2.25 : 8.5,
      delta,
    );
    this.particleUniforms.uOpacity.value = damp(
      this.particleUniforms.uOpacity.value,
      active ? 1 : 0,
      active ? 1.8 : 10,
      delta,
    );
    this.points.visible = this.presetMix < 0.97 && this.particleUniforms.uOpacity.value > 0.005;
    this.updateLeafCluster(delta);

    const clusterWeight = THREE.MathUtils.smoothstep(this.presetMix, 0.3, 0.94);
    const singleWeight = 1 - clusterWeight;
    if (active) {
      const manualWeight = 1 - this.autoRotateBlend;
      if (manualWeight > 0.001 && singleWeight > 0.001) {
        this.modelGroup.quaternion.slerp(
          this.rotationTargetQuaternion,
          (1 - Math.exp(-3.2 * delta)) * manualWeight * singleWeight,
        );
      }
      this.modelGroup.rotateY(delta * 0.68 * this.autoRotateBlend * singleWeight);
      this.modelGroup.quaternion.slerp(
        this.clusterFieldQuaternion,
        (1 - Math.exp(-4.5 * delta)) * clusterWeight,
      );
      this.modelGroup.position.y = damp(
        this.modelGroup.position.y,
        Math.sin(this.frameTime * 0.65) * 0.06,
        1.4,
        delta,
      );
      this.modelGroup.position.z = damp(
        this.modelGroup.position.z,
        (this.modelScale - 0.9) * 18,
        7.5,
        delta,
      );
    } else {
      this.modelGroup.quaternion.slerp(
        this.idleRotationQuaternion,
        1 - Math.exp(-0.9 * delta),
      );
      this.modelGroup.position.z = damp(this.modelGroup.position.z, 0, 8, delta);
    }
    this.autoRotateBlend = damp(
      this.autoRotateBlend,
      this.autoRotateTarget ? 1 : 0,
      this.autoRotateTarget ? 4.8 : 7.2,
      delta,
    );

    this.currentEuler.setFromQuaternion(this.modelGroup.quaternion, "YXZ");
    this.particleUniforms.uHueShift.value =
      this.currentEuler.y * 0.07 + this.currentEuler.x * 0.035 + this.currentEuler.z * 0.018;
    if (this.clusterUniforms) {
      this.clusterUniforms.uHueShift.value = this.particleUniforms.uHueShift.value;
      if (this.cloudTrailUniforms) {
        this.cloudTrailUniforms.uHueShift.value = this.particleUniforms.uHueShift.value;
      }
    }
    if (this.haloUniforms) {
      this.haloUniforms.uTime.value = this.frameTime;
      this.haloUniforms.uMotionTime.value = this.particleMotionTime;
      this.haloUniforms.uOpacity.value =
        this.particleUniforms.uOpacity.value *
        (1 - THREE.MathUtils.smoothstep(this.presetMix, 0.2, 0.72)) *
        (1 - this.digitMix);
      this.haloUniforms.uScale.value = 1;
      this.haloUniforms.uScaleOpen.value = this.scaleOpen;
      this.haloUniforms.uHueShift.value = this.particleUniforms.uHueShift.value;
    }
    this.ambientUniforms.uPointer.value.set(this.pointer.x * 0.44, this.pointer.y * 0.32);
    this.renderer.render(this.scene, this.camera);
  }
}

new MapleExperience();
