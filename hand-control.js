/* ====================================================
   HAND CONTROL (phone / laptop camera)
   ----------------------------------------------------
   - Swipe an open hand left / right  -> spin the card orbit
   - Pinch (thumb + index) on a card  -> pick it up
   - Pull it away from the orbit      -> release to open it
   - Release before pulling far enough-> card goes back down
   - On the reveal screen, pinch over "ຕົກລົງ" to confirm

   Uses MediaPipe HandLandmarker (loaded on demand when the camera
   button is pressed, so the normal game never pays for it).
   Everything runs on-device; no video leaves the phone.
   ==================================================== */
(() => {
  const VISION_URL = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
  const MODEL_URL  = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

  const camBtn   = document.getElementById('camBtn');
  const preview  = document.getElementById('handPreview');
  const video    = document.getElementById('handVideo');
  const canvas   = document.getElementById('handCanvas');
  const cursorEl = document.getElementById('handCursor');
  const toastEl  = document.getElementById('handToast');
  if (!camBtn) return;
  const ctx = canvas.getContext('2d');

  let landmarker = null;
  let stream = null;
  let running = false;
  let starting = false;
  let rafId = null;
  let lastVideoTime = -1;

  // hand state
  let cur = { x: innerWidth / 2, y: innerHeight / 2 };
  let pinching = false;
  let hovered = null;          // card under the cursor
  let held = null;             // card currently held
  let okHover = false;
  let prevPalmX = null, prevPalmY = null, prevT = 0, palmVx = 0, palmVy = 0;
  let okSince = 0, okToasted = false, okDwell = 0, prevFrameT = 0;

  // ---------- helpers ----------
  let toastTimer = null;
  function toast(msg, ms = 4500) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }
  function setLabel(t) { if (cursorEl.dataset.label !== t) cursorEl.dataset.label = t; }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  function cardAt(x, y) {
    let best = null, bestZ = -1;
    for (const c of visibleCards) {
      if (!c.el || c.el.style.display === 'none' || c.el.classList.contains('gone')) continue;
      const r = c.el.getBoundingClientRect();
      if (x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8) {
        const z = parseInt(c.el.style.zIndex || '0', 10);
        if (z > bestZ) { best = c; bestZ = z; }
      }
    }
    return best;
  }
  function setHover(card) {
    if (hovered === card) return;
    if (hovered && hovered.el) hovered.el.classList.remove('hover');
    hovered = card;
    if (hovered && hovered.el) hovered.el.classList.add('hover');
  }

  // gold star sparkles around a card that is ready to open
  function setSparkles(el, on) {
    const old = el.querySelector('.sparkles');
    if (!on) { if (old) old.remove(); return; }
    if (old) return;
    const wrap = document.createElement('div');
    wrap.className = 'sparkles';
    const spots = [[-8,8],[108,4],[-12,52],[112,48],[-6,96],[106,100],[30,-8],[72,-10],[28,108],[74,110],[50,50]];
    spots.forEach(([x, y], i) => {
      const s = document.createElement('span');
      s.textContent = i % 3 === 0 ? '✦' : '★';
      s.style.left = x + '%';
      s.style.top = y + '%';
      s.style.animationDelay = (i * 0.13).toFixed(2) + 's';
      s.style.fontSize = (12 + (i % 4) * 5) + 'px';
      wrap.appendChild(s);
    });
    el.appendChild(wrap);
  }

  // ---------- grab / release ----------
  function grab(card) {
    const depth = Math.sin(card.angle || 0);
    const baseScale = 0.55 + (depth + 1) * 0.30;
    card.grab = {
      x: card.slotX || 0, y: card.slotY || 0,
      tx: card.slotX || 0, ty: card.slotY || 0,
      sx: card.slotX || 0, sy: card.slotY || 0,   // where the card came from
      baseScale, scale: baseScale, ready: false
    };
    card.el.classList.add('grabbed');
    held = card;
    setHover(null);
  }
  function release(open) {
    const card = held;
    held = null;
    if (!card) return;
    const ready = card.grab && card.grab.ready;
    card.el.classList.remove('grabbed', 'ready', 'hover');
    setSparkles(card.el, false);
    if (open && ready && !isRevealing) {
      onCardTap(card);          // game.js: flips it open (also clears card.grab)
    } else {
      card.grab = null;         // back to its slot on the orbit
    }
  }
  function updateHeld(cx, cy) {
    const card = held;
    if (!card || !card.grab) return;
    const r = arena.getBoundingClientRect();
    const g = card.grab;
    g.tx = cx - (r.left + r.width / 2);
    g.ty = cy - (r.top + r.height / 2);
    const threshold = Math.max(45, Math.min(innerWidth, innerHeight) * 0.12);
    const progress = Math.hypot(g.tx - g.sx, g.ty - g.sy) / threshold;
    g.scale = g.baseScale + Math.min(progress, 1) * (1.3 - g.baseScale);
    const ready = progress >= 1;
    if (ready !== g.ready) {
      g.ready = ready;
      card.el.classList.toggle('ready', ready);
      setSparkles(card.el, ready);
    }
    setLabel(ready ? 'ປ່ອຍນິ້ວເພື່ອເປີດ' : 'ດຶງຂຶ້ນ/ອອກ ເລັກນ້ອຍ');
  }

  // ---------- per-frame hand processing ----------
  function process(lm, now) {
    const ar = (video.videoWidth || 4) / (video.videoHeight || 3);
    const d = (a, b) => Math.hypot((a.x - b.x) * ar, a.y - b.y);
    const handSize = Math.max(d(lm[0], lm[9]), 0.001);
    const ratio = d(lm[4], lm[8]) / handSize;

    const wasPinching = pinching;
    if (!pinching && ratio < 0.30) pinching = true;
    else if (pinching && ratio > 0.46) pinching = false;

    // cursor = midpoint between thumb tip and index tip, mirrored like a mirror
    const pt = isRevealing ? lm[8] : { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 };
    const nx = 1 - pt.x;
    const ny = pt.y;
    const tx = clamp((nx - 0.12) / 0.76, 0, 1) * innerWidth;
    const ty = clamp((ny - 0.12) / 0.76, 0, 1) * innerHeight;
    cur.x += (tx - cur.x) * 0.5;
    cur.y += (ty - cur.y) * 0.5;
    cursorEl.style.transform = `translate3d(${cur.x.toFixed(1)}px, ${cur.y.toFixed(1)}px, 0)`;
    cursorEl.classList.toggle('pinching', pinching);
    cursorEl.style.display = 'block';

    // palm velocity (mirrored x, in screen-widths per second)
    const px = 1 - (lm[0].x + lm[5].x + lm[9].x + lm[17].x) / 4;
    const py = (lm[0].y + lm[5].y + lm[9].y + lm[17].y) / 4;
    if (prevPalmX !== null && now > prevT) {
      const v = (px - prevPalmX) / ((now - prevT) / 1000);
      palmVx = palmVx * 0.6 + v * 0.4;
      const vy = (py - prevPalmY) / ((now - prevT) / 1000);
      palmVy = palmVy * 0.6 + vy * 0.4;
    }
    prevPalmX = px; prevPalmY = py; prevT = now;

    // ----- reveal screen: confirm (ຕົກລົງ) -----
    //  1) pinch anywhere on the screen, or
    //  2) poke the ຕົກລົງ button with the index finger (hold it there ~0.4 s)
    if (isRevealing) {
      if (held) release(false);
      setHover(null);
      const okVisible = okBtn.classList.contains('visible');
      if (!okVisible) { okSince = 0; okDwell = 0; setLabel(''); return; }
      if (!okSince) okSince = now;
      const r = okBtn.getBoundingClientRect();
      const over = cur.x >= r.left - 12 && cur.x <= r.right + 12 && cur.y >= r.top - 12 && cur.y <= r.bottom + 12;
      const armed = now - okSince > 600;     // ignore the first 0.6 s (the pull gesture itself)
      if (over && !pinching) okDwell = Math.min(1, okDwell + (now - prevFrameT) / 400);
      else okDwell = Math.max(0, okDwell - (now - prevFrameT) / 200);
      prevFrameT = now;
      okBtn.style.setProperty('--dwell', okDwell.toFixed(2));
      okBtn.classList.toggle('hand-hover', over || okDwell > 0);
      setLabel(over ? 'ຢຸດນິ້ວຈິ້ມໄວ້ເພື່ອຕົກລົງ' : 'ຈີບນິ້ວບ່ອນໃດກໍໄດ້ ຫຼື ຈິ້ມໃສ່ ຕົກລົງ');
      if (armed && ((pinching && !wasPinching) || okDwell >= 1)) {
        okSince = 0; okDwell = 0;
        okBtn.style.removeProperty('--dwell');
        okBtn.click();
      }
      return;
    }
    prevFrameT = now;
    okDwell = 0;
    okBtn.style.removeProperty('--dwell');
    okSince = 0;
    okBtn.classList.remove('hand-hover');

    // ----- orbit screen -----
    if (held) {
      if (!pinching) { release(true); }
      else { updateHeld(cur.x, cur.y); }
      return;
    }

    const over = cardAt(cur.x, cur.y);
    setHover(over);
    setLabel(over ? 'ຈີບນິ້ວເພື່ອຈັບ' : '');

    if (pinching && !wasPinching && over) {
      grab(over);
      return;
    }

    // swipe an open hand to spin the orbit
    if (!pinching && Math.abs(palmVx) > 0.7) {
      const target = clamp(-palmVx * 0.0018, -0.004, 0.004);
      if (Math.abs(target) > Math.abs(spinVel) || Math.sign(target) !== Math.sign(spinVel)) {
        spinVel += (target - spinVel) * 0.4;
      }
    }
  }

  function handLost() {
    cursorEl.style.display = 'none';
    setHover(null);
    okBtn.classList.remove('hand-hover');
    if (held) release(false);   // lost the hand mid-pull: put the card back
    pinching = false;
    prevPalmX = null; prevPalmY = null;
    palmVx = 0; palmVy = 0;
  }

  function drawHand(lm) {
    const w = canvas.width, h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    if (!lm) return;
    ctx.fillStyle = pinching ? '#ff3b8b' : '#7afcff';
    for (const p of lm) {
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function loop() {
    if (!running) return;
    const okShown = isRevealing && okBtn.classList.contains('visible');
    if (okShown && !okToasted) { okToasted = true; toast('ຈີບນິ້ວບ່ອນໃດກໍໄດ້ ຫຼື ເອົານິ້ວຈິ້ມໃສ່ ຕົກລົງ', 4000); }
    if (!isRevealing) okToasted = false;
    if (landmarker && video.readyState >= 2 && video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      const now = performance.now();
      let res = null;
      try { res = landmarker.detectForVideo(video, now); } catch (e) { /* skip frame */ }
      const lm = res && res.landmarks && res.landmarks[0];
      drawHand(lm || null);
      if (lm) process(lm, now); else handLost();
    }
    rafId = requestAnimationFrame(loop);
  }

  // ---------- start / stop ----------
  async function createLandmarker() {
    const vision = await import(`${VISION_URL}/vision_bundle.mjs`);
    const fileset = await vision.FilesetResolver.forVisionTasks(`${VISION_URL}/wasm`);
    const make = (delegate) => vision.HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: 'VIDEO',
      numHands: 1,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5
    });
    try { return await make('GPU'); } catch (e) { return await make('CPU'); }
  }

  async function start() {
    if (running || starting) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('ເປີດກ້ອງບໍ່ໄດ້ — ຕ້ອງໃຊ້ຜ່ານ HTTPS');
      return;
    }
    starting = true;
    camBtn.classList.add('loading');
    toast('ກຳລັງເປີດກ້ອງ…', 8000);
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false
      });
      video.srcObject = stream;
      await video.play();
      canvas.width = video.videoWidth || 640;
      canvas.height = video.videoHeight || 480;
      preview.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
      if (!landmarker) landmarker = await createLandmarker();
      running = true;
      lastVideoTime = -1;
      camBtn.classList.add('on');
      preview.style.display = 'block';
      toast('ປັດມືຊ້າຍ-ຂວາເພື່ອໝຸນ • ຈີບນິ້ວຄ້າງໄວ້ ແລ້ວດຶງຂຶ້ນ/ອອກ ເລັກນ້ອຍ ຈົນມີແສງທອງ ແລ້ວປ່ອຍນິ້ວເພື່ອເປີດ • ປ່ອຍກ່ອນມີແສງ = ວາງຄືນ', 7000);
      rafId = requestAnimationFrame(loop);
    } catch (err) {
      console.warn('Hand control failed:', err);
      stopStream();
      const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
      toast(denied ? 'ບໍ່ໄດ້ຮັບອະນຸຍາດໃຊ້ກ້ອງ' : 'ເປີດການຄວບຄຸມດ້ວຍມືບໍ່ໄດ້ (ຕ້ອງມີອິນເຕີເນັດໃນຄັ້ງທຳອິດ)');
    } finally {
      starting = false;
      camBtn.classList.remove('loading');
    }
  }

  function stopStream() {
    if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; }
    video.srcObject = null;
  }
  function stop() {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = null;
    handLost();
    stopStream();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    preview.style.display = 'none';
    camBtn.classList.remove('on');
    toastEl.classList.remove('show');
  }

  camBtn.addEventListener('click', () => { running ? stop() : start(); });
  document.getElementById('homeBtn').addEventListener('click', () => { if (running) stop(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && running) stop(); });
})();
