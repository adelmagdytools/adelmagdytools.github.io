/* الكيانات — جسر نسخة الويب.
   بيوفر نفس واجهة window.NativeStore اللي تطبيق الأندرويد بيوفرها،
   بس التخزين هنا IndexedDB والملفات بتنزل من المتصفح.
   ملف الواجهة (index.html) واحد للنسختين، فلو الجسر اتحسن لازم النسختين يستفيدوا. */
(function () {
  'use strict';

  var VERSION = '1.2.13-web.3';

  /* ====================== بوابة الكود ======================
     الكود نفسه مش موجود في أي ملف — هنا SHA-256 بتاعه بس (hex).
     المقارنة بتشيل المسافات اللي على الطرفين، وحالة الحروف بتتظبط
     بـGATE_CASE_SENSITIVE (حاليًا مش فارقة).
     لتغيير الكود: احسب sha256 للنص بعد trim + توحيد الحالة وحط الـhex هنا،
     أو استخدم web/set-code.py اللي بيعمل الحساب ده ويكتبه في المكان ده.
     ملاحظة: دي حماية من الفضولي مش من هاكر — اللي بيمنع التسريب الحقيقي
     إن البرنامج نفسه مفيهوش أي بيانات. */
  var GATE_HASH = '2d51371ba88bd065e95511d80f2b53534cdd32f09a4464fb6461693d27fb39c0';
  /* true = الكود يفرّق بين الحروف الكبيرة والصغيرة · false = مش فارقة */
  var GATE_CASE_SENSITIVE = false;
  var GATE_KEY = 'parcels.gate.v1';

  var DB_NAME = 'parcels-web';
  var DB_VER = 1;
  var LS_KEY = 'parcels-web-store';

  var mem = { kml: null, imports: [], ownership: {} };
  var db = null;
  var fallback = false;
  var lastExcel = null;
  var storeName = null;          // اسم الملف المستورد، للعرض في نسخة الاحتياطي

  /* ------------------------------ utilities ------------------------------ */

  /* بس المسافات اللي على الطرفين، وحالة الحروف حسب GATE_CASE_SENSITIVE */
  function gateNorm(s) {
    var v = String(s == null ? '' : s).trim();
    return GATE_CASE_SENSITIVE ? v : v.toLowerCase();
  }

  /* sha256 في JS نقي — بيشتغل بس لو Web Crypto مش متاح */
  function sha256Hex(str) {
    function ror(x, n) { return ((x >>> n) | (x << (32 - n))) >>> 0; }
    function utf8(s) {
      var out = [], i, c;
      for (i = 0; i < s.length; i++) {
        c = s.charCodeAt(i);
        if (c < 0x80) out.push(c);
        else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
        else if (c < 0xd800 || c >= 0xe000) {
          out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        } else {
          i++;
          c = 0x10000 + (((c & 0x3ff) << 10) | (s.charCodeAt(i) & 0x3ff));
          out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
        }
      }
      return out;
    }
    var K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var bytes = utf8(str), len = bytes.length, i, j;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    var hi = Math.floor(len / 536870912) >>> 0;
    var lo = (len << 3) >>> 0;
    bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255);
    bytes.push((lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    var w = new Array(64);
    for (i = 0; i < bytes.length; i += 64) {
      for (j = 0; j < 16; j++) {
        w[j] = ((bytes[i + j * 4] << 24) | (bytes[i + j * 4 + 1] << 16)
          | (bytes[i + j * 4 + 2] << 8) | bytes[i + j * 4 + 3]) >>> 0;
      }
      for (j = 16; j < 64; j++) {
        var s0 = (ror(w[j - 15], 7) ^ ror(w[j - 15], 18) ^ (w[j - 15] >>> 3)) >>> 0;
        var s1 = (ror(w[j - 2], 17) ^ ror(w[j - 2], 19) ^ (w[j - 2] >>> 10)) >>> 0;
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (j = 0; j < 64; j++) {
        var S1 = (ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)) >>> 0;
        var ch = ((e & f) ^ (~e & g)) >>> 0;
        var t1 = (h + S1 + ch + K[j] + w[j]) >>> 0;
        var S0 = (ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)) >>> 0;
        var maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
        var t2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0;
        d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    return H.map(function (x) { return ('00000000' + x.toString(16)).slice(-8); }).join('');
  }

  /* SHA-256 للنص: Web Crypto لو موجود، وإلا الحساب اللي فوق */
  function gateDigest(str) {
    try {
      if (window.crypto && window.crypto.subtle && window.crypto.subtle.digest
          && typeof window.TextEncoder === 'function') {
        return window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))
          .then(function (buf) {
            var b = new Uint8Array(buf), out = '';
            for (var i = 0; i < b.length; i++) out += ('0' + b[i].toString(16)).slice(-2);
            return out;
          })
          .catch(function () { return sha256Hex(str); });
      }
    } catch (e) { /* بنكمل بالحساب اليدوي */ }
    return Promise.resolve(sha256Hex(str));
  }

  /* الدخول بيفضل محفوظ على الجهاز لحد ما يتغير GATE_HASH أو
     حد يمسح بيانات الموقع من المتصفح */
  function gateOk() {
    if (!GATE_HASH) return true;
    var have = null;
    try { have = localStorage.getItem(GATE_KEY); } catch (e) { have = null; }
    return have === GATE_HASH;
  }

  function toast(msg) {
    var t = document.getElementById('toast');
    if (!t) return;
    t.classList.remove('act');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._nw);
    t._nw = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function stamp() {
    var d = new Date();
    return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate())
      + '-' + pad(d.getHours()) + pad(d.getMinutes());
  }
  function stampReadable() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
      + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function countOwners() {
    var n = 0;
    Object.keys(mem.ownership).forEach(function (k) { n += (mem.ownership[k] || []).length; });
    return n;
  }

  function b64Bytes(b64) {
    var bin = atob(b64), n = bin.length, out = new Uint8Array(n);
    for (var i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function download(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.rel = 'noopener';
    a.style.position = 'fixed';
    a.style.left = '-9999px';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      if (a.parentNode) a.parentNode.removeChild(a);
      URL.revokeObjectURL(url);
    }, 8000);
  }

  function canShareFiles(files) {
    try {
      return !!(navigator.canShare && navigator.share && navigator.canShare({ files: files }));
    } catch (e) { return false; }
  }

  /* ------------------------------- IndexedDB ------------------------------ */

  function openDb() {
    return new Promise(function (resolve, reject) {
      if (!window.indexedDB) { reject(new Error('no-idb')); return; }
      var req;
      try { req = window.indexedDB.open(DB_NAME, DB_VER); } catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var d = req.result;
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta', { keyPath: 'k' });
        if (!d.objectStoreNames.contains('imports')) d.createObjectStore('imports', { keyPath: 'code' });
        if (!d.objectStoreNames.contains('ownership')) {
          d.createObjectStore('ownership', { keyPath: 'id', autoIncrement: true });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('idb-open')); };
      req.onblocked = function () { reject(new Error('idb-blocked')); };
    });
  }

  function getAll(store) {
    return new Promise(function (resolve, reject) {
      var t = db.transaction(store, 'readonly');
      var r = t.objectStore(store).getAll();
      r.onsuccess = function () { resolve(r.result || []); };
      r.onerror = function () { reject(r.error); };
    });
  }

  function readAll() {
    return Promise.all([getAll('meta'), getAll('imports'), getAll('ownership')])
      .then(function (res) {
        var meta = res[0], imports = res[1], owners = res[2];
        mem.kml = null;
        meta.forEach(function (row) {
          if (row && row.k === 'kml' && row.v && row.v.text) mem.kml = { name: row.v.name || '', text: row.v.text };
        });
        mem.imports = imports.map(function (r) {
          return { code: r.code || '', name: r.name || '', payload: r.payload || '{}', at: r.updated_at || 0 };
        }).sort(function (a, b) { return a.at - b.at; });
        mem.ownership = {};
        owners.sort(function (a, b) { return (a.created_at || 0) - (b.created_at || 0); })
          .forEach(function (r) {
            var k = r.plotKey || '';
            if (!k) return;
            (mem.ownership[k] = mem.ownership[k] || []).push({
              date: r.happened_on || '', owner: r.owner || '', note: r.note || ''
            });
          });
      });
  }

  function saveLs() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(mem)); } catch (e) {}
  }

  function loadLs() {
    var raw = null;
    try { raw = localStorage.getItem(LS_KEY); } catch (e) {}
    if (!raw) return;
    var o = null;
    try { o = JSON.parse(raw); } catch (e) { return; }
    if (!o || typeof o !== 'object') return;
    mem.kml = o.kml && o.kml.text ? { name: o.kml.name || '', text: o.kml.text } : null;
    mem.imports = Array.isArray(o.imports) ? o.imports : [];
    mem.ownership = (o.ownership && typeof o.ownership === 'object') ? o.ownership : {};
  }

  function put(store, val) {
    if (fallback || !db) { saveLs(); return; }
    try {
      var t = db.transaction(store, 'readwrite');
      t.objectStore(store).put(val);
    } catch (e) { /* a full disk or a closed tab: the memory copy still serves this session */ }
  }

  function del(store, key) {
    if (fallback || !db) { saveLs(); return; }
    try {
      var t = db.transaction(store, 'readwrite');
      t.objectStore(store).delete(key);
    } catch (e) {}
  }

  /* ---------------------------- the store API ---------------------------- */

  var api = {
    web: true,
    version: VERSION,

    /* --- ownership chain --- */
    loadOwnership: function () { return JSON.stringify(mem.ownership); },
    addOwner: function (plotKey, owner, note, date) {
      if (!plotKey) return;
      var row = { date: date || '', owner: owner || '', note: note || '' };
      (mem.ownership[plotKey] = mem.ownership[plotKey] || []).push(row);
      put('ownership', {
        plotKey: plotKey, owner: row.owner, note: row.note,
        happened_on: row.date, created_at: Date.now()
      });
    },

    /* --- imported Excel rows --- */
    loadImports: function () {
      return JSON.stringify(mem.imports.map(function (r) {
        return { code: r.code, name: r.name, payload: r.payload };
      }));
    },
    saveImport: function (code, name, payload) {
      if (!code) return;
      var body = (payload == null || payload === '') ? '{}' : String(payload);
      var row = { code: code, name: name || '', payload: body, at: Date.now() };
      var out = mem.imports.filter(function (r) { return r.code !== code; });
      out.push(row);
      mem.imports = out;
      put('imports', { code: code, name: row.name, payload: body, updated_at: row.at });
    },

    /* --- the imported KML/KMZ --- */
    loadKml: function () { return mem.kml ? JSON.stringify(mem.kml) : 'null'; },
    saveKml: function (name, text) {
      if (!text) return;
      mem.kml = { name: name || '', text: text };
      storeName = mem.kml.name;
      put('meta', { k: 'kml', v: mem.kml });
    },
    clearKml: function () {
      mem.kml = null;
      storeName = '';
      del('meta', 'kml');
    },

    stats: function () {
      return JSON.stringify({
        plots: mem.imports.length,
        ownership: countOwners(),
        kml: mem.kml ? 1 : 0,
        kml_bytes: mem.kml ? mem.kml.text.length : 0,
        kml_name: mem.kml ? mem.kml.name : '',
        version: VERSION,
        engine: fallback ? 'localStorage' : 'indexedDB'
      });
    },

    /* --- Excel: download + share --- */
    exportExcel: function (name, b64, shareNow) {
      var file;
      try {
        file = new File([b64Bytes(b64)], name, {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        });
      } catch (e) {
        toast('مقدرتش أجهز ملف الإكسل');
        return;
      }
      lastExcel = file;
      if (shareNow && canShareFiles([file])) {
        navigator.share({ files: [file], title: name }).then(function () {
          if (window.NativeApp) window.NativeApp.onExportResult(true, 'الشيت اتبعت للمشاركة: ' + name, '');
        }, function (err) {
          if (err && err.name === 'AbortError') return;
          download(file, name);
          if (window.NativeApp) window.NativeApp.onExportResult(true, 'اتنزّل ملف الإكسل: ' + name, name);
        });
        return;
      }
      download(file, name);
      if (window.NativeApp) window.NativeApp.onExportResult(true, 'اتنزّل ملف الإكسل: ' + name, name);
    },
    shareExcel: function (name) {
      if (!lastExcel) {
        if (window.NativeApp) window.NativeApp.onExportResult(false, 'مفيش ملف إكسل جاهز للمشاركة', '');
        return;
      }
      if (!canShareFiles([lastExcel])) {
        download(lastExcel, lastExcel.name || name || 'parcels.xlsx');
        if (window.NativeApp) window.NativeApp.onExportResult(true, 'المشاركة مش متاحة هنا — نزّلنا الملف', '');
        return;
      }
      navigator.share({ files: [lastExcel], title: lastExcel.name }).then(function () {
        if (window.NativeApp) window.NativeApp.onExportResult(true, 'الشيت اتبعت للمشاركة', '');
      }, function (err) {
        if (err && err.name === 'AbortError') return;
        if (window.NativeApp) window.NativeApp.onExportResult(false, 'المشاركة ما تمتش', '');
      });
    },

    /* --- backup / restore --- */
    backup: function () {
      var data = {
        format: 'parcels-web-backup',
        format_version: 1,
        app: 'الكيانات',
        app_version: VERSION,
        created_at: stampReadable(),
        kml: mem.kml,
        imports: mem.imports.map(function (r) {
          return { code: r.code, name: r.name, payload: r.payload };
        }),
        ownership: mem.ownership
      };
      var name = 'parcels-backup-' + stamp() + '.json';
      download(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), name);
      if (window.NativeApp) {
        window.NativeApp.onBackupResult(true,
          'اتعملت نسخة احتياطية: ' + mem.imports.length + ' صف بيانات، ' + countOwners() + ' سطر ملكية');
      }
    },
    pickRestore: function () {
      var input = restoreInput();
      try { input.click(); } catch (e) {
        if (window.NativeApp) window.NativeApp.onRestoreResult(false, 'مقدرتش أفتح ملفات الجهاز');
      }
    }
  };

  /* ---------------------------- restore flow ---------------------------- */

  function restoreInput() {
    var input = document.getElementById('nwRestoreFile');
    if (input) return input;
    input = document.createElement('input');
    input.type = 'file';
    input.id = 'nwRestoreFile';
    input.accept = '.json,application/json';
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.top = '0';
    input.onchange = function () {
      var f = input.files && input.files[0];
      input.value = '';
      if (f) readBackup(f);
    };
    document.body.appendChild(input);
    return input;
  }

  function readBackup(file) {
    var reader = new FileReader();
    reader.onload = function () {
      var data;
      try { data = JSON.parse(String(reader.result)); } catch (e) {
        if (window.NativeApp) window.NativeApp.onRestoreResult(false, 'الملف مش نسخة صالحة: مش JSON');
        return;
      }
      var bad = validate(data);
      if (bad) {
        if (window.NativeApp) window.NativeApp.onRestoreResult(false, 'الملف مش نسخة صالحة: ' + bad);
        return;
      }
      askRestore(data);
    };
    reader.onerror = function () {
      if (window.NativeApp) window.NativeApp.onRestoreResult(false, 'مقدرتش أقرا الملف');
    };
    reader.readAsText(file, 'utf-8');
  }

  function validate(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) return 'مفيش بيانات جواه';
    if (data.format !== 'parcels-web-backup') {
      return 'دي مش نسخة من نسخة الويب (نسخة الأندرويد ملف تاني)';
    }
    if (Number(data.format_version) > 1) return 'النسخة دي أحدث من التطبيق';
    if (data.kml && typeof data.kml === 'object' && data.kml.text != null && typeof data.kml.text !== 'string') {
      return 'ملف القطع جواه مش نص';
    }
    if (data.imports != null && !Array.isArray(data.imports)) return 'صفوف البيانات مش سليمة';
    if (data.ownership != null && (typeof data.ownership !== 'object' || Array.isArray(data.ownership))) {
      return 'تسلسل الملكية مش سليم';
    }
    return '';
  }

  function backupSummary(data) {
    var rows = Array.isArray(data.imports) ? data.imports.length : 0;
    var owners = 0;
    Object.keys(data.ownership || {}).forEach(function (k) {
      var a = data.ownership[k];
      if (Array.isArray(a)) owners += a.length;
    });
    var hasKml = !!(data.kml && data.kml.text);
    var out = 'النسخة دي فيها:\n';
    out += '• ' + rows + ' صف بيانات قطع\n';
    out += '• ' + owners + ' سطر تسلسل ملكية\n';
    out += '• ملف قطع محفوظ: ' + (hasKml ? 'أيوه' : 'لأ') + '\n';
    if (data.created_at) out += '• تاريخ النسخة: ' + data.created_at + '\n';
    out += '\nكل البيانات الحالية هتتستبدل.';
    return out;
  }

  function askRestore(data) {
    nwDialog({
      title: 'استعادة نسخة احتياطية',
      msg: backupSummary(data),
      ok: 'استعادة',
      onOk: function () {
        applyBackup(data).then(function () {
          if (window.NativeApp) {
            window.NativeApp.onRestoreResult(true,
              'تمت الاستعادة: ' + (Array.isArray(data.imports) ? data.imports.length : 0)
              + ' صف بيانات، ' + countOwners() + ' سطر ملكية');
          }
        }, function (e) {
          if (window.NativeApp) window.NativeApp.onRestoreResult(false, 'الاستعادة فشلت: ' + (e && e.message ? e.message : e));
        });
      }
    });
  }

  function applyBackup(data) {
    mem.kml = (data.kml && data.kml.text) ? { name: data.kml.name || '', text: String(data.kml.text) } : null;
    mem.imports = (Array.isArray(data.imports) ? data.imports : []).filter(function (r) {
      return r && typeof r.code === 'string' && r.code;
    }).map(function (r, i) {
      return {
        code: r.code,
        name: r.name || '',
        payload: (typeof r.payload === 'string' && r.payload) ? r.payload : '{}',
        at: i + 1
      };
    });
    mem.ownership = {};
    Object.keys(data.ownership || {}).forEach(function (k) {
      var rows = data.ownership[k];
      if (!Array.isArray(rows)) return;
      mem.ownership[k] = rows.map(function (r) {
        return { date: (r && r.date) || '', owner: (r && r.owner) || '', note: (r && r.note) || '' };
      });
    });

    if (fallback || !db) { saveLs(); return Promise.resolve(); }

    return new Promise(function (resolve, reject) {
      var t;
      try { t = db.transaction(['meta', 'imports', 'ownership'], 'readwrite'); } catch (e) { reject(e); return; }
      t.objectStore('meta').clear();
      t.objectStore('imports').clear();
      t.objectStore('ownership').clear();
      if (mem.kml) t.objectStore('meta').put({ k: 'kml', v: mem.kml });
      mem.imports.forEach(function (r) {
        t.objectStore('imports').put({ code: r.code, name: r.name, payload: r.payload, updated_at: r.at });
      });
      Object.keys(mem.ownership).forEach(function (k) {
        mem.ownership[k].forEach(function (row, i) {
          t.objectStore('ownership').add({
            plotKey: k, owner: row.owner, note: row.note,
            happened_on: row.date, created_at: i + 1
          });
        });
      });
      t.oncomplete = function () { resolve(); };
      t.onerror = function () { reject(t.error || new Error('write-failed')); };
      t.onabort = function () { reject(t.error || new Error('write-aborted')); };
    });
  }

  /* ------------------------------ dialogs ------------------------------- */

  function nwDialog(opts) {
    var wrap = document.createElement('div');
    wrap.className = 'nw-wrap';
    var back = document.createElement('div');
    back.className = 'nw-back';
    var box = document.createElement('div');
    box.className = 'nw-box';
    box.setAttribute('role', 'dialog');
    var title = document.createElement('div');
    title.className = 'nw-title';
    title.textContent = opts.title || '';
    var msg = document.createElement('div');
    msg.className = 'nw-msg';
    msg.textContent = opts.msg || '';
    var acts = document.createElement('div');
    acts.className = 'nw-acts';
    var cancel = document.createElement('button');
    cancel.className = 'nw-btn nw-cancel';
    cancel.textContent = opts.cancel || 'إلغاء';
    var ok = document.createElement('button');
    ok.className = 'nw-btn nw-ok';
    ok.textContent = opts.ok || 'تمام';
    acts.appendChild(cancel);
    acts.appendChild(ok);
    box.appendChild(title);
    box.appendChild(msg);
    box.appendChild(acts);
    wrap.appendChild(back);
    wrap.appendChild(box);
    document.body.appendChild(wrap);

    function close() {
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
    }
    back.onclick = close;
    cancel.onclick = close;
    ok.onclick = function () { close(); if (opts.onOk) opts.onOk(); };
  }

  /* --------------------------- open on a map ---------------------------- */

  function mapSheet(lat, lon, label, kml) {
    var wrap = document.createElement('div');
    wrap.className = 'nw-wrap';
    var back = document.createElement('div');
    back.className = 'nw-back';
    var box = document.createElement('div');
    box.className = 'nw-box';
    var title = document.createElement('div');
    title.className = 'nw-title';
    title.textContent = (label || 'القطعة') + ' — افتح على';
    box.appendChild(title);

    function item(ico, name, sub, fn) {
      var b = document.createElement('button');
      b.className = 'sheet-item';
      var i = document.createElement('span');
      i.className = 'si-ico';
      i.textContent = ico;
      var t = document.createElement('span');
      t.className = 'si-txt';
      var bb = document.createElement('b');
      bb.textContent = name;
      var ss = document.createElement('small');
      ss.textContent = sub;
      t.appendChild(bb);
      t.appendChild(ss);
      b.appendChild(i);
      b.appendChild(t);
      b.onclick = function () { close(); fn(); };
      return b;
    }

    var q = encodeURIComponent(label || '');
    box.appendChild(item('◉', 'خرايط جوجل',
      Number(lat).toFixed(6) + ' , ' + Number(lon).toFixed(6),
      function () { open('https://www.google.com/maps/search/?api=1&query=' + lat + ',' + lon); }));
    box.appendChild(item('◎', 'خرايط آبل',
      'بتفتح على الآيفون والآيباد',
      function () { open('https://maps.apple.com/?ll=' + lat + ',' + lon + (q ? '&q=' + q : '')); }));
    if (kml) {
      box.appendChild(item('⬇', 'نزّل شكل القطعة (KML)',
        'يتفتح في Google Earth',
        function () {
          var nm = 'parcel-' + (label || '').replace(/[^\w\u0621-\u064A-]+/g, '_').slice(0, 40) + '.kml';
          download(new Blob([kml], { type: 'application/vnd.google-earth.kml+xml' }), nm);
          toast('اتنزّل ملف القطعة: ' + nm);
        }));
    }
    var cancel = document.createElement('button');
    cancel.className = 'sheet-cancel';
    cancel.textContent = 'إغلاق';
    box.appendChild(cancel);
    wrap.appendChild(back);
    wrap.appendChild(box);
    document.body.appendChild(wrap);

    function close() { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); }
    back.onclick = close;
    cancel.onclick = close;
  }

  function open(url) {
    var w = null;
    try { w = window.open(url, '_blank'); } catch (e) { w = null; }
    if (!w) { try { location.href = url; } catch (e) {} }
  }

  api.openMapChoice = function (lat, lon, label, kml) {
    if (lat == null || lon == null) { toast('القطعة دي ملهاش موقع'); return; }
    mapSheet(lat, lon, label, kml);
  };

  /* -------------------------------- البوابة -------------------------------- */

  /* شاشة كود الدخول: بتتقفل وبعدها بس البرنامج بيبدأ يحمّل */
  function gateShow(done) {
    function el(tag, cls, txt) {
      var e = document.createElement(tag);
      if (cls) e.className = cls;
      if (txt != null) e.textContent = txt;
      return e;
    }

    var wrap = el('div', 'gate');
    wrap.id = 'gate';
    var card = el('div', 'gate-card');

    var logo = el('div', 'gate-logo');
    var img = document.createElement('img');
    img.src = 'icons/icon-192.png';
    img.alt = '';
    img.width = 76;
    img.height = 76;
    logo.appendChild(img);

    var input = document.createElement('input');
    input.id = 'gateCode';
    input.className = 'gate-in';
    input.type = 'text';
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocapitalize', 'none');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('spellcheck', 'false');
    input.setAttribute('placeholder', 'كود الدخول');

    var err = el('div', 'gate-err');
    err.id = 'gateErr';
    var go = el('button', 'gate-btn', 'دخول');
    go.id = 'gateGo';
    go.type = 'button';

    card.appendChild(logo);
    card.appendChild(el('div', 'gate-name', 'الكيانات'));
    card.appendChild(el('div', 'gate-sub', 'اكتب كود الدخول عشان تفتح البرنامج'));
    card.appendChild(input);
    card.appendChild(err);
    card.appendChild(go);
    card.appendChild(el('div', 'gate-foot', 'Adel Tools'));
    wrap.appendChild(card);
    document.body.appendChild(wrap);

    function fail(msg) {
      err.textContent = msg;
      input.focus();
      try { input.select(); } catch (e) {}
    }

    function submit() {
      var v = gateNorm(input.value);
      if (!v) { fail('اكتب الكود الأول'); return; }
      go.disabled = true;
      gateDigest(v).then(function (hex) {
        go.disabled = false;
        if (hex !== GATE_HASH) { fail('الكود غلط — جرّب تاني'); return; }
        try { localStorage.setItem(GATE_KEY, GATE_HASH); } catch (e) {}
        if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
        done();
      }, function () {
        go.disabled = false;
        fail('مشكلة في التحقق — جرّب تاني');
      });
    }

    go.onclick = submit;
    input.onkeydown = function (e) {
      if (e.key === 'Enter') { e.preventDefault(); submit(); }
    };
    input.oninput = function () { if (err.textContent) err.textContent = ''; };
    setTimeout(function () { try { input.focus(); } catch (e) {} }, 120);
  }

  /* ------------------------------- boot -------------------------------- */

  window.NativeStore = api;

  var storeReady = openDb().then(function (d) {
    db = d;
    return readAll();
  }).catch(function () {
    fallback = true;
    db = null;
    loadLs();
    setTimeout(function () {
      toast('التخزين الدايم مش شغال في المتصفح ده (وضع خاص؟) — البيانات هتضيع لما تقفل التطبيق');
    }, 1200);
  }).then(function () {
    if (mem.kml && mem.kml.name) storeName = mem.kml.name;
  });

  /* البرنامج مايبدأش غير بعد ما الكود يتكتب صح (لو البوابة شغالة) */
  if (gateOk()) {
    window.NativeReady = storeReady;
  } else {
    window.NativeReady = new Promise(function (resolve) {
      gateShow(resolve);
    }).then(function () { return storeReady; });
  }

  /* a reload right after an import should still find the row: let the
     pending transaction finish before the page goes away */
  window.addEventListener('pagehide', function () {
    if (!fallback && db) { try { db.close(); } catch (e) {} }
  });
})();
