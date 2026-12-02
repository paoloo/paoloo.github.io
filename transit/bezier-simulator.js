/**
 * Integrate horizontal slices of a Bezier silhouette over a limb-darkened
 * stellar disk. Sample the light curve at the requested cadence and exposure.
 */
(function () {
  const root = document.querySelector("[data-bezier-simulator]");
  if (!root) return;

  const TAU = Math.PI * 2;
  const SECONDS_PER_DAY = 86400;
  const MASK_ROWS = 512;          // vertical quadrature across two mask-coordinate units
  const CURVE_SAMPLES = 1121;     // includes the center of the time window
  const LIMB_TABLE_STEPS = 256;
  const BJD_OFFSET = 2459500.0;   // arbitrary but documented epoch for exported times

  const stageCanvas = root.querySelector("[data-bezier-stage]");
  const curveCanvas = root.querySelector("[data-bezier-curve]");
  const curveTitle = root.querySelector("[data-bezier-curve-title]");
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
  const widthInput = root.querySelector("[data-bezier-width]");
  const widthValue = root.querySelector("[data-bezier-width-value]");
  const u1Input = root.querySelector("[data-bezier-u1]");
  const u2Input = root.querySelector("[data-bezier-u2]");
  const limbLawInput = root.querySelector("[data-bezier-limb-law]");
  const claretInputs = [...root.querySelectorAll("[data-limb-coefficient]")];
  const defaultClaret = claretInputs.map(input => input.valueAsNumber);
  const limbFields = [...root.querySelectorAll("[data-limb-quadratic], [data-limb-nonlinear]")];
  const limbNote = root.querySelector("[data-bezier-limb-note]");
  const bInput = root.querySelector("[data-bezier-b]");
  const speedInput = root.querySelector("[data-bezier-speed]");
  const speedValue = root.querySelector("[data-bezier-speed-value]");
  const noiseInput = root.querySelector("[data-bezier-noise]");
  const cadenceInput = root.querySelector("[data-bezier-cadence]");
  const seedInput = root.querySelector("[data-bezier-seed]");
  const exposureInput = root.querySelector("[data-bezier-exposure]");
  const repeatInput = root.querySelector("[data-bezier-repeat]");
  const periodInput = root.querySelector("[data-bezier-period]");
  const repeatWarning = root.querySelector("[data-bezier-repeat-warning]");
  const epochInput = root.querySelector("[data-bezier-epoch]");
  const spanSelect = root.querySelector("[data-bezier-span]");
  const gapSelect = root.querySelector("[data-bezier-gap]");
  const compareInput = root.querySelector("[data-bezier-compare]");
  const downloadButton = root.querySelector("[data-bezier-download]");
  const downloadJsonButton = root.querySelector("[data-bezier-download-json]");
  const importButton = root.querySelector("[data-bezier-import]");
  const importFileInput = root.querySelector("[data-bezier-import-file]");
  const importStatus = root.querySelector("[data-bezier-import-status]");
  const targetNodes = Object.fromEntries([
    "load", "file", "capture", "clear", "status", "details", "midtime", "exposure", "tolerance",
    "view", "match", "mirror", "save", "candidates"
  ].map(name => [name, root.querySelector(`[data-bezier-target-${name}]`)]));
  const targetReadouts = Object.fromEntries([
    "rms", "transit", "ingress", "egress", "chi", "chi-row"
  ].map(name => [name, root.querySelector(`[data-target-${name}]`)]));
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
    maskRows: [],
    maskArea: 0,
    maskHalfWidth: 0,
    totalStellarFlux: 0,
    scale: Number(scaleInput.value),
    width: Number(widthInput.value),
    u1: Number(u1Input.value),
    u2: Number(u2Input.value),
    limbLaw: limbLawInput.value,
    claret: defaultClaret,
    claretPeak: 1,
    b: Number(bInput.value),
    mirrored: false,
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
    curveIntegral: [],
    observedCurve: [],
    circleCurve: [],
    residuals: [],
    depthPpt: 0,
    fit: null,
    target: null,
    match: null,
    candidates: [],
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

  function claretIntensity(s, [a1, a2, a3, a4]) {
    return 1 - (1 - s) * (a1 + a2 + a3 + a4 + s * (a2 + a3 + a4 + s * (a3 + a4 + s * a4)));
  }

  function limbIntensity(mu) {
    if (state.limbLaw === "nonlinear") return claretIntensity(Math.sqrt(mu), state.claret);
    // Preserve the clipped law for settings that used it in older projects.
    return Math.max(0, 1 - state.u1 * (1 - mu) - state.u2 * (1 - mu) * (1 - mu));
  }

  function claretIntensityRange(coefficients) {
    const [a1, a2, a3, a4] = coefficients;
    const derivative = s => a1 + s * (2 * a2 + s * (3 * a3 + s * 4 * a4));
    // The derivative is monotone between roots of the second derivative.
    const scale = Math.max(1, Math.abs(a2), Math.abs(a3), Math.abs(a4));
    const [a, b, c] = [12 * (a4 / scale), 6 * (a3 / scale), 2 * (a2 / scale)];
    const discriminant = b * b - 4 * a * c;
    let roots = [];
    if (a === 0 && b !== 0) roots = [-c / b];
    if (a !== 0 && discriminant >= 0) {
      const q = -0.5 * (b + (b < 0 ? -1 : 1) * Math.sqrt(discriminant));
      if (q !== 0) roots = [q / a, c / q];
    }
    const knots = [0, ...roots.filter(s => s > 0 && s < 1).sort((x, y) => x - y), 1];
    const intensities = knots.map(s => claretIntensity(s, coefficients));
    for (let i = 1; i < knots.length; i += 1) {
      let left = knots[i - 1];
      let right = knots[i];
      const sign = Math.sign(derivative(left));
      if (sign * derivative(right) >= 0) continue;
      for (let step = 0; step < 48; step += 1) {
        const mid = (left + right) / 2;
        if (Math.sign(derivative(mid)) === sign) left = mid;
        else right = mid;
      }
      intensities.push(claretIntensity((left + right) / 2, coefficients));
    }
    return [Math.min(...intensities), Math.max(...intensities)];
  }

  function claretSum(coefficients) {
    // Compensate for rounding near the limit when summing decimal inputs.
    let sum = 0;
    let error = 0;
    for (const coefficient of coefficients) {
      const term = coefficient - error;
      const next = sum + term;
      error = (next - sum) - term;
      sum = next;
    }
    return sum;
  }

  function claretPeak(coefficients, requirePositiveLimb = true) {
    if (!Array.isArray(coefficients) || coefficients.length !== 4 || !coefficients.every(Number.isFinite)) return null;
    if (requirePositiveLimb && !(claretSum(coefficients) < 1)) return null;
    const [minimum, maximum] = claretIntensityRange(coefficients);
    return minimum >= -1e-12 && Number.isFinite(maximum) ? maximum : null;
  }

  function luminousRadius() {
    if (state.limbLaw === "nonlinear") return 1;
    const { u1, u2 } = state;
    if (u1 + u2 <= 1) return 1;
    const mu = 1 - 2 / (u1 + Math.sqrt(u1 * u1 + 4 * u2));
    return Math.sqrt(1 - mu * mu);
  }

  function stellarFluxWithin(radius) {
    if (state.limbLaw === "nonlinear") {
      const rSquared = radius * radius;
      const logMu = Math.log1p(-rSquared) / 2;
      // r dr = -mu dmu, so each mu power has an analytic radial integral.
      return TAU * state.claret.reduce((integral, coefficient, index) => {
        const exponent = 2 + (index + 1) / 2;
        const integratedPower = -Math.expm1(exponent * logMu) / exponent;
        return integral + coefficient * (integratedPower - rSquared / 2);
      }, rSquared / 2);
    }
    const { u1, u2 } = state;
    const edge = u1 + u2 > 1 ? 2 / (u1 + Math.sqrt(u1 * u1 + 4 * u2)) : 1;
    const q = Math.min(edge, 1 - Math.sqrt(Math.max(0, 1 - radius * radius)));
    // With q = 1 - mu, the radial integration weight r dr is (1 - q) dq.
    return TAU * q * (1 - q * ((1 + u1) / 2 + q * ((u2 - u1) / 3 - q * u2 / 4)));
  }

  function fractionalLimbPrimitive(power) {
    // z = 1 - t^4 smooths (1 - z^2)^power at the stellar limb.
    const density = t => 4 * t ** (3 + 4 * power) * (2 - t ** 4) ** power;
    const step = 1 / LIMB_TABLE_STEPS;
    const slopes = [0];
    const integrals = [0];
    for (let i = 1; i <= LIMB_TABLE_STEPS; i += 1) {
      slopes[i] = density(i * step);
      integrals[i] = integrals[i - 1]
        + step * (slopes[i - 1] + 4 * density((i - 0.5) * step) + slopes[i]) / 6;
    }
    return z => {
      const position = Math.sqrt(Math.sqrt(Math.max(0, 1 - Math.abs(z)))) * LIMB_TABLE_STEPS;
      const i = Math.min(LIMB_TABLE_STEPS - 1, Math.floor(position));
      const t = position - i;
      const start = integrals[i];
      const end = integrals[i + 1];
      const tail = lerp(start, end, t * t * (3 - 2 * t))
        + step * t * (1 - t) * ((1 - t) * slopes[i] - t * slopes[i + 1]);
      return Math.sign(z) * (integrals[LIMB_TABLE_STEPS] - tail);
    };
  }
  const halfMuPrimitive = fractionalLimbPrimitive(0.25);
  const threeHalfMuPrimitive = fractionalLimbPrimitive(0.75);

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

  /* Intersect each polygon with a horizontal slice and union opaque spans. */
  function rebuildMask() {
    state.maskRows = [];
    state.maskArea = 0;
    state.maskHalfWidth = 0;
    const step = 2 / MASK_ROWS;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const boundary of state.boundaries) {
      for (const { x, y } of boundary) {
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
        state.maskHalfWidth = Math.max(state.maskHalfWidth, Math.abs(x));
      }
    }
    for (let row = Math.floor(minY / step); row < Math.ceil(maxY / step); row += 1) {
      const y = (row + 0.5) * step;
      const intervals = [];
      for (const boundary of state.boundaries) {
        const crossings = [];
        for (let i = 0, j = boundary.length - 1; i < boundary.length; j = i, i += 1) {
          const a = boundary[j];
          const b = boundary[i];
          if ((a.y > y) !== (b.y > y)) crossings.push(lerp(a.x, b.x, (y - a.y) / (b.y - a.y)));
        }
        crossings.sort((a, b) => a - b);
        for (let i = 0; i + 1 < crossings.length; i += 2) {
          intervals.push([crossings[i], crossings[i + 1]]);
        }
      }
      intervals.sort((a, b) => a[0] - b[0]);
      const spans = [];
      for (const [left, right] of intervals) {
        const last = spans.at(-1);
        if (last && left <= last[1]) last[1] = Math.max(last[1], right);
        else spans.push([left, right]);
      }
      if (spans.length) {
        state.maskRows.push({ y, spans });
        for (const [left, right] of spans) state.maskArea += (right - left) * step;
      }
    }
    state.maskDirty = false;
  }

  /* Trajectory: straight chord at signed height y, in stellar radii. */
  function trajectoryY() {
    return state.mirrored ? state.b : -state.b;
  }

  function trajectoryX(phase) {
    const edge = trajectoryEdge();
    return lerp(-edge, edge, phase);
  }

  function defaultTrajectoryEdge() {
    return 1.34 + state.scale * 1.35;
  }

  function trajectoryEdge() {
    return Math.max(defaultTrajectoryEdge(), 1.1 + state.maskHalfWidth * state.scale * state.width);
  }

  /* Phase 0..1 spans the full sampling window, including out-of-transit flux. */
  function transitWindowDays() {
    return 0.25 / state.speed * (trajectoryEdge() / defaultTrajectoryEdge());
  }

  function phaseToTime(phase) {
    return (phase - 0.5) * transitWindowDays();
  }

  function makeFluxModel() {
    const { scale, u1, u2 } = state;
    const nonlinear = state.limbLaw === "nonlinear";
    const [a1, a2, a3, a4] = nonlinear ? state.claret : [0, u1 + 2 * u2, 0, -u2];
    const constant = nonlinear ? 1 - a1 - a2 - a3 - a4 : 1 - u1 - u2;
    const horizontalScale = scale * state.width;
    const radiusSquared = luminousRadius() ** 2;
    const y0 = trajectoryY();
    const orientation = state.mirrored ? -1 : 1;
    const rows = [];
    for (const { y, spans } of state.maskRows) {
      const ySquared = (y0 + orientation * y * scale) ** 2;
      if (ySquared >= radiusSquared) continue;
      const hSquared = 1 - ySquared;
      const h = Math.sqrt(hSquared);
      const limbX = Math.sqrt(radiusSquared - ySquared);
      const halfWeight = a1 * h * Math.sqrt(h);
      const threeHalfWeight = a3 * hSquared * Math.sqrt(h);
      rows.push({
        hSquared, h, limbX, halfWeight, threeHalfWeight,
        spans: spans.map(([a, b]) => [a * horizontalScale, b * horizontalScale])
      });
    }
    const weight = 2 * scale / MASK_ROWS / state.totalStellarFlux;
    return centerX => {
      let blocked = 0;
      for (const { hSquared, h, limbX, halfWeight, threeHalfWeight, spans } of rows) {
        for (const [a, b] of spans) {
          const left = Math.max(-limbX, centerX + a);
          const right = Math.min(limbX, centerX + b);
          if (left >= right) continue;
          // Integrate each intensity term over the stellar-limb-clipped span.
          const width = right - left;
          blocked += width * (constant + a4 * (hSquared - (right ** 2 + right * left + left ** 2) / 3));
          if (a2 !== 0) {
            const leftMu = Math.sqrt(Math.max(0, hSquared - left ** 2));
            const rightMu = Math.sqrt(Math.max(0, hSquared - right ** 2));
            const arc = Math.asin(clamp(right / h, -1, 1)) - Math.asin(clamp(left / h, -1, 1));
            blocked += a2 * (right * rightMu - left * leftMu + hSquared * arc) / 2;
          }
          if (halfWeight !== 0) blocked += halfWeight * (halfMuPrimitive(right / h) - halfMuPrimitive(left / h));
          if (threeHalfWeight !== 0) {
            blocked += threeHalfWeight * (threeHalfMuPrimitive(right / h) - threeHalfMuPrimitive(left / h));
          }
        }
      }
      return clamp(1 - blocked * weight, 0, 1);
    };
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

  // Integrate the linearly interpolated flux deficit, zero outside the window.
  function deficitIntegral(phase) {
    if (phase <= 0) return 0;
    if (phase >= 1) return state.curveIntegral.at(-1);
    const index = phase * (state.curve.length - 1);
    const left = Math.floor(index);
    const width = (index - left) / (state.curve.length - 1);
    return state.curveIntegral[left] + width * (1 - (state.curve[left].flux + fluxAtPhase(phase)) / 2);
  }

  function exposureModelAt(phase, width) {
    if (width < Number.EPSILON * 64) return fluxAtPhase(phase);
    if (phase <= -width / 2 || phase >= 1 + width / 2) return 1;
    const left = deficitIntegral(phase - width / 2);
    const right = deficitIntegral(phase + width / 2);
    return clamp(1 - (right - left) / width, 0, 1);
  }

  function exposureDays() {
    return state.finiteExposure ? state.cadenceSec / SECONDS_PER_DAY : 0;
  }

  function makeObserver(seed) {
    const gauss = makeGaussian(mulberry32(seed));
    const sigma = state.noisePpm / 1e6;
    const width = exposureDays() / transitWindowDays();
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

  function repeatExportWarning() {
    if (!state.repeat) return "";
    const period = periodInput.valueAsNumber;
    if (!Number.isFinite(period) || period < Number(periodInput.min)) {
      return `Enter a repeat period of at least ${periodInput.min} days.`;
    }
    const first = state.curve.findIndex(point => point.flux < 1);
    if (first < 0) return "";
    const last = state.curve.findLastIndex(point => point.flux < 1);
    // Linear interpolation extends the dip to its adjacent baseline samples.
    const start = state.curve[Math.max(0, first - 1)].phase;
    const end = state.curve[Math.min(state.curve.length - 1, last + 1)].phase;
    // Nearest-epoch sampling switches at ±period/2. Cover both sides of midtime.
    const minimum = 2 * Math.max(-phaseToTime(start), phaseToTime(end)) + exposureDays();
    if (period > minimum) return "";
    const suggested = (Math.floor(minimum * 10000) + 1) / 10000;
    return `Repeat period is too short to include the full transit. Use ${suggested.toFixed(4)} days or longer, or turn off Repeat transits.`;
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
    state.equivalentRadius = Math.sqrt(state.width * state.maskArea / Math.PI) * state.scale;
    const fluxAt = makeFluxModel();
    state.curve = [];
    state.curveIntegral = [0];
    let minFlux = 1;
    for (let index = 0; index < CURVE_SAMPLES; index += 1) {
      const phase = index / (CURVE_SAMPLES - 1);
      const centerX = trajectoryX(phase);
      const flux = fluxAt(centerX);
      if (index > 0) {
        const meanDeficit = 1 - (state.curve[index - 1].flux + flux) / 2;
        state.curveIntegral.push(state.curveIntegral[index - 1] + meanDeficit / (CURVE_SAMPLES - 1));
      }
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
    state.match = state.target && compareTarget();
    state.dirty = false;
    updateReadouts();
  }

  function parseTarget(source) {
    const lines = source.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const tessHeader = /^#?\s*TBJD\s+normflux\s+error\s+quality$/i;
    if (lines.some(line => tessHeader.test(line))) {
      return parseTessTarget(lines.filter(line => !line.startsWith("#") && !tessHeader.test(line)));
    }
    return parseTargetCsv(lines);
  }

  function parseTargetCsv(lines) {
    const metadata = new Map();
    const data = lines.filter(line => {
      if (!line.startsWith("#")) return true;
      const field = line.match(/^#\s*(\w+):\s*(.*)$/);
      if (field) metadata.set(field[1], field[2]);
      return false;
    });
    if (metadata.get("repeat_transits") === "true") {
      throw new Error("Fold the light curve and export one transit window first.");
    }
    const header = csvFields(data.shift() ?? "").map(field => field.toLowerCase());
    const timeIndex = header.indexOf("time");
    const fluxIndex = header.indexOf("flux");
    const errorIndex = header.indexOf("flux_err");
    if (timeIndex < 0 || fluxIndex < 0) throw new Error("The CSV must have time and flux columns.");

    const points = sortedTargetPoints(data.map((line, index) => {
      const fields = csvFields(line);
      const numberAt = column => fields[column] ? Number(fields[column]) : NaN;
      const time = numberAt(timeIndex);
      const flux = numberAt(fluxIndex);
      if (!Number.isFinite(time) || !Number.isFinite(flux)) {
        throw new Error(`Data row ${index + 1} needs finite time and flux values.`);
      }
      return { time, flux, fluxErr: numberAt(errorIndex) };
    }));
    const exposure = Number(metadata.get("cadence_sec")) / 60;
    return {
      points,
      midtime: points[0].time + (points.at(-1).time - points[0].time) / 2,
      exposure: metadata.get("finite_exposure") === "true" && exposure > 0 && exposure <= 1440 ? exposure : 0
    };
  }

  function sortedTargetPoints(points) {
    if (points.length < 5) throw new Error("At least five samples are needed to compare a transit.");
    points.sort((a, b) => a.time - b.time);
    if (points.some((point, index) => index > 0 && point.time === points[index - 1].time)) {
      throw new Error("Each sample needs a distinct time. Bin duplicate times first.");
    }
    if (!Number.isFinite(points.at(-1).time - points[0].time)) {
      throw new Error("The target times span too large an interval.");
    }
    return points;
  }

  function parseTessTarget(lines) {
    const unflagged = [];
    let flagged = 0;
    for (const [index, line] of lines.entries()) {
      const fields = line.split(/\s+/).map(Number);
      const [time, flux, fluxErr, quality] = fields;
      if (fields.length !== 4 || !Number.isSafeInteger(quality) || quality < 0) {
        throw new Error(`TESS data row ${index + 1} needs a valid quality flag and four columns.`);
      }
      if (quality !== 0) {
        flagged += 1;
        continue;
      }
      if (!fields.every(Number.isFinite) || fluxErr <= 0) {
        throw new Error(`TESS data row ${index + 1} needs finite time and flux and a positive uncertainty.`);
      }
      unflagged.push({ time, flux, fluxErr });
    }
    const points = sortedTargetPoints(unflagged);
    const smooth = smoothedTarget(points);
    const deepest = smooth.reduce((best, point, i) => point.flux < smooth[best].flux ? i : best, 0);
    const threshold = 1 - 0.1 * (1 - smooth[deepest].flux);
    let first = deepest;
    let last = deepest;
    while (first > 0 && smooth[first].flux < threshold) first -= 1;
    while (last < smooth.length - 1 && smooth[last].flux < threshold) last += 1;
    if (first === deepest || last === deepest || smooth[first].flux < threshold || smooth[last].flux < threshold) {
      throw new Error("The deepest TESS dip needs baseline on both sides.");
    }
    const start = points[first].time;
    const end = points[last].time;
    const pad = (end - start) / 2;
    const window = sortedTargetPoints(points.filter(({ time }) => time >= start - pad && time <= end + pad));
    const cadences = window.slice(1).map((point, i) => (point.time - window[i].time) * 1440).sort((a, b) => a - b);
    const median = (cadences[Math.floor((cadences.length - 1) / 2)] + cadences[Math.floor(cadences.length / 2)]) / 2;
    const roundedCadence = Math.round(median * 100) / 100;
    return {
      points: window,
      midtime: start + (end - start) / 2,
      exposure: roundedCadence <= 1440 ? roundedCadence : 0,
      sourceInfo: `deepest dip · TBJD ${window[0].time.toFixed(5)}–${window.at(-1).time.toFixed(5)} · ${flagged} flagged rows skipped`
    };
  }

  function csvFields(line) {
    const fields = [];
    let start = 0;
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      if (line[i] === '"') quoted = !quoted;
      if (line[i] === "," && !quoted) {
        fields.push(line.slice(start, i));
        start = i + 1;
      }
    }
    if (quoted) throw new Error("A quoted CSV field is missing its closing quote.");
    fields.push(line.slice(start));
    return fields.map(field => field.trim().replace(/^"(.*)"$/, "$1").trim());
  }

  function smoothedTarget(points) {
    // A three-point median limits the effect of one noisy sample on the depth.
    return points.map((point, i) => {
      if (i === 0 || i === points.length - 1) return point;
      const flux = [points[i - 1].flux, point.flux, points[i + 1].flux].sort((a, b) => a - b)[1];
      return { time: point.time, flux };
    });
  }

  function targetWindows(points) {
    const smooth = smoothedTarget(points);
    const depth = smooth.reduce((maximum, point) => Math.max(maximum, 1 - point.flux), 0);
    if (depth <= 0 || !Number.isFinite(depth)) return {};
    const outerFlux = 1 - 0.1 * depth;
    const innerFlux = 1 - 0.9 * depth;
    function findCrossing(level, samples) {
      for (let i = 1; i < samples.length; i += 1) {
        const a = samples[i - 1];
        const b = samples[i];
        if (a.flux >= level && b.flux < level) {
          return lerp(a.time, b.time, (level - a.flux) / (b.flux - a.flux));
        }
      }
      return NaN;
    }
    const reverse = smooth.slice().reverse();
    const first = findCrossing(outerFlux, smooth);
    const second = findCrossing(innerFlux, smooth);
    const third = findCrossing(innerFlux, reverse);
    const fourth = findCrossing(outerFlux, reverse);
    // Both baselines must be present to establish the outer contacts.
    if (smooth[0].flux < outerFlux || smooth.at(-1).flux < outerFlux
        || !(first < second && second <= third && third < fourth)) return {};
    return { transit: [first, fourth], ingress: [first, second], egress: [third, fourth] };
  }

  function setTarget(target, label) {
    state.target = target;
    state.candidates = [];
    renderCandidates();
    targetNodes.details.hidden = target === null;
    targetNodes.clear.hidden = target === null;
    compareInput.disabled = target !== null;
    if (target) {
      target.windows = targetWindows(target.points);
      targetNodes.status.textContent = [label, `${target.points.length} samples`, target.sourceInfo].filter(Boolean).join(" · ");
      targetNodes.midtime.value = String(target.midtime);
      targetNodes.exposure.value = String(target.exposure);
      targetNodes.view.value = "full";
    } else {
      targetNodes.status.textContent = "";
    }
    invalidateObservations();
  }

  function compareTarget() {
    const { points, windows } = state.target;
    const midtime = targetNodes.midtime.valueAsNumber;
    const exposure = targetNodes.exposure.valueAsNumber;
    const tolerance = targetNodes.tolerance.valueAsNumber;
    if (![targetNodes.midtime, targetNodes.exposure, targetNodes.tolerance].every(input =>
      Number.isFinite(input.valueAsNumber) && input.validity.valid
    )) return null;
    const windowDays = transitWindowDays();
    const width = exposure / 1440 / windowDays;
    const modelAt = time => exposureModelAt(0.5 + (time - midtime) / windowDays, width);
    const samples = points.map(point => ({ ...point, value: modelAt(point.time) - point.flux }));
    const metrics = {};
    for (const [name, bounds] of Object.entries({ rms: [-Infinity, Infinity], ...windows })) {
      let count = 0;
      let sum = 0;
      for (const { time, value } of samples) {
        if (time < bounds[0] || time > bounds[1]) continue;
        count += 1;
        sum += value ** 2;
      }
      metrics[name] = { count, rms: count ? 1e6 * Math.sqrt(sum / count) : null };
    }
    const chi = samples.every(({ fluxErr }) => Number.isFinite(fluxErr) && fluxErr > 0)
      ? samples.reduce((sum, { value, fluxErr }) => sum + (value / fluxErr) ** 2, 0) / samples.length
      : null;
    const covered = ["rms", "transit", "ingress", "egress"].every(name => metrics[name]?.count > 0);
    const compatible = covered && state.depthPpt > 0
      && Object.values(metrics).every(metric => metric.rms <= tolerance);
    const plot = targetPlot(samples, windows[targetNodes.view.value], midtime, windowDays, exposure, modelAt);
    return { metrics, chi, covered, compatible, midtime, exposure, tolerance, plot };
  }

  function targetPlot(samples, bounds, midtime, windowDays, exposure, modelAt) {
    const first = samples[0].time;
    const last = samples.at(-1).time;
    const pad = bounds ? (bounds[1] - bounds[0]) * 0.25 : 0;
    const start = bounds ? Math.max(first, bounds[0] - pad) : first;
    const end = bounds ? Math.min(last, bounds[1] + pad) : last;
    const source = samples.filter(point => point.time >= start && point.time <= end);
    const halfSupport = windowDays / 2 + exposure / 2880;
    const modelStart = Math.max(start, midtime - halfSupport);
    const modelEnd = Math.min(end, midtime + halfSupport);
    const model = [{ time: start, flux: modelAt(start) }];
    if (modelStart < modelEnd) {
      for (let i = 0; i < CURVE_SAMPLES; i += 1) {
        const time = lerp(modelStart, modelEnd, i / (CURVE_SAMPLES - 1));
        model.push({ time, flux: modelAt(time) });
      }
    }
    model.push({ time: end, flux: modelAt(end) });
    const stride = Math.max(1, Math.ceil(source.length / 650));
    const points = [];
    let residualMax = 0;
    let lowest = 1;
    let highest = 1;
    for (const { flux } of model) {
      lowest = Math.min(lowest, flux);
      highest = Math.max(highest, flux);
    }
    for (const [index, point] of source.entries()) {
      if (index % stride === 0) points.push(point);
      lowest = Math.min(lowest, point.flux);
      highest = Math.max(highest, point.flux);
      residualMax = Math.max(residualMax, Math.abs(point.value));
    }
    return { start, end, points, model, lowest, highest, residualMax, modelAt };
  }

  function shapeClass() {
    if (state.model === "screen") return "Thin closed screen";
    if (state.model === "fragmented") return "Fragmented mask";
    return "Single closed Bézier outline";
  }

  function updateTargetReadouts() {
    const match = state.match;
    curveTitle.textContent = match ? "Target, model and residual"
      : state.compareCircle && state.fit ? "Light curve and fitted-circle residual" : "Simulated light curve";
    if (!state.target) return;
    for (const name of ["rms", "transit", "ingress", "egress"]) {
      const metric = match?.metrics[name];
      targetReadouts[name].textContent = metric?.count
        ? `${metric.rms.toFixed(1)} ppm · ${metric.count}` : "—";
    }
    targetReadouts["chi-row"].hidden = match?.chi == null;
    targetReadouts.chi.textContent = match?.chi?.toPrecision(3) ?? "—";
    const enough = match?.covered;
    targetNodes.match.textContent = !match ? "Enter a valid midtime, exposure and tolerance."
      : state.maskArea === 0 ? "Place at least three anchors to test a closed outline."
      : !enough ? "The target needs sampled ingress and egress to assess compatibility."
      : state.depthPpt === 0 ? "This silhouette produces no dip along the selected chord."
      : match.compatible ? `${shapeClass()} can reproduce this target at the selected tolerance.`
      : `${shapeClass()} exceeds the selected tolerance at these settings.`;
    targetNodes.match.classList.toggle("is-compatible", Boolean(match?.compatible));
    targetNodes.mirror.disabled = state.maskArea === 0;
    targetNodes.mirror.setAttribute("aria-pressed", String(state.mirrored));
    targetNodes.save.disabled = !match?.compatible;
    for (const option of targetNodes.view.options) {
      option.disabled = option.value !== "full" && !state.target.windows[option.value];
    }
  }

  function keepCandidate() {
    refreshSimulation();
    const match = state.match;
    if (!match?.compatible) return;
    const project = serializeProject();
    const { scale, width, limbLaw, claret, u1, u2, b, speed, mirrored } = project.params;
    const limb = limbLaw === "nonlinear" ? claret : [u1, u2];
    const key = JSON.stringify([
      project.model, project.anchors, scale, width, limbLaw, limb, b, speed, mirrored, match.midtime, match.exposure
    ]);
    if (state.candidates.some(candidate => candidate.key === key)) return;
    state.candidates.push({
      key, project, midtime: match.midtime, exposure: match.exposure, tolerance: match.tolerance,
      label: `${shapeClass()}${mirrored ? " (mirrored)" : ""} · width ×${width.toFixed(2)} · speed ${speed.toFixed(2)}`,
      rms: match.metrics.transit.rms, maxRms: Math.max(...Object.values(match.metrics).map(metric => metric.rms))
    });
    renderCandidates();
  }

  function renderCandidates() {
    targetNodes.candidates.replaceChildren();
    targetNodes.candidates.hidden = state.candidates.length === 0;
    for (const [index, candidate] of state.candidates.entries()) {
      const row = document.createElement("li");
      const label = document.createElement("span");
      label.textContent = `${candidate.label} · transit RMS ${candidate.rms.toFixed(1)} ppm · worst RMS ${candidate.maxRms.toFixed(1)} ppm of ${candidate.tolerance} ppm allowed`;
      const restore = document.createElement("button");
      restore.type = "button";
      restore.className = "button button-secondary";
      restore.textContent = `Load shape ${index + 1}`;
      restore.addEventListener("click", () => {
        targetNodes.midtime.value = String(candidate.midtime);
        targetNodes.exposure.value = String(candidate.exposure);
        targetNodes.tolerance.value = String(candidate.tolerance);
        restoreProject(candidate.project);
      });
      row.append(label, restore);
      targetNodes.candidates.append(row);
    }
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

    const disk = ctx.createRadialGradient(x, y, 0, x, y, radius);
    const peak = state.limbLaw === "nonlinear" ? state.claretPeak : Math.max(1, limbIntensity(0));
    for (let index = 0; index <= 24; index += 1) {
      const r = 1 - (1 - index / 24) ** 2;
      const intensity = Math.max(0, limbIntensity(Math.sqrt(1 - r * r))) / peak;
      const rgb = [255, 249, 198].map(value => Math.round(value * (0.10 + 0.90 * intensity)));
      disk.addColorStop(r, `rgb(${rgb.join(", ")})`);
    }
    ctx.fillStyle = disk;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, TAU);
    ctx.fill();

    if (state.b > 0.02) {
      const chordY = y - trajectoryY() * radius;
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = "rgba(97,216,228,0.5)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x - radius * 1.5, chordY);
      ctx.lineTo(x + radius * 1.5, chordY);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  function drawShape(ctx, centerX, centerY, radius) {
    if (state.boundaries.length === 0) return;
    ctx.save();
    ctx.translate(centerX, centerY - trajectoryY() * radius);
    ctx.scale(radius * state.scale * state.width, (state.mirrored ? 1 : -1) * radius * state.scale);
    ctx.fillStyle = "#040706";
    ctx.strokeStyle = "rgba(96, 211, 159, 0.92)";
    ctx.lineWidth = 0.018 / state.scale;
    for (const boundary of state.boundaries) {
      ctx.beginPath();
      ctx.moveTo(boundary[0].x, boundary[0].y);
      for (let index = 1; index < boundary.length; index += 1) {
        ctx.lineTo(boundary[index].x, boundary[index].y);
      }
      ctx.closePath();
      ctx.fill("evenodd");
      ctx.stroke();
    }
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
      const y = geom.starY + (state.mirrored ? 1 : -1) * anchor.y * radius;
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
    ctx.fillText("Bezier occulter", width - 26, 32);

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
    const match = state.match;
    const showCircle = !state.target && state.compareCircle && state.fit;
    const showResidual = Boolean(match || showCircle);
    const left = 56;
    const right = width - 24;
    const top = 30;
    const mainBottom = showResidual ? height * 0.58 : height - 65;
    const residualTop = mainBottom + 62;
    const residualBottom = height - 42;
    let lowest = match ? match.plot.lowest : 1 - state.depthPpt / 1000;
    let highest = match ? match.plot.highest : 1;
    if (!match) {
      for (const { flux } of state.observedCurve) {
        lowest = Math.min(lowest, flux);
        highest = Math.max(highest, flux);
      }
    }
    if (showCircle) {
      for (const { flux } of state.circleCurve) lowest = Math.min(lowest, flux);
    }
    const span = Math.max(match ? 0.0001 : 0.01, highest - lowest);
    const fluxMin = lowest - span * 0.095;
    const fluxMax = highest + span * 0.06;
    const fluxDigits = span < 0.002 ? 5 : span < 0.02 ? 4 : 3;
    const residualMax = match
      ? Math.max(0.000005, match.plot.residualMax * 1.1)
      : Math.max(0.002, ...state.residuals.map(point => Math.abs(point.value) * 1.1));

    function xFor(phase) {
      return left + phase * (right - left);
    }

    function timeFraction(time) {
      return (time - match.plot.start) / (match.plot.end - match.plot.start);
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
      ctx.fillText(lerp(fluxMax, fluxMin, fraction).toFixed(fluxDigits), left - 6, y);
    }
    ctx.textAlign = "center";
    for (let index = 0; index <= 8; index += 1) {
      const phase = index / 8;
      const x = xFor(phase);
      ctx.beginPath();
      ctx.moveTo(x, top);
      ctx.lineTo(x, mainBottom);
      ctx.stroke();
      if (index % 2 === 0) {
        const days = match
          ? lerp(match.plot.start, match.plot.end, phase) - match.midtime : phaseToTime(phase);
        ctx.fillText((24 * days).toFixed(match && targetNodes.view.value !== "full" ? 2 : 1), x, mainBottom + 12);
      }
      if (showResidual) {
        ctx.beginPath();
        ctx.moveTo(x, residualTop);
        ctx.lineTo(x, residualBottom);
        ctx.stroke();
      }
    }
    ctx.fillText(match ? "Hours from target midtime" : "Hours from window midpoint", (left + right) / 2, mainBottom + 29);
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
    (match ? match.plot.model : state.curve).forEach((point, index) => {
      const x = xFor(match ? timeFraction(point.time) : point.phase);
      const y = yFor(point.flux);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    if (match) {
      ctx.fillStyle = "#61d8e4";
      for (const point of match.plot.points) {
        ctx.beginPath();
        ctx.arc(xFor(timeFraction(point.time)), yFor(point.flux), 2.5, 0, TAU);
        ctx.fill();
      }
    } else if (state.noisePpm > 0 || state.finiteExposure) {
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

    const time = match ? match.midtime + phaseToTime(state.phase) : 0;
    const marker = match ? timeFraction(time) : state.phase;
    if (marker >= 0 && marker <= 1) {
      ctx.fillStyle = "#f2745f";
      ctx.beginPath();
      ctx.arc(xFor(marker), yFor(match ? match.plot.modelAt(time) : fluxAtPhase(state.phase)), 5, 0, TAU);
      ctx.fill();
    }

    ctx.fillStyle = "rgba(244,240,230,0.62)";
    ctx.font = "800 12px Inter, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("Relative flux", left, 18);
    ctx.fillStyle = "rgba(96,211,159,0.9)";
    ctx.fillText(match ? "Shape model" : "Bézier model", left, height - 14);
    if (match) {
      ctx.fillStyle = "#61d8e4";
      ctx.textAlign = "right";
      ctx.fillText("Target samples", right, height - 14);
    } else if (showCircle) {
      ctx.fillStyle = "rgba(242,116,95,0.85)";
      ctx.textAlign = "right";
      ctx.fillText("Fitted circle", right, height - 14);
    }

    if (showResidual) {
      ctx.strokeStyle = "rgba(233,200,92,0.42)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(left, residualYFor(0));
      ctx.lineTo(right, residualYFor(0));
      ctx.stroke();

      ctx.strokeStyle = "#e9c85c";
      ctx.lineWidth = 2;
      ctx.fillStyle = "#e9c85c";
      if (match) {
        for (const { time, value } of match.plot.points) {
          ctx.beginPath();
          ctx.arc(xFor(timeFraction(time)), residualYFor(value), 2, 0, TAU);
          ctx.fill();
        }
      } else {
        ctx.beginPath();
        state.residuals.forEach((point, index) => {
          const x = xFor(point.phase);
          const y = residualYFor(point.value);
          if (index === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
        const activeResidual = state.residuals[Math.round(state.phase * (state.residuals.length - 1))];
        ctx.beginPath();
        ctx.arc(xFor(activeResidual.phase), residualYFor(activeResidual.value), 4, 0, TAU);
        ctx.fill();
      }
      ctx.textAlign = "left";
      ctx.fillText(match ? "Shape model − target" : "Circle − Bézier residual", left, residualTop - 8);
      ctx.textAlign = "right";
      ctx.fillText(match ? `±${(residualMax * 1e6).toFixed(0)} ppm` : `±${(residualMax * 1000).toFixed(1)} ppt`, right, residualTop - 8);
    }
  }

  function setBoundaries(boundaries) {
    state.boundaries = boundaries.filter(boundary => boundary.length >= 3);
    state.maskDirty = true;
    invalidateCurve();
  }

  function setModel(model, importedAnchors) {
    state.model = model;
    state.mirrored = false;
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
    widthValue.textContent = state.width.toFixed(2);
    speedValue.textContent = state.speed.toFixed(2);
    const limb = state.limbLaw === "nonlinear" ? "Claret nonlinear"
      : `u1 ${state.u1.toFixed(2)} · u2 ${state.u2.toFixed(2)}`;
    statsLabel.textContent = `Equivalent Rp/R* ${state.equivalentRadius.toFixed(3)} · ${limb} · y/R* ${trajectoryY().toFixed(2)}`;
    updateLimbNote();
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
      : "Shadow across stellar disk";

    const sampling = state.repeat ? repeatSampling() : null;
    const warning = repeatExportWarning();
    repeatWarning.textContent = warning;
    downloadButton.disabled = Boolean(warning);
    if (warning) periodInput.setAttribute("aria-invalid", "true");
    else periodInput.removeAttribute("aria-invalid");
    sumNodes.duration.textContent = sampling
      ? `${sampling.spanDays} d`
      : `${(transitWindowDays() * 24).toFixed(2)} h`;
    sumNodes.cadence.textContent = `${state.cadenceSec / 60} min`;
    sumNodes.points.textContent = warning ? "—" : String(sampling ? sampling.count : state.observedCurve.length);
    sumNodes.depth.textContent = `${state.depthPpt.toFixed(1)} ppt`;
    sumNodes.rp.textContent = state.equivalentRadius.toFixed(4);
    sumNodes.fitRp.textContent = state.fit ? state.fit.p.toFixed(4) : "—";
    sumNodes.fitB.textContent = state.fit ? state.fit.b.toFixed(3) : "—";
    sumNodes.rms.textContent = state.fit ? `${state.fit.rmsPpt.toFixed(2)} ppt` : "—";
    updateTargetReadouts();
  }

  function updateLimbNote() {
    const nonlinear = state.limbLaw === "nonlinear";
    const invalid = nonlinear && claretInputs.some(input => input.getAttribute("aria-invalid") === "true");
    const intensity = `Limb intensity is ${(100 * limbIntensity(0)).toFixed(0)}% of the center.`;
    let message = intensity;
    if (nonlinear) {
      const sum = claretSum(claretInputs.map(input => input.valueAsNumber));
      if (Number.isFinite(sum)) {
        const rounded = Number(sum.toPrecision(12));
        const displayed = rounded === 1 ? sum : rounded;
        message = `Coefficient sum ${displayed} (must be below 1).`;
        if (sum < 1) {
          message += invalid ? " The profile must have nonnegative intensity across the disk." : ` ${intensity}`;
        }
      } else {
        message = "Enter four finite coefficients whose sum is below 1.";
      }
      if (invalid) message += " The curve uses the last valid values.";
    } else if (state.u1 + state.u2 > 1 + 1e-12) {
      message = "Intensity reaches zero inside the stellar limb for these coefficients.";
    } else if (state.u1 + 2 * state.u2 < -1e-12) {
      message = "These coefficients brighten the outer limb.";
    }
    limbNote.classList.toggle("is-invalid", invalid);
    if (limbNote.textContent !== message) limbNote.textContent = message;
  }

  function syncLimbFields() {
    limbLawInput.value = state.limbLaw;
    const nonlinear = state.limbLaw === "nonlinear";
    for (const field of limbFields) field.hidden = field.hasAttribute("data-limb-nonlinear") !== nonlinear;
    for (const [index, input] of claretInputs.entries()) {
      input.value = String(state.claret[index]);
      input.removeAttribute("aria-invalid");
    }
  }

  function addCustomAnchor(event) {
    if (state.model !== "custom") return;
    const rect = stageCanvas.getBoundingClientRect();
    const { width, height } = rect;
    const geom = stageGeometry(width, height);
    const radius = customEditorRadius(geom);
    const x = (event.clientX - rect.left - geom.starX) / radius;
    const y = (state.mirrored ? 1 : -1) * (event.clientY - rect.top - geom.starY) / radius;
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
      version: 4,
      mission: "tarang",
      quarter: 666,
      model: state.model,
      anchors: state.model === "custom" ? state.customAnchors : state.anchors,
      boundaries: state.boundaries,
      params: {
        scale: state.scale,
        width: state.width,
        u1: state.u1,
        u2: state.u2,
        limbLaw: state.limbLaw,
        claret: state.claret,
        b: state.b,
        mirrored: state.mirrored,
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
    if (repeatExportWarning()) return null;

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
    const limb = state.limbLaw === "nonlinear"
      ? `nonlinear ${state.claret.map((value, i) => `a${i + 1}=${value}`).join(" ")}`
      : `quadratic u1=${state.u1.toFixed(4)} u2=${state.u2.toFixed(4)}`;
    const headerLines = [
      "# Bezier Transit Simulator light curve (Project Tarang)",
      `# generated: ${new Date().toISOString()}`,
      `# mission: tarang`,
      `# quarter: 666`,
      `# model: ${state.modelName}`,
      `# structure_scale: ${state.scale.toFixed(4)}`,
      `# structure_width_multiplier: ${state.width.toFixed(4)}`,
      `# rp_over_rstar_geometric: ${state.equivalentRadius.toFixed(6)}`,
      `# rp_over_rstar_fitted_circle: ${state.fit ? state.fit.p.toFixed(6) : "n/a"}`,
      `# impact_parameter_fitted: ${state.fit ? state.fit.b.toFixed(4) : "n/a"}`,
      `# limb_darkening: ${limb}`,
      `# impact_parameter_b: ${state.b.toFixed(4)}`,
      `# chord_y_rstar: ${trajectoryY().toFixed(4)}`,
      `# mirrored_silhouette: ${state.mirrored}`,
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
    if (rows) downloadText("bezier_lightcurve.csv", buildCsv(rows));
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
    const limbLaw = params.limbLaw ?? "quadratic";
    if (limbLaw !== "quadratic" && limbLaw !== "nonlinear") {
      throw new Error("Unknown limb-darkening law.");
    }
    let claret = params.claret ?? defaultClaret;
    let peak = claretPeak(claret);
    if (peak === null && limbLaw === "quadratic" && claretPeak(claret, false) !== null) {
      // Older quadratic projects could store an inactive zero-limb-intensity profile.
      claret = defaultClaret;
      peak = claretPeak(claret);
    }
    if (peak === null) {
      throw new Error("Invalid Claret coefficients. Their sum must be below 1 and the intensity must be nonnegative across the disk.");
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
    widthInput.value = String(Number.isFinite(params.width) ? params.width : 1);
    state.width = widthInput.valueAsNumber;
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
    state.limbLaw = limbLaw;
    state.claret = claret;
    state.claretPeak = peak;
    syncLimbFields();

    if (model === "custom") state.customAnchors = anchors;
    setModel(model, model === "random" && anchors.length >= 3 ? anchors : undefined);
    state.mirrored = params.mirrored === true;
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

  let latestTargetImport = 0;
  targetNodes.load.addEventListener("click", () => targetNodes.file.click());
  targetNodes.file.addEventListener("change", async () => {
    const file = targetNodes.file.files?.[0];
    if (!file) return;
    const id = ++latestTargetImport;
    targetNodes.file.value = "";
    try {
      if (file.size > 2_000_000) throw new Error("Use a target file under 2 MB.");
      const source = await file.text();
      if (id !== latestTargetImport) return;
      setTarget(parseTarget(source), file.name);
    } catch (error) {
      if (id === latestTargetImport) targetNodes.status.textContent = `Could not load target. ${error.message}`;
    }
  });
  targetNodes.capture.addEventListener("click", () => {
    refreshSimulation();
    const points = state.observedCurve.map(({ time, model }) => ({ time, flux: model }));
    if (points.length < 5 || state.depthPpt === 0) {
      targetNodes.status.textContent = "Simulate a transit with at least five samples to use it as a target.";
      return;
    }
    latestTargetImport += 1;
    const exposure = state.finiteExposure ? state.cadenceSec / 60 : 0;
    setTarget({ points, midtime: 0, exposure }, `Simulated target · ${state.modelName}`);
  });
  targetNodes.clear.addEventListener("click", () => {
    latestTargetImport += 1;
    setTarget(null);
  });
  for (const input of [targetNodes.midtime, targetNodes.exposure, targetNodes.tolerance]) {
    input.addEventListener("input", invalidateObservations);
  }
  targetNodes.view.addEventListener("change", invalidateObservations);
  targetNodes.mirror.addEventListener("click", () => {
    state.mirrored = !state.mirrored;
    invalidateCurve();
  });
  targetNodes.save.addEventListener("click", keepCandidate);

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

  widthInput.addEventListener("input", () => {
    state.width = Number(widthInput.value);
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

  limbLawInput.addEventListener("change", () => {
    state.limbLaw = limbLawInput.value;
    syncLimbFields();
    invalidateCurve();
  });

  for (const input of claretInputs) {
    input.addEventListener("input", () => {
      const coefficients = claretInputs.map(field => field.valueAsNumber);
      const peak = claretPeak(coefficients);
      for (const field of claretInputs) field.setAttribute("aria-invalid", String(peak === null));
      if (peak === null) {
        updateLimbNote();
        return;
      }
      state.claret = coefficients;
      state.claretPeak = peak;
      invalidateCurve();
    });
  }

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
    if (Number.isFinite(value) && value >= Number(periodInput.min)) {
      state.periodDays = value;
    }
    invalidateObservations();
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
    invalidateObservations();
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
