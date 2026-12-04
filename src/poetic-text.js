const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const lerp = (from, to, amount) => from + (to - from) * amount;
const smootherstep = (value) => {
  const x = clamp(value, 0, 1);
  return x * x * (3 - 2 * x);
};

const FEATURED_QUOTE = "枫叶红时，总多离别";

const QUOTES = [
  "相遇是风里的回声",
  "离别不是终点",
  "一眼惊鸿，半生风雪",
  "再见是为了重逢",
  "山水一程，三生有幸",
  "此去经年，良辰好景",
  "世界很大，相逢很轻",
  "我们在人群里失散",
  "又在秋风中相遇",
  "聚散有时，来日方长",
  "所有告别都藏着回望",
  "风起时想起你",
  "人海茫茫，幸得相逢",
  "擦肩也是一种缘分",
  "留步的人，听见了风",
  "此去山高水长",
  "愿每一次离别都有归期",
];

const GREETINGS = [
  "你好",
  "HELLO",
  "你好呀",
  "嗨",
  "遇见你真好",
  "很高兴遇见你",
  "HELLO AGAIN",
];

const randomBetween = (min, max) => min + Math.random() * (max - min);
const pick = (items) => items[Math.floor(Math.random() * items.length)];

export class PoeticParticleFlow {
  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.width = 1;
    this.height = 1;
    this.dpr = 1;
    this.active = true;
    this.entities = [];
    this.trailParticles = [];
    this.glyphCache = new Map();
    this.maskCanvas = document.createElement("canvas");
    this.maskContext = this.maskCanvas.getContext("2d", { willReadFrequently: true });
    this.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.mobile = window.matchMedia("(max-width: 820px)").matches;
    this.maxTrailParticles = this.mobile ? 150 : 240;
    this.desiredEntities = this.mobile ? 7 : 10;
    this.fontSize = this.mobile ? 17 : 21;
    this.referenceViewportArea = 0;
    this.viewportScale = 1;
    this.viewportScaleTarget = 1;
    this.resize();
    for (let index = 0; index < this.desiredEntities; index += 1) {
      this.entities.push(this.makeEntity(index < this.desiredEntities - 2));
      const entity = this.entities[this.entities.length - 1];
      entity.age = Math.random() * entity.life * 0.62;
    }
  }

  resize() {
    this.width = Math.max(1, window.innerWidth);
    this.height = Math.max(1, window.innerHeight);
    const viewportArea = this.width * this.height;
    if (!this.referenceViewportArea) this.referenceViewportArea = viewportArea;
    this.viewportScaleTarget = clamp(
      Math.sqrt(viewportArea / this.referenceViewportArea),
      0.92,
      1.5,
    );
    this.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.context.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  setActive(active) {
    this.active = active;
    this.canvas.classList.toggle("is-paused", !active);
    if (!active) this.trailParticles = [];
  }

  buildGlyph(character) {
    if (this.glyphCache.has(character)) return this.glyphCache.get(character);
    const size = Math.round(this.fontSize * 1.62);
    this.maskCanvas.width = size;
    this.maskCanvas.height = size;
    const context = this.maskContext;
    context.clearRect(0, 0, size, size);
    context.fillStyle = "#fff";
    context.font = `600 ${this.fontSize}px "PingFang SC", "Hiragino Sans GB", "Heiti SC", sans-serif`;
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(character, size * 0.5, size * 0.52);
    const pixels = context.getImageData(0, 0, size, size).data;
    const raw = [];
    const alphaAt = (x, y) => {
      if (x < 0 || y < 0 || x >= size || y >= size) return 0;
      return pixels[(y * size + x) * 4 + 3];
    };
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const alpha = alphaAt(x, y);
        if (alpha < 96) continue;
        const edge =
          alphaAt(x - 1, y) < 96 ||
          alphaAt(x + 1, y) < 96 ||
          alphaAt(x, y - 1) < 96 ||
          alphaAt(x, y + 1) < 96;
        raw.push({
          x: x - size * 0.5,
          y: y - size * 0.5,
          edge,
          tone: Math.random(),
          phase: Math.random() * Math.PI * 2,
          dissolveAngle: Math.random() * Math.PI * 2,
          dissolveDistance: randomBetween(7, 30),
          dissolveDelay: Math.random() * 0.46,
        });
      }
    }
    const targetCount = Math.min(this.mobile ? 150 : 210, raw.length);
    const points = [];
    for (let index = 0; index < targetCount; index += 1) {
      points.push(raw[Math.floor((index / targetCount) * raw.length)]);
    }
    this.glyphCache.set(character, points);
    return points;
  }

  buildQuote(quote) {
    const characters = [...quote.replace(/[，。,.!?！？\s]/g, "")];
    const stepY = this.fontSize * 1.18;
    const points = [];
    characters.forEach((character, index) => {
      const glyph = this.buildGlyph(character);
      const offsetY = index * stepY;
      glyph.forEach((point) => {
        points.push({
          x: point.x,
          y: point.y + offsetY,
          edge: point.edge,
          tone: point.tone,
          phase: point.phase,
          dissolveAngle: point.dissolveAngle,
          dissolveDistance: point.dissolveDistance,
          dissolveDelay: point.dissolveDelay,
        });
      });
    });
    return {
      points,
      height: Math.max(stepY, characters.length * stepY),
    };
  }

  findSpawnX(direction) {
    const clearance = this.mobile ? 48 : 64;
    const inset = this.mobile ? 22 : 34;
    let bestX = randomBetween(inset, Math.max(inset, this.width - inset));
    let bestDistance = -1;
    for (let attempt = 0; attempt < 14; attempt += 1) {
      let candidate = randomBetween(inset, Math.max(inset, this.width - inset));
      const centreLeft = this.width * 0.42;
      const centreRight = this.width * 0.58;
      if (candidate > centreLeft && candidate < centreRight) {
        candidate =
          Math.random() < 0.5
            ? centreLeft - clearance
            : centreRight + clearance;
        candidate = clamp(candidate, inset, this.width - inset);
      }
      const distance = this.entities.reduce(
        (nearest, entity) => Math.min(nearest, Math.abs(entity.x - candidate)),
        Number.POSITIVE_INFINITY,
      );
      if (distance >= clearance) return candidate;
      if (distance > bestDistance) {
        bestDistance = distance;
        bestX = candidate;
      }
    }
    return bestX;
  }

  chooseQuote() {
    const featuredCount = this.entities.filter(
      (entity) => entity.quote === FEATURED_QUOTE,
    ).length;
    const targetFeaturedCount = this.entities.length < 2 ? 2 : 1;
    if (
      featuredCount < targetFeaturedCount ||
      (featuredCount < 2 && Math.random() < 0.35)
    ) {
      return FEATURED_QUOTE;
    }
    const hasGreeting = this.entities.some((entity) => entity.greeting);
    if (!hasGreeting || Math.random() < 0.24) {
      return pick(GREETINGS);
    }
    return pick(QUOTES);
  }

  makeEntity(startInside = false) {
    const quote = this.chooseQuote();
    const featured = quote === FEATURED_QUOTE;
    const greeting = GREETINGS.includes(quote);
    const shouldStartInside = startInside || featured;
    const mask = this.buildQuote(quote);
    const direction = Math.random() < 0.5 ? -1 : 1;
    const life = featured ? randomBetween(11, 17) : randomBetween(8.5, 15);
    const dissolveDuration = featured
      ? randomBetween(4.8, 5.8)
      : randomBetween(4, 5.2);
    const maxAlpha = featured
      ? randomBetween(0.3, 0.4)
      : randomBetween(0.22, 0.32);
    const sizeBand = Math.random();
    const baseScale = this.mobile
      ? sizeBand < 0.34
        ? randomBetween(0.72, 0.9)
        : sizeBand < 0.76
          ? randomBetween(0.96, 1.14)
          : randomBetween(1.22, 1.36)
      : sizeBand < 0.3
        ? randomBetween(0.7, 0.88)
        : sizeBand < 0.72
          ? randomBetween(0.96, 1.18)
          : randomBetween(1.28, 1.46);
    const scale = baseScale * this.viewportScale;
    const minX = 24;
    const maxX = Math.max(minX, this.width - 24);
    const featuredOnLeft = Math.random() < 0.5;
    const startX = shouldStartInside
      ? featured
        ? featuredOnLeft
          ? randomBetween(this.width * 0.16, this.width * 0.34)
          : randomBetween(this.width * 0.66, this.width * 0.84)
        : this.findSpawnX(direction)
      : direction > 0
        ? -34
        : this.width + 34;
    const maxY = Math.max(30, this.height - mask.height * scale - 26);
    const featuredYMin = Math.min(42, maxY);
    const featuredYMax = Math.max(
      featuredYMin,
      Math.min(maxY, this.height * 0.54),
    );
    return {
      quote,
      featured,
      greeting,
      mask,
      scale,
      baseScale,
      direction,
      speed:
        randomBetween(18, 36) * (this.reducedMotion ? 0.24 : 1) * (this.mobile ? 0.8 : 1),
      x: clamp(startX, -40, this.width + 40),
      y: featured
        ? randomBetween(featuredYMin, featuredYMax)
        : randomBetween(Math.min(42, maxY), Math.max(42, maxY)),
      driftY: randomBetween(-2.2, 2.2),
      wavelength: randomBetween(28, 60),
      phase: Math.random() * Math.PI * 2,
      age: 0,
      life,
      dissolveDuration,
      maxAlpha,
      insideStart: shouldStartInside,
      xMin: minX,
      xMax: maxX,
      trailAccumulator: Math.random(),
      trailCursor: Math.floor(Math.random() * mask.points.length),
    };
  }

  emitTrailParticles(entity, baseX, baseY, delta) {
    const entityScale = entity.baseScale * this.viewportScale;
    const rate = (entity.featured ? 9 : 6) * (this.reducedMotion ? 0.2 : 1);
    entity.trailAccumulator += delta * rate;
    const count = Math.min(2, Math.floor(entity.trailAccumulator));
    if (!count) return;
    entity.trailAccumulator -= count;

    for (let index = 0; index < count; index += 1) {
      const point =
        entity.mask.points[
          (entity.trailCursor + index * 47) % entity.mask.points.length
        ];
      if (!point) continue;
      const warm = point.tone > 0.72;
      this.trailParticles.push({
        x:
          baseX +
          point.x * entityScale +
          Math.sin(entity.age * 0.88 + point.phase) * 0.32,
        y:
          baseY +
          point.y * entityScale +
          Math.cos(entity.age * 0.68 + point.phase) * 0.28,
        vx:
          -entity.direction * randomBetween(11, 27) +
          randomBetween(-6, 6),
        vy: randomBetween(-10, 14) + entity.driftY * 0.4,
        age: 0,
        life: randomBetween(1.45, 2.8),
        alpha: entity.maxAlpha * randomBetween(0.22, 0.38),
        size: randomBetween(0.45, 1),
        color: warm ? [255, 176, 112] : [255, 222, 191],
      });
    }
    entity.trailCursor = (entity.trailCursor + count * 47) % entity.mask.points.length;
    if (this.trailParticles.length > this.maxTrailParticles) {
      this.trailParticles.splice(
        0,
        this.trailParticles.length - this.maxTrailParticles,
      );
    }
  }

  drawTrailParticles(delta) {
    const context = this.context;
    const remaining = [];
    for (const particle of this.trailParticles) {
      particle.age += delta;
      if (particle.age >= particle.life) continue;
      const damping = Math.exp(-0.72 * delta);
      particle.vx *= damping;
      particle.vy += 2.1 * delta;
      particle.x += particle.vx * delta;
      particle.y += particle.vy * delta;
      const fade = 1 - particle.age / particle.life;
      const alpha = particle.alpha * fade * fade;
      if (
        alpha > 0.002 &&
        particle.x > -12 &&
        particle.x < this.width + 12 &&
        particle.y > -12 &&
        particle.y < this.height + 12
      ) {
        context.fillStyle =
          `rgba(${particle.color[0]}, ${particle.color[1]}, ${particle.color[2]}, ${alpha})`;
        context.fillRect(
          particle.x,
          particle.y,
          particle.size,
          particle.size,
        );
      }
      remaining.push(particle);
    }
    this.trailParticles = remaining;
  }

  drawEntity(entity, delta) {
    entity.age += delta;
    const progress = entity.age / entity.life;
    if (
      progress >= 1 ||
      entity.x < -90 ||
      entity.x > this.width + 90
    ) {
      return false;
    }

    entity.x += entity.direction * entity.speed * delta;
    entity.y += entity.driftY * delta;
    const fadeIn = smootherstep(entity.age / 0.85);
    const dissolveElapsed = entity.age - (entity.life - entity.dissolveDuration);
    const dissolveProgress = clamp(dissolveElapsed / entity.dissolveDuration, 0, 1);
    const centreFade =
      0.82 + Math.sin(entity.age * 0.72 + entity.phase) * 0.05;
    const context = this.context;
    const entityScale = entity.baseScale * this.viewportScale;
    const blockHeight = entity.mask.height * entityScale;
    const baseX =
      entity.x + Math.sin(entity.age * 0.34 + entity.phase) * entity.wavelength * 0.16;
    const baseY = clamp(
      entity.y + Math.cos(entity.age * 0.27 + entity.phase) * 5,
      -blockHeight * 0.2,
      this.height - blockHeight * 0.8,
    );

    for (const point of entity.mask.points) {
      const delayedDissolve = smootherstep(
        clamp(
          (dissolveProgress - point.dissolveDelay) /
            Math.max(0.01, 1 - point.dissolveDelay),
          0,
          1,
        ),
      );
      const alpha =
        entity.maxAlpha *
        fadeIn *
        centreFade *
        (1 - delayedDissolve) *
        (0.72 + point.tone * 0.28);
      if (alpha <= 0.003) continue;
      const scatter =
        delayedDissolve *
        point.dissolveDistance *
        entityScale;
      const x =
        baseX +
        point.x * entityScale +
        Math.sin(entity.age * 0.88 + point.phase) * 0.32 +
        Math.cos(point.dissolveAngle) * scatter;
      const y =
        baseY +
        point.y * entityScale +
        Math.cos(entity.age * 0.68 + point.phase) * 0.28 +
        Math.sin(point.dissolveAngle) * scatter -
        delayedDissolve * 4;
      const warm = point.tone > 0.72;
      const coreColor = warm ? "255, 178, 116" : "255, 226, 198";
      const glowColor = warm ? "255, 126, 74" : "255, 181, 132";
      const size =
        (0.78 + point.tone * 0.62 + (point.edge ? 0.18 : 0)) *
        (entity.featured ? 1.06 : 1);
      const glowSize = size * (1.7 + point.tone * 0.35);
      context.fillStyle = `rgba(${glowColor}, ${alpha * (point.edge ? 0.075 : 0.04)})`;
      context.fillRect(
        x - (glowSize - size) * 0.5,
        y - (glowSize - size) * 0.5,
        glowSize,
        glowSize,
      );
      context.fillStyle = `rgba(${coreColor}, ${alpha})`;
      context.fillRect(x, y, size, size);
      if (point.tone > 0.88) {
        context.fillStyle = `rgba(${coreColor}, ${alpha * 0.28})`;
        context.fillRect(x - 0.45, y - 0.45, size * 1.55, size * 1.55);
      }
    }
    this.emitTrailParticles(entity, baseX, baseY, delta);
    return true;
  }

  update(delta) {
    if (!this.active) return;
    const scaleEase = 1 - Math.exp(-5.5 * delta);
    this.viewportScale = lerp(
      this.viewportScale,
      this.viewportScaleTarget,
      scaleEase,
    );
    const context = this.context;
    context.clearRect(0, 0, this.width, this.height);
    context.globalCompositeOperation = "lighter";
    this.drawTrailParticles(delta);
    this.entities = this.entities.filter((entity) => this.drawEntity(entity, delta));
    while (this.entities.length < this.desiredEntities) {
      const startInside = Math.random() < (this.entities.length ? 0.38 : 0.7);
      this.entities.push(this.makeEntity(startInside));
    }
    context.globalCompositeOperation = "source-over";
  }
}
