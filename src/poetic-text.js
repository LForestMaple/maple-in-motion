const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const lerp = (from, to, amount) => from + (to - from) * amount;
const smootherstep = (value) => {
  const x = clamp(value, 0, 1);
  return x * x * (3 - 2 * x);
};

const FEATURED_QUOTE = "枫叶红时，总多离别";

const WARM_WHISPERS = [
  "离别是今晚的康桥。",
  "山水一程有幸相逢。",
  "海内存知己，天涯若比邻。",
  "今天一切顺利吗？",
  "看完展一起吃饭吧。",
  "再见。",
  "我很想你。",
  "顺顺利利。",
  "期待下次见面。",
];

const QUOTES = [
  ...WARM_WHISPERS,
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
    this.maxTrailParticles = this.mobile ? 220 : 380;
    this.desiredEntities = this.mobile ? 10 : 15;
    this.fontSize = this.mobile ? 18 : 22;
    this.warmWhisperCursor = Math.floor(Math.random() * WARM_WHISPERS.length);
    this.spatialCursor = Math.floor(Math.random() * 12);
    this.resize();
    for (let index = 0; index < this.desiredEntities; index += 1) {
      this.entities.push(
        this.makeEntity(index < Math.ceil(this.desiredEntities * 0.65)),
      );
      const entity = this.entities[this.entities.length - 1];
      entity.age = Math.random() * entity.life * 0.62;
    }
  }

  resize() {
    this.width = Math.max(1, window.innerWidth);
    this.height = Math.max(1, window.innerHeight);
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
    const size = Math.round(this.fontSize * 1.78);
    this.maskCanvas.width = size;
    this.maskCanvas.height = size;
    const context = this.maskContext;
    context.clearRect(0, 0, size, size);
    context.fillStyle = "#fff";
    context.font = `650 ${this.fontSize}px "PingFang SC", "Hiragino Sans GB", "Heiti SC", sans-serif`;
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
    const targetCount = Math.min(this.mobile ? 260 : 340, raw.length);
    const points = [];
    for (let index = 0; index < targetCount; index += 1) {
      points.push(raw[Math.floor((index / targetCount) * raw.length)]);
    }
    this.glyphCache.set(character, points);
    return points;
  }

  buildQuote(quote, pointsPerGlyph = this.mobile ? 150 : 210) {
    const characters = [...quote.replace(/[，。,.!?！？\s]/g, "")];
    const stepY = this.fontSize * 1.18;
    const points = [];
    characters.forEach((character, index) => {
      const glyph = this.buildGlyph(character);
      const offsetY = index * stepY;
      const targetCount = Math.min(pointsPerGlyph, glyph.length);
      for (let pointIndex = 0; pointIndex < targetCount; pointIndex += 1) {
        const point =
          glyph[Math.floor((pointIndex / Math.max(1, targetCount)) * glyph.length)];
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
      }
    });
    return {
      points,
      height: Math.max(stepY, characters.length * stepY),
    };
  }

  getParticleProfile(quote, scale, featured) {
    const characterCount = [
      ...quote.replace(/[，。,.!?！？\s]/g, ""),
    ].length;
    const lengthDensity = clamp(0.7 + characterCount * 0.045, 0.78, 1.14);
    const sizeDensity = clamp(1.14 - (scale - 0.7) * 0.18, 0.92, 1.08);
    const basePoints = this.mobile ? 150 : 210;
    const pointsPerGlyph = Math.round(
      basePoints *
        lengthDensity *
        sizeDensity *
        (featured ? 1.06 : 1),
    );
    const particleRadiusScale = clamp(
      (0.93 + characterCount * 0.009) *
        (0.92 + sizeDensity * 0.12),
      0.92,
      1.08,
    );
    return {
      characterCount,
      pointsPerGlyph,
      particleRadiusScale,
      alphaScale: clamp(0.94 + characterCount * 0.009, 0.96, 1.06),
    };
  }

  findSpawnPosition(mask, scale) {
    const blockHeight = mask.height * scale;
    const maxY = Math.max(30, this.height - blockHeight - 30);
    const columns = this.mobile
      ? [0.12, 0.37, 0.63, 0.88]
      : [0.1, 0.28, 0.5, 0.72, 0.9];
    const bands = this.mobile
      ? [
          [0.06, 0.24],
          [0.37, 0.58],
          [0.66, 0.84],
        ]
      : [
          [0.05, 0.22],
          [0.31, 0.54],
          [0.61, 0.84],
        ];
    const candidates = [];

    for (const column of columns) {
      for (const [minRatio, maxRatio] of bands) {
        const x = clamp(
          column * this.width + randomBetween(-26, 26),
          24,
          this.width - 24,
        );
        const y = clamp(
          randomBetween(minRatio, maxRatio) * maxY,
          18,
          maxY,
        );
        const distance = this.entities.reduce((nearest, entity) => {
          const entityHeight = entity.mask.height * entity.scale;
          const deltaX =
            (x + mask.points[0]?.x * scale - entity.x) / this.width;
          const deltaY =
            (y + blockHeight * 0.5 - (entity.y + entityHeight * 0.5)) /
            this.height;
          return Math.min(nearest, Math.hypot(deltaX, deltaY));
        }, Number.POSITIVE_INFINITY);
        candidates.push({
          x,
          y,
          score: distance + randomBetween(0, 0.055),
        });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    this.spatialCursor += 1;
    return candidates[0];
  }

  findEdgeY(mask, scale) {
    const maxY = Math.max(30, this.height - mask.height * scale - 30);
    const band = this.spatialCursor % 3;
    this.spatialCursor += 1;
    const ranges = [
      [0.06, 0.24],
      [0.34, 0.56],
      [0.63, 0.84],
    ];
    const [minRatio, maxRatio] = ranges[band];
    return clamp(randomBetween(minRatio, maxRatio) * maxY, 18, maxY);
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
    const warmWhisperCount = this.entities.filter((entity) =>
      WARM_WHISPERS.includes(entity.quote),
    ).length;
    const targetWarmWhisperCount = this.mobile ? 2 : 3;
    if (
      warmWhisperCount < targetWarmWhisperCount ||
      Math.random() < 0.2
    ) {
      const quote =
        WARM_WHISPERS[this.warmWhisperCursor % WARM_WHISPERS.length];
      this.warmWhisperCursor += 1;
      return quote;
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
    const characterCount = [
      ...quote.replace(/[，。,.!?！？\s]/g, ""),
    ].length;
    const estimatedHeight = Math.max(
      this.fontSize * 1.18,
      characterCount * this.fontSize * 1.18,
    );
    const direction = Math.random() < 0.5 ? -1 : 1;
    const life = featured ? randomBetween(11, 17) : randomBetween(8.5, 15);
    const dissolveDuration = featured
      ? randomBetween(4.8, 5.8)
      : randomBetween(4, 5.2);
    const maxAlpha = featured
      ? randomBetween(0.3, 0.4)
      : randomBetween(0.22, 0.32);
    const sizeBand = Math.random();
    const largeStatement = !featured && Math.random() < 0.24;
    let scale = this.mobile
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
    if (largeStatement) {
      scale = this.mobile
        ? randomBetween(1.32, 1.62)
        : randomBetween(1.46, 1.9);
    }
    scale = Math.min(
      scale,
      Math.max(0.62, (this.height * 0.66) / Math.max(1, estimatedHeight)),
    );
    const particleProfile = this.getParticleProfile(quote, scale, featured);
    const mask = this.buildQuote(quote, particleProfile.pointsPerGlyph);
    const minX = 24;
    const maxX = Math.max(minX, this.width - 24);
    const featuredOnLeft = Math.random() < 0.5;
    const featuredX = shouldStartInside
      ? featured
        ? featuredOnLeft
          ? randomBetween(this.width * 0.16, this.width * 0.34)
          : randomBetween(this.width * 0.66, this.width * 0.84)
        : null
      : direction > 0
        ? -34
        : this.width + 34;
    const placement =
      shouldStartInside && !featured
        ? this.findSpawnPosition(mask, scale)
        : null;
    const startX = featured ? featuredX : placement?.x ?? featuredX;
    const maxY = Math.max(30, this.height - mask.height * scale - 26);
    const startY = featured
      ? randomBetween(
          Math.min(42, maxY),
          Math.max(Math.min(42, maxY), Math.min(maxY, this.height * 0.54)),
        )
      : shouldStartInside
        ? placement?.y ?? 42
        : this.findEdgeY(mask, scale);
    return {
      quote,
      featured,
      greeting,
      mask,
      scale,
      direction,
      speed:
        randomBetween(18, 36) *
        (largeStatement ? 0.74 : 1) *
        (this.reducedMotion ? 0.24 : 1) *
        (this.mobile ? 0.8 : 1),
      x: clamp(startX, -40, this.width + 40),
      y: startY,
      driftY: randomBetween(-2.2, 2.2),
      wavelength: randomBetween(28, 60),
      phase: Math.random() * Math.PI * 2,
      age: 0,
      life,
      dissolveDuration,
      maxAlpha: maxAlpha * particleProfile.alphaScale,
      particleRadiusScale: particleProfile.particleRadiusScale,
      pointsPerGlyph: particleProfile.pointsPerGlyph,
      characterCount: particleProfile.characterCount,
      insideStart: shouldStartInside,
      largeStatement,
      xMin: minX,
      xMax: maxX,
      trailAccumulator: Math.random(),
      trailCursor: Math.floor(Math.random() * mask.points.length),
    };
  }

  emitTrailParticles(entity, baseX, baseY, delta) {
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
          point.x * entity.scale +
          Math.sin(entity.age * 0.88 + point.phase) * 0.32,
        y:
          baseY +
          point.y * entity.scale +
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
    const blockHeight = entity.mask.height * entity.scale;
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
        entity.scale;
      const x =
        baseX +
        point.x * entity.scale +
        Math.sin(entity.age * 0.88 + point.phase) * 0.32 +
        Math.cos(point.dissolveAngle) * scatter;
      const y =
        baseY +
        point.y * entity.scale +
        Math.cos(entity.age * 0.68 + point.phase) * 0.28 +
        Math.sin(point.dissolveAngle) * scatter -
        delayedDissolve * 4;
      const warm = point.tone > 0.72;
      const coreColor = warm ? "255, 178, 116" : "255, 226, 198";
      const glowColor = warm ? "255, 126, 74" : "255, 181, 132";
      const size =
        (0.94 + point.tone * 0.7 + (point.edge ? 0.28 : 0)) *
        (entity.featured ? 1.06 : 1) *
        (entity.largeStatement ? 1.08 : 1) *
        entity.particleRadiusScale;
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
    const context = this.context;
    context.clearRect(0, 0, this.width, this.height);
    context.globalCompositeOperation = "lighter";
    this.drawTrailParticles(delta);
    this.entities = this.entities.filter((entity) => this.drawEntity(entity, delta));
    while (this.entities.length < this.desiredEntities) {
      const startInside = Math.random() < (this.entities.length ? 0.54 : 0.78);
      this.entities.push(this.makeEntity(startInside));
    }
    context.globalCompositeOperation = "source-over";
  }
}
