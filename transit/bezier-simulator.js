/**
 * Integrate a fractional-coverage Bezier mask over a limb-darkened stellar
 * disk. Sample the resulting transit at the requested cadence, optionally
 * averaging over each exposure and adding seeded Gaussian noise.
 */
(function () {
  const root = document.querySelector("[data-bezier-simulator]");
  if (!root) return;

  const TAU = Math.PI * 2;
  const SECONDS_PER_DAY = 86400;
  const MASK_SIZE = 192;          // fractional-coverage raster of the occulter
  const CURVE_SAMPLES = 560;      // model resolution along the chord
  const SUPER_FACTOR = 6;         // sub-exposure oversampling for finite exposure
  const BJD_OFFSET = 2459500.0;   // arbitrary but documented epoch for exported times

  const stageCanvas = root.querySelector("[data-bezier-stage]");
  const curveCanvas = root.querySelector("[data-bezier-curve]");
  const modelLabel = root.querySelector("[data-bezier-model]");
  const statsLabel = root.querySelector("[data-bezier-stats]");
  const anchorLabel = root.querySelector("[data-bezier-anchor-count]");
  const depthLabel = root.querySelector("[data-bezier-depth]");
  const stageTitle = root.querySelector("[data-bezier-stage-title]");
  const customGuide = root.querySelector("[data-custom-guide]");
  const customGuideCount = root.querySelector("[data-custom-guide-count]");
  const modelButtons = [...root.querySelectorAll("[data-shape-model]")];
  const randomButton = root.querySelector("[data-bezier-random]");
  const clearButton = root.querySelector("[data-bezier-clear]");
  const playButton = root.querySelector("[data-bezier-play]");
  const scaleInput = root.querySelector("[data-bezier-scale]");
  const scaleValue = root.querySelector("[data-bezier-scale-value]");
  const u1Input = root.querySelector("[data-bezier-u1]");
  const u2Input = root.querySelector("[data-bezier-u2]");
  const bInput = root.querySelector("[data-bezier-b]");
  const speedInput = root.querySelector("[data-bezier-speed]");
  const noiseInput = root.querySelector("[data-bezier-noise]");
  const cadenceInput = root.querySelector("[data-bezier-cadence]");
  const seedInput = root.querySelector("[data-bezier-seed]");
  const exposureInput = root.querySelector("[data-bezier-exposure]");
  const repeatInput = root.querySelector("[data-bezier-repeat]");
  const periodInput = root.querySelector("[data-bezier-period]");
  const epochInput = root.querySelector("[data-bezier-epoch]");
  const spanSelect = root.querySelector("[data-bezier-span]");
  const gapSelect = root.querySelector("[data-bezier-gap]");
  const compareInput = root.querySelector("[data-bezier-compare]");
  const downloadButton = root.querySelector("[data-bezier-download]");
  const downloadJsonButton = root.querySelector("[data-bezier-download-json]");
  const importButton = root.querySelector("[data-bezier-import]");
  const importFileInput = root.querySelector("[data-bezier-import-file]");
  const importStatus = root.querySelector("[data-bezier-import-status]");
  const sumNodes = {
    duration: root.querySelector("[data-sum-duration]"),
    cadence: root.querySelector("[data-sum-cadence]"),
    points: root.querySelector("[data-sum-points]"),
    depth: root.querySelector("[data-sum-depth]"),
    rp: root.querySelector("[data-sum-rp]"),
    fitRp: root.querySelector("[data-sum-fit-rp]"),
    fitB: root.querySelector("[data-sum-fit-b]"),
    rms: root.querySelector("[data-sum-rms]")
  };

  const state = {
    model: "random",
    modelName: "Random Bezier",
    anchors: [],
    customAnchors: [],
    boundaries: [],
    maskPixels: [],               // {x, y, area} fractional opaque area per cell
    maskArea: 0,
    totalStellarFlux: 0,
    scale: Number(scaleInput.value),
    u1: Number(u1Input.value),
    u2: Number(u2Input.value),
    b: Number(bInput.value),
    speed: Number(speedInput.value),
    noisePpm: Number(noiseInput.value),
    cadenceSec: Number(cadenceInput.value),
    seed: Number(seedInput.value),
    finiteExposure: exposureInput.checked,
    repeat: repeatInput.checked,
    periodDays: periodInput.valueAsNumber,
    epochOffset: epochInput.valueAsNumber,
    gapStyle: gapSelect.value,
    compareCircle: compareInput.checked,
    equivalentRadius: 0,
    curve: [],
    observedCurve: [],
    circleCurve: [],
    residuals: [],
    depthPpt: 0,
    fit: null,
    phase: 0,
    playing: true,
    maskDirty: true,
    curveDirty: true,
    dirty: true
  };

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  /* Deterministic PRNG (mulberry32) so a seed reproduces a shape and its noise. */
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* Quadratic limb darkening, clipped at zero for the full slider range. */
  function limbIntensity(mu) {
    return Math.max(0, 1 - state.u1 * (1 - mu) - state.u2 * (1 - mu) * (1 - mu));
  }

  function stellarFluxWithin(radius) {
    const { u1, u2 } = state;
    const edge = u1 + u2 > 1 ? 2 / (u1 + Math.sqrt(u1 * u1 + 4 * u2)) : 1;
    const q = Math.min(edge, 1 - Math.sqrt(Math.max(0, 1 - radius * radius)));
    // With q = 1 - mu, the radial integration weight r dr is (1 - q) dq.
    return TAU * q * (1 - q * ((1 + u1) / 2 + q * ((u2 - u1) / 3 - q * u2 / 4)));
  }

  function cubicPoint(p0, p1, p2, p3, t) {
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    return {
      x: mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x,
      y: mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y
    };
  }

  function orderByAngle(points) {
    if (points.length < 3) return points.slice();
    const center = points.reduce(
      (sum, point) => ({ x: sum.x + point.x / points.length, y: sum.y + point.y / points.length }),
      { x: 0, y: 0 }
    );
    return points
      .slice()
      .sort((a, b) => Math.atan2(a.y - center.y, a.x - center.x) - Math.atan2(b.y - center.y, b.x - center.x));
  }

  function buildBezierBoundary(anchors, handleStrength = 0.3) {
    const ordered = orderByAngle(anchors);
    const boundary = [];
    const count = ordered.length;
    if (count < 3) return boundary;

    for (let index = 0; index < count; index += 1) {
      const p0 = ordered[index];
      const p3 = ordered[(index + 1) % count];
      const previous = ordered[(index - 1 + count) % count];
      const next = ordered[(index + 2) % count];
      const p1 = {
        x: p0.x + handleStrength * (p3.x - previous.x),
        y: p0.y + handleStrength * (p3.y - previous.y)
      };
      const p2 = {
        x: p3.x - handleStrength * (next.x - p0.x),
        y: p3.y - handleStrength * (next.y - p0.y)
      };

      for (let step = 0; step < 24; step += 1) {
        boundary.push(cubicPoint(p0, p1, p2, p3, step / 24));
      }
    }
    return boundary;
  }

  function randomBezierAnchors(count, rand = Math.random) {
    const anchors = [];
    const elongation = 0.72 + rand() * 0.46;
    const rotation = rand() * TAU;
    for (let index = 0; index < count; index += 1) {
      const angle = (index / count) * TAU + (rand() - 0.5) * 0.24;
      const radialTexture = 0.16 * Math.sin(index * 1.7) + 0.12 * Math.sin(index * 3.1);
      const radius = clamp(0.2 + rand() * 0.4 + radialTexture, 0.14, 0.62);
      const rawX = Math.cos(angle) * radius;
      const rawY = Math.sin(angle) * radius * elongation;
      anchors.push({
        x: rawX * Math.cos(rotation) - rawY * Math.sin(rotation),
        y: rawX * Math.sin(rotation) + rawY * Math.cos(rotation)
      });
    }
    return anchors;
  }

  function screenAnchors() {
    return [
      { x: -0.98, y: -0.5 },
      { x: -0.66, y: -0.44 },
      { x: -0.2, y: -0.28 },
      { x: 0.24, y: -0.1 },
      { x: 0.94, y: 0.28 },
      { x: 0.88, y: 0.46 },
      { x: 0.22, y: 0.16 },
      { x: -0.34, y: -0.02 },
      { x: -0.9, y: -0.25 }
    ];
  }

  function fragmentedBoundaries() {
    const fragments = [
      { x: -0.78, y: 0.3, rx: 0.2, ry: 0.28, n: 8, twist: 0.1 },
      { x: -0.34, y: -0.28, rx: 0.16, ry: 0.42, n: 9, twist: -0.22 },
      { x: 0.18, y: 0.16, rx: 0.22, ry: 0.3, n: 7, twist: 0.34 },
      { x: 0.72, y: -0.18, rx: 0.16, ry: 0.26, n: 7, twist: -0.1 }
    ];

    return fragments.map(fragment => {
      const anchors = [];
      for (let index = 0; index < fragment.n; index += 1) {
        const angle = (index / fragment.n) * TAU + fragment.twist;
        const radius = 0.82 + 0.18 * Math.sin(index * 1.7);
        anchors.push({
          x: fragment.x + Math.cos(angle) * fragment.rx * radius,
          y: fragment.y + Math.sin(angle) * fragment.ry * radius
        });
      }
      return buildBezierBoundary(anchors, 0.22);
    });
  }

  function pointInPolygon(x, y, polygon) {
    let inside = false;
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
      const pi = polygon[i];
      const pj = polygon[j];
      const intersects = (pi.y > y) !== (pj.y > y)
        && x < ((pj.x - pi.x) * (y - pi.y)) / ((pj.y - pi.y) || 1e-7) + pi.x;
      if (intersects) inside = !inside;
    }
    return inside;
  }

  function insideBoundaries(x, y) {
    return state.boundaries.some(boundary => boundary.length >= 3 && pointInPolygon(x, y, boundary));
  }

  /*
   * Fractional coverage in normalized mask coordinates. The center has half
   * the weight and the four corners share the other half.
   */
  function rebuildMask() {
    state.maskPixels = [];
    const cell = 2 / MASK_SIZE;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const boundary of state.boundaries) {
      for (const { x, y } of boundary) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
    // Preserve grid spacing even when a Bezier segment extends past an anchor.
    const firstRow = Math.floor((minY + 1) / cell);
    const lastRow = Math.ceil((maxY + 1) / cell);
    const firstCol = Math.floor((minX + 1) / cell);
    const lastCol = Math.ceil((maxX + 1) / cell);
    let filled = 0;
    for (let row = firstRow; row < lastRow; row += 1) {
      for (let col = firstCol; col < lastCol; col += 1) {
        const x0 = -1 + col * cell;
        const y0 = -1 + row * cell;
        const x = x0 + cell / 2;
        const y = y0 + cell / 2;
        const cornersHit = Number(insideBoundaries(x0, y0))
          + Number(insideBoundaries(x0 + cell, y0))
          + Number(insideBoundaries(x0, y0 + cell))
          + Number(insideBoundaries(x0 + cell, y0 + cell));
        const cov = Number(insideBoundaries(x, y)) * 0.5 + cornersHit * 0.125;
        if (cov === 0) continue;
        state.maskPixels.push({ x, y, area: cov * cell * cell });
        filled += cov;
      }
    }
    state.maskArea = filled * cell * cell;
    state.maskDirty = false;
  }

  /* Trajectory: straight chord at impact parameter b (y = -b, in stellar radii). */
  function trajectoryY() {
    return -state.b;
  }

  function trajectoryX(phase) {
    const edge = 1.34 + state.scale * 1.35;
    return lerp(-edge, edge, phase);
  }

  /* Phase 0..1 spans the full sampling window, including out-of-transit flux. */
  function transitWindowDays() {
    return 0.25 / state.speed;
  }

  function phaseToTime(phase) {
    return (phase - 0.5) * transitWindowDays();
  }

  /*
   * Flux at occulter center x (stellar radii). Midpoint-rule integral of the
   * local limb-darkened intensity over the occulter's fractional-coverage
   * cells. Convert the integrated mask area to squared stellar radii.
   */
  function fluxAt(centerX) {
    if (state.maskArea <= 0) return 1;
    const y0 = trajectoryY();
    const scale = state.scale;
    let blocked = 0;
    for (const pixel of state.maskPixels) {
      const x = centerX + pixel.x * scale;
      const y = y0 + pixel.y * scale;
      const r2 = x * x + y * y;
      if (r2 >= 1) continue;
      blocked += limbIntensity(Math.sqrt(1 - r2)) * pixel.area;
    }
    return clamp(1 - blocked * scale ** 2 / state.totalStellarFlux, 0, 1);
  }

  /*
   * Integrate fully covered annuli analytically and sample the partially
   * covered annuli between |p - z| and p + z.
   */
  function circleOccultedFlux(p, z, steps = 96) {
    if (p <= 0 || z >= 1 + p) return 0;
    const start = Math.min(1, Math.abs(p - z));
    const end = Math.min(1, p + z);
    let blocked = p > z ? stellarFluxWithin(start) : 0;
    if (end <= start) return blocked / state.totalStellarFlux;

    const dr = (end - start) / steps;
    for (let i = 0; i < steps; i += 1) {
      const r = start + (i + 0.5) * dr;
      const cosT = (r * r + z * z - p * p) / (2 * r * z);
      const arc = 2 * Math.acos(clamp(cosT, -1, 1));
      blocked += limbIntensity(Math.sqrt(1 - r * r)) * arc * r * dr;
    }
    return blocked / state.totalStellarFlux;
  }

  function circleFluxAt(centerX, p, b, steps) {
    const separation = Math.sqrt(centerX * centerX + b * b);
    return clamp(1 - circleOccultedFlux(p, separation, steps), 0, 1);
  }

  function minimizeFit(low, high, evaluate, iterations) {
    const ratio = (Math.sqrt(5) - 1) / 2;
    let left = high - ratio * (high - low);
    let right = low + ratio * (high - low);
    let leftFit = evaluate(left);
    let rightFit = evaluate(right);
    for (let i = 0; i < iterations; i += 1) {
      if (leftFit.error <= rightFit.error) {
        high = right;
        right = left;
        rightFit = leftFit;
        left = high - ratio * (high - low);
        leftFit = evaluate(left);
      } else {
        low = left;
        left = right;
        leftFit = rightFit;
        right = low + ratio * (high - low);
        rightFit = evaluate(right);
      }
    }
    return [leftFit, rightFit, evaluate(low), evaluate(high)].reduce(
      (best, fit) => fit.error < best.error ? fit : best
    );
  }

  /* Radius and impact parameter are correlated. Optimize radius at every
   * trial chord so a coarse radius grid cannot hide a better solution. */
  function fitCircleModel(curve) {
    if (curve.every(point => point.flux === 1)) return null;
    const samples = curve.map(point => ({ x: trajectoryX(point.phase), flux: point.flux }));
    const maxP = Math.max(0.6, state.equivalentRadius * 1.5);
    const maxB = 0.98;
    const chordCount = 20;
    const spacing = maxB / chordCount;

    function fitAtImpact(b, stride, steps, iterations) {
      return minimizeFit(0, maxP, p => {
        let error = 0;
        for (let i = Math.floor(stride / 2); i < samples.length; i += stride) {
          const point = samples[i];
          error += (point.flux - circleFluxAt(point.x, p, b, steps)) ** 2;
        }
        return { p, b, error };
      }, iterations);
    }

    let best = fitAtImpact(0, 10, 24, 12);
    for (let i = 1; i <= chordCount; i += 1) {
      const candidate = fitAtImpact(i * spacing, 10, 24, 12);
      if (candidate.error < best.error) best = candidate;
    }
    return minimizeFit(
      Math.max(0, best.b - spacing),
      Math.min(maxB, best.b + spacing),
      b => fitAtImpact(b, 4, 96, 24),
      12
    );
  }

  /* Gaussian via Box-Muller from the seeded PRNG. */
  function makeGaussian(rand) {
    return function () {
      let u = 0;
      let v = 0;
      while (u === 0) u = rand();
      while (v === 0) v = rand();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(TAU * v);
    };
  }

  function fluxAtPhase(phase) {
    if (phase <= 0 || phase >= 1) return 1;
    const index = phase * (state.curve.length - 1);
    const left = Math.floor(index);
    return lerp(state.curve[left].flux, state.curve[left + 1].flux, index - left);
  }

  function exposureModelAt(phase, width) {
    if (width === 0) return fluxAtPhase(phase);
    if (phase <= -width / 2 || phase >= 1 + width / 2) return 1;
    let sum = 0;
    for (let sub = 0; sub < SUPER_FACTOR; sub += 1) {
      sum += fluxAtPhase(phase + ((sub + 0.5) / SUPER_FACTOR - 0.5) * width);
    }
    return sum / SUPER_FACTOR;
  }

  function makeObserver(seed) {
    const gauss = makeGaussian(mulberry32(seed));
    const sigma = state.noisePpm / 1e6;
    const width = state.finiteExposure ? state.cadenceSec / SECONDS_PER_DAY / transitWindowDays() : 0;
    return phase => {
      const model = exposureModelAt(phase, width);
      const fluxErr = model * sigma;
      return { model, flux: model + (sigma ? gauss() * fluxErr : 0), fluxErr };
    };
  }

  function buildObservedCurve() {
    const observe = makeObserver(state.seed);
    const cadenceDays = state.cadenceSec / SECONDS_PER_DAY;
    const windowDays = transitWindowDays();
    const halfCount = Math.floor(windowDays * SECONDS_PER_DAY / (2 * state.cadenceSec));
    state.observedCurve = [];
    for (let index = -halfCount; index <= halfCount; index += 1) {
      const time = index * cadenceDays;
      const phase = 0.5 + time / windowDays;
      state.observedCurve.push({ time, phase, ...observe(phase) });
    }
  }

  /* Data-gap windows [start, end) per gap style, in days from t0. */
  function dataGaps(spanDays) {
    const gaps = [];
    if (state.gapStyle === "tess") {
      for (let orbit = 1; orbit * 13.7 < spanDays; orbit += 1) {
        gaps.push([orbit * 13.7, orbit * 13.7 + 1.0]);
      }
    } else if (state.gapStyle === "kepler") {
      for (let month = 1; month * 30 < spanDays; month += 1) {
        gaps.push([month * 30, month * 30 + 3.0]);
      }
    }
    return gaps;
  }

  function repeatSampling() {
    const spanDays = Number(spanSelect.value);
    const spanSeconds = Math.round(spanDays * SECONDS_PER_DAY);
    const steps = Math.floor(spanSeconds / state.cadenceSec) + 1;
    const gaps = dataGaps(spanDays).map(([start, end]) => ({
      start: Math.min(steps, Math.ceil(Math.round(start * SECONDS_PER_DAY) / state.cadenceSec)),
      end: Math.min(steps, Math.ceil(Math.round(end * SECONDS_PER_DAY) / state.cadenceSec))
    })).filter(gap => gap.start < gap.end);
    const count = steps - gaps.reduce((sum, gap) => sum + gap.end - gap.start, 0);
    return { spanDays, steps, gaps, count };
  }

  function invalidateCurve() {
    state.curveDirty = true;
    invalidateObservations();
  }

  function invalidateObservations() {
    state.dirty = true;
    requestFrame();
  }

  function recomputeCurve() {
    if (state.maskDirty) rebuildMask();
    state.totalStellarFlux = stellarFluxWithin(1);
    state.equivalentRadius = Math.sqrt(state.maskArea / Math.PI) * state.scale;
    state.curve = [];
    let minFlux = 1;
    for (let index = 0; index < CURVE_SAMPLES; index += 1) {
      const phase = index / (CURVE_SAMPLES - 1);
      const centerX = trajectoryX(phase);
      const flux = fluxAt(centerX);
      state.curve.push({ phase, flux });
      minFlux = Math.min(minFlux, flux);
    }

    state.depthPpt = Math.max(0, (1 - minFlux) * 1000);
    state.fit = fitCircleModel(state.curve);
    state.circleCurve = [];
    state.residuals = [];
    if (state.fit) {
      for (const { phase, flux } of state.curve) {
        const fittedFlux = circleFluxAt(trajectoryX(phase), state.fit.p, state.fit.b);
        state.circleCurve.push({ phase, flux: fittedFlux });
        state.residuals.push({ phase, value: fittedFlux - flux });
      }
      state.fit.rmsPpt = 1000 * Math.sqrt(
        state.residuals.reduce((sum, point) => sum + point.value ** 2, 0) / state.residuals.length
      );
    }
    state.curveDirty = false;
  }

  function refreshSimulation() {
    if (!state.dirty) return;
    if (state.curveDirty) recomputeCurve();
    buildObservedCurve();
    state.dirty = false;
    updateReadouts();
  }

  function canvasSize(canvas) {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    const pixelWidth = Math.floor(width * dpr);
    const pixelHeight = Math.floor(height * dpr);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, width, height };
  }

  function stageGeometry(width, height) {
    const starRadius = Math.min(width * 0.24, height * 0.31);
    return {
      starX: width * 0.5,
      starY: height * 0.45,
      starRadius
    };
  }

  function customEditorRadius(geom) {
    return geom.starRadius * 0.86;
  }

  function shapePath(ctx) {
    for (const boundary of state.boundaries) {
      if (boundary.length < 3) continue;
      ctx.moveTo(boundary[0].x, boundary[0].y);
      for (let index = 1; index < boundary.length; index += 1) {
        ctx.lineTo(boundary[index].x, boundary[index].y);
      }
      ctx.closePath();
    }
  }

  function drawStar(ctx, x, y, radius) {
    const glow = ctx.createRadialGradient(x - radius * 0.28, y - radius * 0.28, 0, x, y, radius * 1.24);
    glow.addColorStop(0, "#fff7b5");
    glow.addColorStop(0.34, "#f3cc55");
    glow.addColorStop(0.72, "#9b563b");
    glow.addColorStop(1, "rgba(155,86,59,0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, radius * 1.12, 0, TAU);
    ctx.fill();

    const disk = ctx.createRadialGradient(x - radius * 0.32, y - radius * 0.32, 0, x, y, radius);
    disk.addColorStop(0, "#fff9c6");
    disk.addColorStop(0.45, "#e9c85c");
    disk.addColorStop(1, "#7c3d2e");
    ctx.fillStyle = disk;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, TAU);
    ctx.fill();

    ctx.strokeStyle = "rgba(244,240,230,0.2)";
    ctx.lineWidth = 1;
    for (let index = 1; index <= 5; index += 1) {
      const yy = y - radius * 0.74 + index * radius * 0.28;
      ctx.beginPath();
      ctx.ellipse(x, yy, radius * 0.9, radius * 0.08, 0, 0, TAU);
      ctx.stroke();
    }

    if (state.b > 0.02) {
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = "rgba(97,216,228,0.5)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x - radius * 1.5, y + state.b * radius);
      ctx.lineTo(x + radius * 1.5, y + state.b * radius);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  function drawShape(ctx, centerX, centerY, radius) {
    if (state.boundaries.length === 0) return;
    ctx.save();
    ctx.translate(centerX, centerY - trajectoryY() * radius);
    ctx.scale(radius * state.scale, -radius * state.scale);
    ctx.beginPath();
    shapePath(ctx);
    ctx.fillStyle = "rgba(4, 7, 6, 0.86)";
    ctx.strokeStyle = "rgba(96, 211, 159, 0.92)";
    ctx.lineWidth = 0.018 / state.scale;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  function drawCustomAnchors(ctx, geom) {
    if (state.model !== "custom") return;
    const radius = customEditorRadius(geom);
    ctx.save();
    ctx.fillStyle = "rgba(96,211,159,0.08)";
    ctx.beginPath();
    ctx.arc(geom.starX, geom.starY, radius, 0, TAU);
    ctx.fill();

    ctx.strokeStyle = "rgba(96,211,159,0.38)";
    ctx.setLineDash([5, 7]);
    ctx.beginPath();
    ctx.arc(geom.starX, geom.starY, radius, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = "rgba(233,200,92,0.78)";
    ctx.font = "800 11px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("anchor editor", geom.starX, geom.starY - radius - 14);

    state.customAnchors.forEach((anchor, index) => {
      const x = geom.starX + anchor.x * radius;
      const y = geom.starY - anchor.y * radius;
      ctx.fillStyle = "#e9c85c";
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, TAU);
      ctx.fill();
      ctx.fillStyle = "#0d0f0d";
      ctx.font = "800 9px Inter, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(index + 1), x, y + 0.4);
    });
    ctx.restore();
  }

  function drawStage() {
    const { ctx, width, height } = canvasSize(stageCanvas);
    const geom = stageGeometry(width, height);
    const centerX = geom.starX + trajectoryX(state.phase) * geom.starRadius;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#080908";
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = "rgba(244,240,230,0.055)";
    ctx.lineWidth = 1;
    for (let x = 0; x <= width; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 0; y <= height; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }

    ctx.strokeStyle = "rgba(244,240,230,0.18)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(geom.starX - geom.starRadius * 1.65, geom.starY);
    ctx.lineTo(geom.starX + geom.starRadius * 1.65, geom.starY);
    ctx.stroke();

    drawStar(ctx, geom.starX, geom.starY, geom.starRadius);
    drawShape(ctx, centerX, geom.starY, geom.starRadius);
    drawCustomAnchors(ctx, geom);

    const currentFlux = fluxAtPhase(state.phase);
    ctx.fillStyle = "rgba(244,240,230,0.64)";
    ctx.font = "800 12px Inter, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("stellar disk", 26, 32);
    ctx.fillText(`flux ${currentFlux.toFixed(5)}`, 26, height - 28);
    ctx.textAlign = "right";
    ctx.fillText("rasterized Bezier occulter", width - 26, 32);

    if (state.model === "custom") {
      ctx.fillStyle = state.customAnchors.length >= 3 ? "#60d39f" : "#e9c85c";
      ctx.font = "900 13px Inter, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(
        state.customAnchors.length >= 3
          ? "Custom Bezier shape active"
          : "Click here to place at least 3 anchors",
        geom.starX,
        geom.starY + geom.starRadius * 1.34
      );
    }
  }

  function drawCurve() {
    const { ctx, width, height } = canvasSize(curveCanvas);
    const showCircle = state.compareCircle && state.fit;
    const left = 56;
    const right = width - 24;
    const top = 30;
    const mainBottom = showCircle ? height * 0.58 : height - 65;
    const residualTop = mainBottom + 62;
    const residualBottom = height - 42;
    let lowest = 1 - state.depthPpt / 1000;
    let highest = 1;
    for (const { flux } of state.observedCurve) {
      lowest = Math.min(lowest, flux);
      highest = Math.max(highest, flux);
    }
    if (showCircle) {
      for (const { flux } of state.circleCurve) lowest = Math.min(lowest, flux);
    }
    const fluxMin = Math.max(0, 1 - Math.max(0.01, (1 - lowest) * 1.1));
    const fluxMax = highest + Math.max(0.001, (highest - fluxMin) * 0.035);
    const residualMax = Math.max(
      0.002,
      ...state.residuals.map(point => Math.abs(point.value) * 1.1)
    );

    function xFor(phase) {
      return left + phase * (right - left);
    }

    function yFor(flux) {
      return mainBottom - ((flux - fluxMin) / (fluxMax - fluxMin)) * (mainBottom - top);
    }

    function residualYFor(value) {
      const middle = (residualTop + residualBottom) / 2;
      const halfHeight = (residualBottom - residualTop) / 2;
      return middle - (value / residualMax) * halfHeight;
    }

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = "#080908";
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = "rgba(244,240,230,0.08)";
    ctx.lineWidth = 1;
    ctx.fillStyle = "rgba(244,240,230,0.68)";
    ctx.font = "11px Inter, system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    for (let index = 0; index <= 5; index += 1) {
      const fraction = index / 5;
      const y = lerp(top, mainBottom, fraction);
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
      ctx.fillText(lerp(fluxMax, fluxMin, fraction).toFixed(3), left - 6, y);
    }
    ctx.textAlign = "center";
    for (let index = 0; index <= 8; index += 1) {
      const phase = index / 8;
      const x = xFor(phase);
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, mainBottom);
      ctx.stroke();
      if (index % 2 === 0) ctx.fillText((24 * phaseToTime(phase)).toFixed(1), x, mainBottom + 12);
      if (showCircle) {
        ctx.beginPath();
        ctx.moveTo(x, residualTop);
        ctx.lineTo(x, residualBottom);
        ctx.stroke();
      }
    }
    ctx.fillText("Hours from window midpoint", (left + right) / 2, mainBottom + 29);
    ctx.textBaseline = "alphabetic";

    ctx.strokeStyle = "rgba(244,240,230,0.32)";
    ctx.beginPath();
    ctx.moveTo(left, yFor(1));
    ctx.lineTo(right, yFor(1));
    ctx.stroke();

    if (showCircle) {
      ctx.strokeStyle = "rgba(242,116,95,0.72)";
      ctx.setLineDash([7, 6]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      state.circleCurve.forEach((point, index) => {
        const x = xFor(point.phase);
        const y = yFor(point.flux);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    }

    ctx.strokeStyle = "#60d39f";
    ctx.lineWidth = 3;
    ctx.beginPath();
    state.curve.forEach((point, index) => {
      const x = xFor(point.phase);
      const y = yFor(point.flux);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    if (state.noisePpm > 0 || state.finiteExposure) {
      ctx.fillStyle = "rgba(244,240,230,0.5)";
      const radius = Math.max(1.2, Math.min(2.6, (right - left) / state.observedCurve.length));
      const stride = Math.max(1, Math.ceil(state.observedCurve.length / 240));
      for (let index = 0; index < state.observedCurve.length; index += stride) {
        const point = state.observedCurve[index];
        ctx.beginPath();
        ctx.arc(xFor(point.phase), yFor(point.flux), radius, 0, TAU);
        ctx.fill();
      }
    }

    ctx.fillStyle = "#f2745f";
    ctx.beginPath();
    ctx.arc(xFor(state.phase), yFor(fluxAtPhase(state.phase)), 5, 0, TAU);
    ctx.fill();

    ctx.fillStyle = "rgba(244,240,230,0.62)";
    ctx.font = "800 12px Inter, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("Relative flux", left, 18);
    ctx.fillStyle = "rgba(96,211,159,0.9)";
    ctx.fillText("Bezier raster", left, height - 14);
    if (showCircle) {
      ctx.fillStyle = "rgba(242,116,95,0.85)";
      ctx.textAlign = "right";
      ctx.fillText("Fitted circle", right, height - 14);

      ctx.strokeStyle = "rgba(233,200,92,0.42)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(left, residualYFor(0));
      ctx.lineTo(right, residualYFor(0));
      ctx.stroke();

      ctx.strokeStyle = "#e9c85c";
      ctx.lineWidth = 2;
      ctx.beginPath();
      state.residuals.forEach((point, index) => {
        const x = xFor(point.phase);
        const y = residualYFor(point.value);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();

      const activeResidual = state.residuals[Math.round(state.phase * (state.residuals.length - 1))];
      ctx.fillStyle = "#e9c85c";
      ctx.beginPath();
      ctx.arc(xFor(activeResidual.phase), residualYFor(activeResidual.value), 4, 0, TAU);
      ctx.fill();
      ctx.textAlign = "left";
      ctx.fillText("Circle − Bezier residual", left, residualTop - 8);
      ctx.textAlign = "right";
      ctx.fillText(`±${(residualMax * 1000).toFixed(1)} ppt`, right, residualTop - 8);
    }
  }

  function setBoundaries(boundaries) {
    state.boundaries = boundaries.filter(boundary => boundary.length >= 3);
    state.maskDirty = true;
    invalidateCurve();
  }

  function setModel(model, importedAnchors) {
    state.model = model;
    state.playing = model !== "custom";
    if (model === "random") {
      state.modelName = importedAnchors ? "Random Bezier (imported)" : "Random Bezier";
      const rand = mulberry32(state.seed);
      state.anchors = importedAnchors ?? randomBezierAnchors(12 + Math.floor(rand() * 7), rand);
      setBoundaries([buildBezierBoundary(state.anchors)]);
    } else if (model === "screen") {
      state.modelName = "Thin Bezier Screen";
      state.anchors = screenAnchors();
      setBoundaries([buildBezierBoundary(state.anchors, 0.2)]);
    } else if (model === "fragmented") {
      state.modelName = "Fragmented Mask";
      state.anchors = [];
      setBoundaries(fragmentedBoundaries());
    } else {
      state.modelName = "Custom Anchors";
      state.phase = 0.5;
      setBoundaries(state.customAnchors.length >= 3 ? [buildBezierBoundary(state.customAnchors, 0.24)] : []);
    }
    updateButtons();
    updatePlayButton();
  }

  function updateButtons() {
    root.classList.toggle("custom-mode", state.model === "custom");
    stageCanvas.classList.toggle("is-editable", state.model === "custom");
    if (customGuide) customGuide.hidden = state.model !== "custom";
    modelButtons.forEach(button => {
      const active = button.dataset.shapeModel === state.model;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function updatePlayButton() {
    const path = state.playing
      ? "M8 5h3v14H8zM13 5h3v14h-3z"
      : "M8 5v14l11-7z";
    playButton.setAttribute("aria-label", state.playing ? "Pause animation" : "Play animation");
    playButton.setAttribute("title", state.playing ? "Pause animation" : "Play animation");
    playButton.querySelector("path").setAttribute("d", path);
  }

  function updateReadouts() {
    const anchorCount = state.model === "custom" ? state.customAnchors.length : state.anchors.length;
    modelLabel.textContent = state.modelName;
    scaleValue.textContent = state.scale.toFixed(2);
    statsLabel.textContent = `Equivalent Rp/R* ${state.equivalentRadius.toFixed(3)} · u1 ${state.u1.toFixed(2)} · u2 ${state.u2.toFixed(2)} · b ${state.b.toFixed(2)}`;
    anchorLabel.textContent = `Anchors ${anchorCount}`;
    if (customGuideCount) {
      customGuideCount.textContent = state.model !== "custom"
        ? ""
        : anchorCount >= 3
          ? `${anchorCount} anchors ready`
          : `${anchorCount} / 3 anchors`;
    }
    depthLabel.textContent = `Depth ${state.depthPpt.toFixed(1)} ppt`;
    stageTitle.textContent = state.model === "custom"
      ? "Custom anchor shadow across stellar disk"
      : "Raster shadow across stellar disk";

    const sampling = state.repeat ? repeatSampling() : null;
    sumNodes.duration.textContent = sampling
      ? `${sampling.spanDays} d`
      : `${(transitWindowDays() * 24).toFixed(2)} h`;
    sumNodes.cadence.textContent = `${state.cadenceSec / 60} min`;
    sumNodes.points.textContent = String(sampling ? sampling.count : state.observedCurve.length);
    sumNodes.depth.textContent = `${state.depthPpt.toFixed(1)} ppt`;
    sumNodes.rp.textContent = state.equivalentRadius.toFixed(4);
    sumNodes.fitRp.textContent = state.fit ? state.fit.p.toFixed(4) : "—";
    sumNodes.fitB.textContent = state.fit ? state.fit.b.toFixed(3) : "—";
    sumNodes.rms.textContent = state.fit ? `${state.fit.rmsPpt.toFixed(2)} ppt` : "—";
  }

  function addCustomAnchor(event) {
    if (state.model !== "custom") return;
    const rect = stageCanvas.getBoundingClientRect();
    const { width, height } = rect;
    const geom = stageGeometry(width, height);
    const radius = customEditorRadius(geom);
    const x = (event.clientX - rect.left - geom.starX) / radius;
    const y = -(event.clientY - rect.top - geom.starY) / radius;
    if (Math.hypot(x, y) > 1) return;

    const existingIndex = state.customAnchors.findIndex(anchor => Math.hypot(anchor.x - x, anchor.y - y) < 0.12);
    if (existingIndex >= 0) {
      state.customAnchors.splice(existingIndex, 1);
    } else if (state.customAnchors.length < 32) {
      state.customAnchors.push({ x, y });
    }

    state.phase = 0.5;
    state.playing = false;
    setBoundaries(state.customAnchors.length >= 3 ? [buildBezierBoundary(state.customAnchors, 0.24)] : []);
    updatePlayButton();
  }

  function serializeProject() {
    return {
      version: 2,
      mission: "tarang",
      quarter: 666,
      model: state.model,
      anchors: state.model === "custom" ? state.customAnchors : state.anchors,
      boundaries: state.boundaries,
      params: {
        scale: state.scale,
        u1: state.u1,
        u2: state.u2,
        b: state.b,
        speed: state.speed,
        noisePpm: state.noisePpm,
        cadenceSec: state.cadenceSec,
        seed: state.seed,
        finiteExposure: state.finiteExposure,
        repeat: state.repeat,
        periodDays: state.periodDays,
        epochOffset: state.epochOffset,
        spanDays: Number(spanSelect.value),
        gapStyle: state.gapStyle,
        compareCircle: state.compareCircle
      }
    };
  }

  function downloadText(filename, text, mime = "text/csv") {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 400);
  }

  /* Export the same observation model on the single or repeated cadence grid. */
  function exportRows() {
    if (!state.repeat) {
      return state.observedCurve.map(({ time, flux, fluxErr, model }) => ({
        time: BJD_OFFSET + time, flux, fluxErr, model, epoch: 0
      }));
    }

    const rows = [];
    const observe = makeObserver((state.seed >>> 0) + 1);
    const { steps, gaps } = repeatSampling();
    const windowDays = transitWindowDays();
    const halfWindow = windowDays / 2;
    const period = state.periodDays;
    // Reduce the epoch before calculating indices to keep very large offsets safe.
    let reference = state.epochOffset % period;
    if (Math.abs(reference) > period / 2) reference -= Math.sign(reference) * period;
    const first = Math.ceil((-halfWindow - reference) / period);
    let gapIndex = 0;
    for (let index = 0; index < steps; index += 1) {
      const gap = gaps[gapIndex];
      if (gap && index === gap.start) {
        index = gap.end - 1;
        gapIndex += 1;
        continue;
      }
      const time = index * state.cadenceSec / SECONDS_PER_DAY;
      const epoch = Math.round((time - reference) / period);
      const dt = time - (reference + epoch * period);
      rows.push({
        time: BJD_OFFSET + time,
        ...observe(0.5 + dt / windowDays),
        epoch: Math.abs(dt) <= halfWindow ? epoch - first + 1 : 0
      });
    }
    return rows;
  }

  function buildCsv(rows) {
    const headerLines = [
      "# Bezier Transit Simulator light curve (Project Tarang)",
      `# generated: ${new Date().toISOString()}`,
      `# mission: tarang`,
      `# quarter: 666`,
      `# model: ${state.modelName}`,
      `# structure_scale: ${state.scale.toFixed(4)}`,
      `# rp_over_rstar_geometric: ${state.equivalentRadius.toFixed(6)}`,
      `# rp_over_rstar_fitted_circle: ${state.fit ? state.fit.p.toFixed(6) : "n/a"}`,
      `# impact_parameter_fitted: ${state.fit ? state.fit.b.toFixed(4) : "n/a"}`,
      `# limb_darkening: quadratic u1=${state.u1.toFixed(4)} u2=${state.u2.toFixed(4)}`,
      `# impact_parameter_b: ${state.b.toFixed(4)}`,
      `# data_span_days: ${(state.repeat ? Number(spanSelect.value) : transitWindowDays()).toFixed(6)}`,
      `# cadence_sec: ${state.cadenceSec}`,
      `# noise_ppm: ${state.noisePpm}`,
      `# finite_exposure: ${state.finiteExposure ? "true" : "false"}`,
      `# seed: ${state.seed}`,
      `# repeat_transits: ${state.repeat ? "true" : "false"}`,
      state.repeat ? `# period_days: ${state.periodDays}` : null,
      state.repeat ? `# epoch_offset_days: ${state.epochOffset}` : null,
      state.repeat ? `# gap_style: ${state.gapStyle}` : null,
      "# time = absolute BJD (TDB), days; flux normalized to 1.0 out of transit;",
      "# flux_err = 1-sigma uncertainty in normalized flux.",
      "# model = noiseless simulated flux, averaged over the exposure when enabled.",
      "# epoch = transit-window number (0 = outside the windows); used in repeat mode.",
      "time,flux,flux_err,model,epoch"
    ];
    const lines = rows.map(row =>
      `${row.time.toFixed(7)},${row.flux.toFixed(7)},${row.fluxErr.toFixed(7)},${row.model.toFixed(7)},${row.epoch}`
    );
    const header = headerLines.filter(line => line !== null);
    return `${header.join("\n")}\n${lines.join("\n")}\n`;
  }

  function onDownload() {
    refreshSimulation();
    const rows = exportRows();
    downloadText("bezier_lightcurve.csv", buildCsv(rows));
  }

  function onDownloadJson() {
    downloadText("bezier_project.json", JSON.stringify(serializeProject(), null, 2), "application/json");
  }

  function restoreProject(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Expected a project object.");
    }
    const model = data.model ?? "random";
    const params = data.params ?? {};
    if (!modelButtons.some(button => button.dataset.shapeModel === model)) {
      throw new Error("Unknown structure model.");
    }
    if (typeof params !== "object" || Array.isArray(params)) {
      throw new Error("Expected a settings object.");
    }
    let anchors = [];
    if ((model === "custom" || model === "random") && data.anchors !== undefined) {
      if (!Array.isArray(data.anchors)) throw new Error("Expected a list of anchors.");
      anchors = data.anchors.slice(0, 32).map(anchor => {
        if (!Number.isFinite(anchor?.x) || !Number.isFinite(anchor?.y)) {
          throw new Error("Anchor coordinates must be finite numbers.");
        }
        return { x: clamp(anchor.x, -1, 1), y: clamp(anchor.y, -1, 1) };
      });
    }

    for (const [key, input] of [
      ["scale", scaleInput], ["u1", u1Input], ["u2", u2Input], ["b", bInput],
      ["speed", speedInput], ["noisePpm", noiseInput], ["seed", seedInput],
      ["periodDays", periodInput], ["epochOffset", epochInput]
    ]) {
      const value = params[key];
      if (!Number.isFinite(value) || (input === periodInput && value < Number(input.min))) continue;
      input.value = String(input === seedInput ? Math.max(0, Math.floor(value)) : value);
      state[key] = input.valueAsNumber;
    }
    for (const [key, input] of [
      ["finiteExposure", exposureInput], ["repeat", repeatInput], ["compareCircle", compareInput]
    ]) {
      if (typeof params[key] !== "boolean") continue;
      input.checked = params[key];
      state[key] = input.checked;
    }
    function restoreOption(input, value) {
      if (value != null && [...input.options].some(option => option.value === String(value))) {
        input.value = String(value);
      }
    }
    restoreOption(cadenceInput, params.cadenceSec);
    restoreOption(spanSelect, params.spanDays);
    restoreOption(gapSelect, params.gapStyle);
    state.cadenceSec = Number(cadenceInput.value);
    state.gapStyle = gapSelect.value;

    if (model === "custom") state.customAnchors = anchors;
    setModel(model, model === "random" && anchors.length >= 3 ? anchors : undefined);
  }

  let latestImport = 0;
  async function onImportFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    const id = ++latestImport;
    event.target.value = "";
    importStatus.textContent = "";
    try {
      const source = await file.text();
      if (id !== latestImport) return;
      restoreProject(JSON.parse(source));
      importStatus.textContent = "Project loaded.";
    } catch (error) {
      if (id === latestImport) importStatus.textContent = `Could not load project. ${error.message}`;
    }
  }

  modelButtons.forEach(button => {
    button.addEventListener("click", () => setModel(button.dataset.shapeModel));
  });

  randomButton.addEventListener("click", () => {
    state.seed = Math.floor(Math.random() * 1e9);
    seedInput.value = String(state.seed);
    setModel("random");
  });

  clearButton.addEventListener("click", () => {
    state.customAnchors = [];
    setModel("custom");
  });

  playButton.addEventListener("click", () => {
    state.playing = !state.playing;
    updatePlayButton();
    requestFrame();
  });

  scaleInput.addEventListener("input", () => {
    state.scale = Number(scaleInput.value);
    invalidateCurve();
  });

  u1Input.addEventListener("input", () => {
    state.u1 = Number(u1Input.value);
    invalidateCurve();
  });

  u2Input.addEventListener("input", () => {
    state.u2 = Number(u2Input.value);
    invalidateCurve();
  });

  bInput.addEventListener("input", () => {
    state.b = Number(bInput.value);
    invalidateCurve();
  });

  speedInput.addEventListener("input", () => {
    state.speed = Number(speedInput.value);
    invalidateObservations();
  });

  noiseInput.addEventListener("input", () => {
    state.noisePpm = Number(noiseInput.value);
    invalidateObservations();
  });

  cadenceInput.addEventListener("change", () => {
    state.cadenceSec = Number(cadenceInput.value);
    invalidateObservations();
  });

  seedInput.addEventListener("change", () => {
    state.seed = Math.max(0, Math.floor(seedInput.valueAsNumber || 0));
    seedInput.value = String(state.seed);
    if (state.model === "random") setModel("random");
    else invalidateObservations();
  });

  exposureInput.addEventListener("change", () => {
    state.finiteExposure = exposureInput.checked;
    invalidateObservations();
  });

  repeatInput.addEventListener("change", () => {
    state.repeat = repeatInput.checked;
    invalidateObservations();
  });

  periodInput.addEventListener("input", () => {
    const value = periodInput.valueAsNumber;
    if (Number.isFinite(value) && value >= 0.05) {
      state.periodDays = value;
      invalidateObservations();
    }
  });

  epochInput.addEventListener("input", () => {
    const value = epochInput.valueAsNumber;
    if (Number.isFinite(value)) {
      state.epochOffset = value;
      invalidateObservations();
    }
  });

  spanSelect.addEventListener("change", () => {
    invalidateObservations();
  });

  gapSelect.addEventListener("change", () => {
    state.gapStyle = gapSelect.value;
    invalidateObservations();
  });

  compareInput.addEventListener("change", () => {
    state.compareCircle = compareInput.checked;
    requestFrame();
  });

  stageCanvas.addEventListener("pointerdown", addCustomAnchor);

  downloadButton.addEventListener("click", onDownload);
  downloadJsonButton.addEventListener("click", onDownloadJson);
  importButton.addEventListener("click", () => importFileInput.click());
  importFileInput.addEventListener("change", onImportFile);

  let framePending = false;
  let lastTime;
  function requestFrame() {
    if (framePending) return;
    framePending = true;
    requestAnimationFrame(frame);
  }

  function frame(now) {
    framePending = false;
    if (state.playing && lastTime !== undefined) {
      const delta = Math.min(80, now - lastTime);
      state.phase = (state.phase + (delta / 9500) * state.speed) % 1;
    }
    lastTime = state.playing ? now : undefined;
    refreshSimulation();
    drawStage();
    drawCurve();
    if (state.playing) requestFrame();
  }

  setModel("random");
  refreshSimulation();
  window.addEventListener("resize", requestFrame);
})();
