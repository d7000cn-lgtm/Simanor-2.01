if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}

const canvas = document.getElementById('game-canvas');
const ctx = canvas.getContext('2d');
ctx.imageSmoothingEnabled = false;

const STATES = ['red', 'flashing_yellow', 'green']; // 0=אדום, 1=צהוב מהבהב, 2=ירוק
const BEST_KEY = 'simanor_best_v2';

const state = {
  mode: 'intersection', // intersection | roundabout | interchange
  paused: false,
  nsSignal: 2,
  ewSignal: 0,
  score: 0,
  best: Number(localStorage.getItem(BEST_KEY) || 0),
  crashes: 0,
  level: 1,
  cars: [],
  sparks: [],
  spawnTimer: 0,
  lastBeep: 0,
  audioCtx: null,
};

const hud = {
  level: document.getElementById('hud-level'),
  score: document.getElementById('hud-score'),
  best: document.getElementById('hud-best'),
  crashes: document.getElementById('hud-crashes'),
  load: document.getElementById('dial-load'),
  flow: document.getElementById('dial-flow'),
  speed: document.getElementById('dial-speed'),
  needleLoad: document.getElementById('needle-load'),
  needleSpeed: document.getElementById('needle-speed'),
  ledNs: document.getElementById('led-ns'),
  ledEw: document.getElementById('led-ew'),
  thumbNs: document.getElementById('lever-ns-thumb'),
  thumbEw: document.getElementById('lever-ew-thumb'),
};

function beep(freq = 520, duration = 0.06) {
  const now = performance.now();
  if (now - state.lastBeep < 260) return; // מונע צפצוף ברצף בזמן גרירה
  state.lastBeep = now;
  try {
    state.audioCtx = state.audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const osc = state.audioCtx.createOscillator();
    const gain = state.audioCtx.createGain();
    osc.type = 'square';
    osc.frequency.value = freq;
    gain.gain.value = 0.04;
    osc.connect(gain).connect(state.audioCtx.destination);
    osc.start();
    osc.stop(state.audioCtx.currentTime + duration);
  } catch (_) {}
}

function setSignal(axis, nextIdx, playSound = true) {
  const idx = ((nextIdx % 3) + 3) % 3;
  if (axis === 'ns') state.nsSignal = idx;
  else state.ewSignal = idx;
  if (playSound) beep(idx === 2 ? 660 : idx === 1 ? 480 : 320);
  syncControls();
}

function syncControls() {
  const mapLed = (el, idx) => {
    el.className = 'led ' + (idx === 2 ? 'green' : idx === 1 ? 'yellow' : 'red');
  };
  mapLed(hud.ledNs, state.nsSignal);
  mapLed(hud.ledEw, state.ewSignal);
  hud.thumbNs.style.top = `${54 - state.nsSignal * 27}px`;
  hud.thumbEw.style.top = `${54 - state.ewSignal * 27}px`;
}

function bindLever(trackId, axis) {
  const track = document.getElementById(trackId);
  let dragging = false;
  let moved = false;
  let startY = 0;

  track.addEventListener('pointerdown', (e) => {
    dragging = true;
    moved = false;
    startY = e.clientY;
    track.setPointerCapture(e.pointerId);
  });

  track.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    if (Math.abs(e.clientY - startY) > 10) moved = true;
    const rect = track.getBoundingClientRect();
    const ratio = 1 - Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    const target = ratio > 0.66 ? 2 : ratio > 0.33 ? 1 : 0;
    if ((axis === 'ns' ? state.nsSignal : state.ewSignal) !== target) {
      setSignal(axis, target, true);
    }
  });

  const finish = () => {
    if (!dragging) return;
    dragging = false;
    if (!moved) {
      const cur = axis === 'ns' ? state.nsSignal : state.ewSignal;
      setSignal(axis, cur + 1, true);
    }
  };

  track.addEventListener('pointerup', finish);
  track.addEventListener('pointercancel', finish);
}

bindLever('lever-ns-track', 'ns');
bindLever('lever-ew-track', 'ew');
document.getElementById('btn-ns-cycle').addEventListener('click', () => setSignal('ns', state.nsSignal + 1));
document.getElementById('btn-ew-cycle').addEventListener('click', () => setSignal('ew', state.ewSignal + 1));

document.querySelectorAll('.mode-btn[data-mode]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.mode = btn.dataset.mode;
    document.querySelectorAll('.mode-btn[data-mode]').forEach((b) => b.classList.toggle('active', b === btn));
    state.cars = [];
  });
});

document.getElementById('btn-pause').addEventListener('click', (e) => {
  state.paused = !state.paused;
  e.target.textContent = state.paused ? 'המשך' : 'השהה';
});

function spawnCar() {
  const dirs = ['N', 'S', 'E', 'W'];
  const dir = dirs[Math.floor(Math.random() * dirs.length)];
  const r = Math.random();
  const kind = r < 0.12 ? 'ambulance' : r < 0.22 ? 'fire' : 'car';
  const speedBase = kind === 'ambulance' ? 88 : kind === 'fire' ? 82 : 58 + state.level * 3;
  const color = kind === 'ambulance' ? '#f8fafc' : kind === 'fire' ? '#dc2626' : ['#38bdf8', '#facc15', '#a78bfa', '#fb923c'][Math.floor(Math.random() * 4)];

  const pos = {
    N: { x: 252, y: -12, vx: 0, vy: 1, axis: 'ns' },
    S: { x: 220, y: 282, vx: 0, vy: -1, axis: 'ns' },
    E: { x: 492, y: 148, vx: -1, vy: 0, axis: 'ew' },
    W: { x: -12, y: 116, vx: 1, vy: 0, axis: 'ew' },
  }[dir];

  state.cars.push({ ...pos, dir, kind, color, speed: speedBase, crashed: false, passed: false, w: 14, h: 14 });
}

