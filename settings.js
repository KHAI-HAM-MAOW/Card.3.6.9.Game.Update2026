/* ====================================================
   CARD CUSTOMISATION (settings on the home screen)
   ----------------------------------------------------
   Per rank (2 … A) the player can replace
     - the picture (taken from the phone's gallery / camera)
     - the action text   (e.g. "ສັ່ງໃຜກໍ່ໄດ້ດື່ມ 1 ຈອກ" -> "ກິນຄົນດຽວ")
     - the small message text
   Texts -> localStorage, pictures -> IndexedDB (resized, never cropped).
   Only what the player changed is stored; everything else keeps the
   default from RANK_DATA in game.js. The reveal card reads the result
   through CardCustom.resolve(rank).
   Note: the recorded Lao voice stays the original recording.
   ==================================================== */
(() => {
  const LS_KEY = 'cardflip.custom.v1';
  const MAX_SIDE = 1400;          // longest side of a stored picture

  const modal    = document.getElementById('settingsModal');
  const listEl   = document.getElementById('settingsList');
  const openBtn  = document.getElementById('settingsBtn');
  if (!modal || !openBtn) return;

  let texts = {};                 // rank -> { action?, message? }
  const imgUrls = {};             // rank -> object URL of custom picture
  let idbOk = true;

  try { texts = JSON.parse(localStorage.getItem(LS_KEY) || '{}') || {}; } catch (e) { texts = {}; }

  // ---------- tiny toast ----------
  const toastEl = document.createElement('div');
  toastEl.className = 's-toast';
  document.body.appendChild(toastEl);
  let toastTimer;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
  }

  function saveTexts() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(texts)); }
    catch (e) { toast('ບັນທຶກຂໍ້ຄວາມບໍ່ໄດ້ (ເນື້ອທີ່ເຕັມ)'); }
  }

  // ---------- IndexedDB (pictures) ----------
  let dbPromise = null;
  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) return reject(new Error('IndexedDB unsupported'));
      const rq = indexedDB.open('cardflip-custom', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('images');
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error);
    });
    return dbPromise;
  }
  async function idb(mode, fn) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('images', mode);
      const rq = fn(tx.objectStore('images'));
      tx.oncomplete = () => resolve(rq ? rq.result : undefined);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  }

  function setImageBlob(rank, blob) {
    if (imgUrls[rank]) URL.revokeObjectURL(imgUrls[rank]);
    imgUrls[rank] = blob ? URL.createObjectURL(blob) : null;
  }

  // load stored pictures at start-up
  const ready = Promise.all(RANKS.map(r =>
    idb('readonly', st => st.get(r))
      .then(blob => { if (blob) setImageBlob(r, blob); })
      .catch(() => { idbOk = false; })
  ));

  // ---------- public API for game.js ----------
  window.CardCustom = {
    ready,
    resolve(rank) {
      const base = RANK_DATA[rank];
      const t = texts[rank] || {};
      return {
        action:  t.action  ? t.action : base.action,
        message: (t.message !== undefined) ? t.message : base.message,
        img:     imgUrls[rank] || base.img
      };
    }
  };

  // ---------- picture processing ----------
  async function toBitmap(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* fall through */ }
    }
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('bad image')); };
      img.src = url;
    });
  }
  // Downscale only (aspect ratio kept, nothing cropped) and store as JPEG
  async function processImage(file) {
    const bmp = await toBitmap(file);
    const w0 = bmp.width, h0 = bmp.height;
    const k = Math.min(1, MAX_SIDE / Math.max(w0, h0));
    const w = Math.round(w0 * k), h = Math.round(h0 * k);
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const cx = cv.getContext('2d');
    cx.fillStyle = '#fff';
    cx.fillRect(0, 0, w, h);
    cx.drawImage(bmp, 0, 0, w, h);
    if (bmp.close) bmp.close();
    return new Promise((resolve, reject) =>
      cv.toBlob(b => b ? resolve(b) : reject(new Error('encode failed')), 'image/jpeg', 0.88));
  }

  // ---------- UI ----------
  function isCustom(rank) {
    const t = texts[rank];
    return !!(imgUrls[rank] || (t && (t.action || t.message !== undefined)));
  }

  function buildRow(rank) {
    const base = RANK_DATA[rank];
    const cur = window.CardCustom.resolve(rank);
    const row = document.createElement('div');
    row.className = 's-row' + (isCustom(rank) ? ' custom' : '');
    row.dataset.rank = rank;
    row.innerHTML = `
      <div class="s-rank">${rank}</div>
      <label class="s-thumb">
        <img alt="" draggable="false">
        <span class="s-edit">ປ່ຽນຮູບ</span>
        <input type="file" accept="image/*">
      </label>
      <div class="s-fields">
        <input class="s-action" type="text" maxlength="80" autocomplete="off">
        <input class="s-message" type="text" maxlength="80" autocomplete="off">
      </div>
      <button class="s-reset" type="button" aria-label="reset">
        <svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M12 5V2L7 7l5 5V8c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>
      </button>`;
    const img = row.querySelector('img');
    const fileIn = row.querySelector('input[type=file]');
    const actionIn = row.querySelector('.s-action');
    const msgIn = row.querySelector('.s-message');
    img.src = cur.img;
    actionIn.value = cur.action;
    actionIn.placeholder = base.action;
    msgIn.value = cur.message;
    msgIn.placeholder = base.message || 'ຂໍ້ຄວາມເສີມ (ບໍ່ບັງຄັບ)';

    const refreshBadge = () => row.classList.toggle('custom', isCustom(rank));
    const cleanup = () => { if (texts[rank] && !Object.keys(texts[rank]).length) delete texts[rank]; };

    actionIn.addEventListener('input', () => {
      const v = actionIn.value.trim();
      texts[rank] = texts[rank] || {};
      if (!v || v === base.action) delete texts[rank].action; else texts[rank].action = v;
      cleanup(); saveTexts(); refreshBadge();
    });
    actionIn.addEventListener('blur', () => { actionIn.value = window.CardCustom.resolve(rank).action; });
    msgIn.addEventListener('input', () => {
      const v = msgIn.value.trim();
      texts[rank] = texts[rank] || {};
      if (v === base.message) delete texts[rank].message; else texts[rank].message = v;
      cleanup(); saveTexts(); refreshBadge();
    });

    fileIn.addEventListener('change', async () => {
      const file = fileIn.files && fileIn.files[0];
      fileIn.value = '';
      if (!file) return;
      try {
        toast('ກຳລັງບັນທຶກຮູບ…');
        const blob = await processImage(file);
        if (idbOk) await idb('readwrite', st => st.put(blob, rank));
        else toast('ເກັບຮູບຖາວອນບໍ່ໄດ້ — ໃຊ້ໄດ້ສະເພາະຕອນນີ້');
        setImageBlob(rank, blob);
        img.src = imgUrls[rank];
        refreshBadge();
        toast('ປ່ຽນຮູບແລ້ວ ✓');
      } catch (e) {
        console.warn(e);
        toast('ໃຊ້ຮູບນີ້ບໍ່ໄດ້');
      }
    });

    row.querySelector('.s-reset').addEventListener('click', async () => {
      delete texts[rank];
      saveTexts();
      try { await idb('readwrite', st => st.delete(rank)); } catch (e) { /* ignore */ }
      setImageBlob(rank, null);
      row.replaceWith(buildRow(rank));
      toast('ກັບຄ່າເດີມແລ້ວ');
    });
    return row;
  }

  function render() {
    listEl.innerHTML = '';
    RANKS.forEach(r => listEl.appendChild(buildRow(r)));
  }

  function open() {
    if (typeof sfxButton === 'function') sfxButton();
    render();
    modal.hidden = false;
    listEl.scrollTop = 0;
  }
  function close() { modal.hidden = true; }

  openBtn.addEventListener('click', open);
  document.getElementById('settingsClose').addEventListener('click', close);
  document.getElementById('settingsDone').addEventListener('click', close);
  document.getElementById('settingsBackdrop').addEventListener('click', close);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !modal.hidden) close(); });

  document.getElementById('resetAllBtn').addEventListener('click', async () => {
    if (!confirm('ຣີເຊັດຮູບ ແລະ ຂໍ້ຄວາມທັງໝົດກັບຄ່າເດີມ?')) return;
    texts = {};
    saveTexts();
    try { await Promise.all(RANKS.map(r => idb('readwrite', st => st.delete(r)))); } catch (e) { /* ignore */ }
    RANKS.forEach(r => setImageBlob(r, null));
    render();
    toast('ຣີເຊັດທັງໝົດແລ້ວ');
  });
})();
