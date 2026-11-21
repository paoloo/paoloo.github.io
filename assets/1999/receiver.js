/* Small, local embellishments; the page's content and navigation work without JS. */
(() => {
  'use strict';

  const clock = document.getElementById('utc-clock');
  function updateClock() {
    const utc = new Date().toISOString().slice(11, 19);
    clock.textContent = `${utc} UTC / SOL III`;
    clock.dateTime = new Date().toISOString();
  }
  updateClock();
  setInterval(updateClock, 1000);

  // The wall: the page's name hashed into a glitched byte plot. Same seed, same picture.
  document.querySelectorAll('canvas[data-seed]').forEach(wall => {
    try {
      const W = 1600, H = 360, g = wall.getContext('2d');
      wall.width = W; wall.height = H;
      const seed = wall.dataset.seed;
      let h = 2166136261;
      for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;
      const rnd = () => { h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; };
      const pick = a => a[Math.floor(rnd() * a.length)];
      const K = '#000', WH = '#f2f2f2', PAL = ['#b8f28a', '#3fa34d', '#ff6b5a', '#8a1c1c', '#d9c36a', '#5a3d8a', '#78c8ff'];
      const t1 = pick(PAL), t2 = pick(PAL);
      const colour = (b, thin) => {
        if (b === 0 || (thin > 1 && (b * 31 + (b >> 2)) % thin)) return K;
        if (b < 0x30) return b & 1 ? K : t1;
        if (b < 0x7f) return b & 4 ? WH : K;      // printable ascii reads as white noise
        if (b < 0xa0) return b & 2 ? '#ff6b5a' : K;
        if (b < 0xc0) return b & 8 ? t2 : K;
        if (b < 0xe0) return b & 1 ? '#3fa34d' : K;
        return b & 16 ? '#b8f28a' : K;
      };
      g.fillStyle = K; g.fillRect(0, 0, W, H);
      for (let sx = 0; sx < W;) {
        const sw = pick([60, 100, 160, 220, 300]), bs = pick([2, 3, 4, 4, 6, 8, 12]), st = pick([1, 1, 2, 3]), thin = pick([1, 2, 2, 3, 4, 6]);
        for (let y = 0; y < H; y += bs * st) for (let cx = 0; cx * bs < sw; cx++) {
          const c = colour(Math.floor(rnd() * 256), thin);
          if (c !== K) { g.fillStyle = c; g.fillRect(sx + cx * bs, y, bs, bs * st); }
        }
        sx += sw;
      }
      // tear horizontal bands sideways, like a bad VHS tracking line
      for (let y = 0; y < H;) {
        const bh = pick([2, 4, 6, 10, 24, 60]);
        if (rnd() < .5) {
          const shift = Math.floor(rnd() * 400) - 200;
          g.drawImage(wall, 0, y, W, bh, shift, y, W, bh);
          g.drawImage(wall, 0, y, W, bh, shift + (shift < 0 ? W : -W), y, W, bh);
        }
        y += bh;
      }
      for (let i = 0; i < 6; i++) { g.fillStyle = pick([K, K, K, K, t1, WH]); g.fillRect(Math.floor(rnd() * W), Math.floor(rnd() * H), pick([40, 80, 140]), pick([80, 140, 220])); }
      // a faint sigil burned into the noise
      g.strokeStyle = 'rgba(0,0,0,.85)'; g.lineWidth = 10;
      const cx = W * .78, cy = H * .5, r = H * .36;
      g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
      g.beginPath();
      for (let k = 0; k <= 5; k++) { const a = -Math.PI / 2 + k * 4 * Math.PI / 5; g[k ? 'lineTo' : 'moveTo'](cx + r * Math.cos(a), cy + r * Math.sin(a)); }
      g.stroke();
    } catch {
      // a black wall is fine
    }
  });

  // Light up the strip link for the section in view.
  const stripLinks = [...document.querySelectorAll('.strip a[href^="#"]:not(.name)')];
  if ('IntersectionObserver' in window && stripLinks.length) {
    const observer = new IntersectionObserver(entries => {
      entries.forEach(entry => {
        if (!entry.isIntersecting) return;
        stripLinks.forEach(a => a.classList.toggle('here', a.getAttribute('href') === `#${entry.target.id}`));
      });
    }, { rootMargin: '-45% 0px -50% 0px' });
    stripLinks.forEach(a => { const target = document.querySelector(a.getAttribute('href')); if (target) observer.observe(target); });
  }

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const buttonImages = [...document.querySelectorAll('.button-wall img')];
  const stillFrames = new Map();
  let motionPaused = reducedMotion.matches;

  // Capture each GIF's first decoded frame to respect reduced-motion settings.
  // Original animated files remain untouched.
  function captureStill(img) {
    if (stillFrames.has(img)) return;
    try {
      const frame = document.createElement('canvas');
      frame.width = img.naturalWidth;
      frame.height = img.naturalHeight;
      const context = frame.getContext('2d');
      if (!context || !frame.width || !frame.height) return;
      context.drawImage(img, 0, 0);
      stillFrames.set(img, { animated: img.src, still: frame.toDataURL('image/png') });
      if (motionPaused) img.src = stillFrames.get(img).still;
    } catch {
      // Navigation and content remain available if image decoding is blocked.
    }
  }
  buttonImages.forEach(img => {
    if (img.complete && img.naturalWidth) captureStill(img);
    else img.addEventListener('load', () => captureStill(img), { once: true });
  });

  function updateMotion() {
    document.body.classList.toggle('motion-paused', motionPaused);
    stillFrames.forEach((frames, img) => { img.src = motionPaused ? frames.still : frames.animated; });
  }
  reducedMotion.addEventListener('change', event => {
    motionPaused = event.matches;
    updateMotion();
  });
  updateMotion();

  // An explicitly synthetic waterfall: deterministic noise and a drifting tone.
  const canvas = document.getElementById('waterfall');
  const context = canvas.getContext('2d');
  const retune = document.getElementById('retune');
  if (!context) return;
  const frequencies = ['1420.405 MHz', '1665.402 MHz', '1667.359 MHz'];
  let band = 0;
  function drawWaterfall() {
    const { width, height } = canvas;
    const pixels = context.createImageData(width, height);
    let seed = 1999 + band * 7919;
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let y = 0; y < height; y++) {
      const signalX = width * (.34 + band * .12) + y * (.12 - band * .09);
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4;
        const distance = Math.abs(x - signalX);
        let energy = random() * .27;
        if (distance < 2.5) energy += .6 + random() * .25;
        else if (distance < 6) energy += .16;
        if (y % 37 < 2) energy += random() * .1;
        if (y % 4 === 0) energy *= .7;
        pixels.data[offset] = 8 + energy * 153;
        pixels.data[offset + 1] = 14 + energy * 188;
        pixels.data[offset + 2] = 7 + energy * 89;
        pixels.data[offset + 3] = 255;
      }
    }
    context.putImageData(pixels, 0, 0);
    document.getElementById('receiver-frequency').textContent = frequencies[band];
    canvas.setAttribute('aria-label', `Synthetic radio waterfall illustration at ${frequencies[band]}. Not live telescope data.`);
  }
  drawWaterfall();
  retune.hidden = false;
  retune.addEventListener('click', () => {
    band = (band + 1) % frequencies.length;
    drawWaterfall();
  });
})();