function canCross(car, distToCenter) {
  if (state.mode === 'interchange') return true;
  if (state.mode === 'roundabout') {
    const inCircle = state.cars.some((other) => other !== car && !other.crashed && Math.hypot(other.x - 240, other.y - 135) < 42);
    return !inCircle || car.kind !== 'car';
  }
  const sig = car.axis === 'ns' ? state.nsSignal : state.ewSignal;
  if (sig === 2) return true;
  if (distToCenter > 42) return true;
  if (sig === 0) return car.kind !== 'car' && distToCenter < 18;
  const conflict = state.cars.some((o) => o !== car && !o.crashed && o.axis !== car.axis && Math.hypot(o.x - 240, o.y - 135) < 36);
  return !conflict;
}

function update(dt) {
  if (state.paused) return;
  state.spawnTimer += dt;
  const interval = Math.max(0.55, 1.55 - state.level * 0.12);
  if (state.spawnTimer >= interval && state.cars.length < 22) {
    state.spawnTimer = 0;
    spawnCar();
  }

  let activeSpeedSum = 0;
  let activeCount = 0;

  for (const car of state.cars) {
    if (car.crashed) continue;
    const distToCenter = Math.hypot(car.x - 240, car.y - 135);
    const sig = car.axis === 'ns' ? state.nsSignal : state.ewSignal;

    const ahead = state.cars.some((o) => {
      if (o === car || o.crashed || o.dir !== car.dir) return false;
      const d = (o.x - car.x) * car.vx + (o.y - car.y) * car.vy;
      const lat = Math.abs((o.y - car.y) * car.vx - (o.x - car.x) * car.vy);
      return d > 0 && d < 24 && lat < 10;
    });

    let mult = 1;
    if (ahead || !canCross(car, distToCenter)) mult = 0;
    else if (sig === 1 && distToCenter < 55) mult = 0.45;

    car.x += car.vx * car.speed * mult * dt;
    car.y += car.vy * car.speed * mult * dt;
    activeSpeedSum += car.speed * mult;
    activeCount++;

    if (!car.passed && distToCenter < 18) {
      car.passed = true;
      state.score += car.kind === 'car' ? 10 : 25;
      state.level = 1 + Math.floor(state.score / 150);
      if (state.score > state.best) {
        state.best = state.score;
        localStorage.setItem(BEST_KEY, String(state.best));
      }
    }
  }

  for (let i = 0; i < state.cars.length; i++) {
    for (let j = i + 1; j < state.cars.length; j++) {
      const a = state.cars[i];
      const b = state.cars[j];
      if (a.crashed || b.crashed) continue;
      if (Math.hypot(a.x - b.x, a.y - b.y) < 12) {
        a.crashed = b.crashed = true;
        state.crashes += 1;
        state.sparks.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, ttl: 1.2 });
        beep(140, 0.22);
      }
    }
  }

  state.cars = state.cars.filter((c) => c.x > -40 && c.x < 520 && c.y > -40 && c.y < 310);
  state.sparks = state.sparks.filter((s) => (s.ttl -= dt) > 0);

  const avgSpeed = activeCount ? Math.round(activeSpeedSum / activeCount) : 0;
  const loadPct = Math.min(100, Math.round((state.cars.length / 22) * 100));
  hud.level.textContent = state.level;
  hud.score.textContent = state.score;
  hud.best.textContent = state.best;
  hud.crashes.textContent = state.crashes;
  hud.load.textContent = `${loadPct}%`;
  hud.flow.textContent = String(activeCount);
  hud.speed.textContent = String(avgSpeed);
  hud.needleLoad.style.transform = `rotate(${-60 + (loadPct / 100) * 120}deg)`;
  hud.needleSpeed.style.transform = `rotate(${-60 + Math.min(1, avgSpeed / 100) * 120}deg)`;
}

function draw() {
  ctx.fillStyle = '#26382c';
  ctx.fillRect(0, 0, 480, 270);

  ctx.fillStyle = '#333842';
  ctx.fillRect(204, 0, 72, 270);
  ctx.fillRect(0, 104, 480, 62);

  if (state.mode === 'roundabout') {
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(240, 135, 30, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#1f5132';
    ctx.beginPath();
    ctx.arc(240, 135, 22, 0, Math.PI * 2);
    ctx.fill();
  } else if (state.mode === 'interchange') {
    ctx.fillStyle = '#4b5563';
    ctx.fillRect(0, 114, 480, 42);
    ctx.fillStyle = '#111827';
    ctx.fillRect(208, 108, 64, 54);
  }

  for (const car of state.cars) {
    ctx.fillStyle = car.crashed ? '#7f1d1d' : car.color;
    ctx.fillRect(Math.round(car.x - 6), Math.round(car.y - 6), 12, 12);
    if (car.kind !== 'car') {
      ctx.fillStyle = Math.floor(performance.now() / 160) % 2 ? '#ef4444' : '#3b82f6';
      ctx.fillRect(Math.round(car.x - 3), Math.round(car.y - 8), 6, 3);
    }
  }

  for (const s of state.sparks) {
    ctx.fillStyle = '#facc15';
    ctx.fillRect(Math.round(s.x - 5), Math.round(s.y - 5), 10, 10);
  }
}

let last = performance.now();
function loop(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  update(dt);
  draw();
  requestAnimationFrame(loop);
}
syncControls();
requestAnimationFrame(loop);
