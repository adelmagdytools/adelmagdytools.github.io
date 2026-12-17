/* الكيانات — جسر نسخة الويب.
   بيوفر نفس واجهة window.NativeStore اللي تطبيق الأندرويد بيوفرها،
   بس التخزين هنا IndexedDB والملفات بتنزل من المتصفح.
   ملف الواجهة (index.html) واحد للنسختين، فلو الجسر اتحسن لازم النسختين يستفيدوا. */
(function () {
  'use strict';

  var VERSION = '1.2.12-web.1';
  var DB_NAME = 'parcels-web';
  var DB_VER = 1;
  var LS_KEY = 'parcels-web-store';

  var mem = { kml: null, imports: [], ownership: {} };
  var db = null;
  var fallback = false;
  var lastExcel = null;
  var storeName = null;          // اسم الملف المستورد، للعرض في نسخة الاحتياطي

  /* ------------------------------ utilities ------------------------------ */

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

  /* ------------------------------- boot -------------------------------- */

  window.NativeStore = api;

  window.NativeReady = openDb().then(function (d) {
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

  /* a reload right after an import should still find the row: let the
     pending transaction finish before the page goes away */
  window.addEventListener('pagehide', function () {
    if (!fallback && db) { try { db.close(); } catch (e) {} }
  });
})();
