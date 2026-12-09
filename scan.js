/* EVA Vendite — riconoscimento carte da foto.
   Foto → lettura del testo sul telefono (Tesseract, gratuito, nessun server) → codice carta →
   cataloghi pubblici gratuiti (YGOPRODeck per Yu-Gi-Oh!, TCGdex per Pokémon) → pezzo compilato.
   Le foto restano sul telefono (IndexedDB). Niente IA a pagamento, niente account. */
(function () {
  'use strict';
  var E = window.EVA;
  if (!E) return;

  /* ---------- foto sul telefono ---------- */
  var dbp = null;
  function idb() {
    if (dbp) return dbp;
    dbp = new Promise(function (res, rej) {
      var r = indexedDB.open('eva_foto', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('foto'); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
    return dbp;
  }
  function tx(mode, fn) {
    return idb().then(function (db) {
      return new Promise(function (res, rej) {
        var t = db.transaction('foto', mode), st = t.objectStore('foto'), out;
        var rq = fn(st); if (rq) rq.onsuccess = function () { out = rq.result; };
        t.oncomplete = function () { res(out); }; t.onerror = function () { rej(t.error); };
      });
    });
  }
  var putFoto = function (id, blob) { return tx('readwrite', function (s) { s.put(blob, id); }); };
  var getFoto = function (id) { return tx('readonly', function (s) { return s.get(id); }); };
  var delFoto = function (id) { return tx('readwrite', function (s) { s.delete(id); }); };

  function loadImg(file) {
    return new Promise(function (res, rej) {
      var u = URL.createObjectURL(file), im = new Image();
      im.onload = function () { res(im); }; im.onerror = function () { rej(new Error('foto non leggibile')); }; im.src = u;
    });
  }
  function canvasOf(src, max, crop) {
    var sx = 0, sy = 0, sw = src.width, sh = src.height;
    if (crop) { sx = crop[0] * sw; sy = crop[1] * sh; sw = crop[2] * sw; sh = crop[3] * sh; }
    var s = Math.min(max / Math.max(sw, sh), crop ? 3 : 1);
    var c = document.createElement('canvas'); c.width = Math.round(sw * s); c.height = Math.round(sh * s);
    var x = c.getContext('2d'); x.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
    if (crop) { // scala di grigi + contrasto: il testo piccolo si legge meglio
      var d = x.getImageData(0, 0, c.width, c.height), p = d.data;
      for (var i = 0; i < p.length; i += 4) { var g = 0.299 * p[i] + 0.587 * p[i + 1] + 0.114 * p[i + 2]; g = g < 128 ? g * 0.6 : 255 - (255 - g) * 0.6; p[i] = p[i + 1] = p[i + 2] = g; }
      x.putImageData(d, 0, 0);
    }
    return c;
  }
  function blobOf(c) { return new Promise(function (r) { c.toBlob(r, 'image/jpeg', 0.8); }); }

  /* ---------- lettura del testo (Tesseract) ---------- */
  var libP = null, workerP = null;
  function lib() {
    if (window.Tesseract) return Promise.resolve();
    if (libP) return libP;
    libP = new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = new URL('ocr/tesseract.min.js', location.href).href;
      s.onload = res; s.onerror = function () { libP = null; rej(new Error('lettore di testo non scaricato: serve internet la prima volta')); };
      document.head.appendChild(s);
    });
    return libP;
  }
  function worker() {
    if (workerP) return workerP;
    workerP = lib().then(function () {
      var base = new URL('ocr/', location.href).href;
      return Tesseract.createWorker('eng', 1, { workerPath: base + 'worker.min.js', corePath: base, langPath: base, gzip: true });
    }).catch(function (e) { workerP = null; throw e; });
    return workerP;
  }
  function ocr(canvas) { return worker().then(function (w) { return w.recognize(canvas); }).then(function (r) { return r.data.text || ''; }); }

  /* ---------- riconoscimento del codice ---------- */
  var YLANG = { EN: 'en', E: 'en', FR: 'fr', F: 'fr', DE: 'de', G: 'de', IT: 'it', I: 'it', SP: 'es', S: 'es', PT: 'pt', P: 'pt', JP: 'jp', J: 'jp', KR: 'ko', K: 'ko' };
  function digits(s) { return s.replace(/O/g, '0').replace(/[IL]/g, '1').replace(/S/g, '5').replace(/B/g, '8').replace(/Z/g, '2'); }
  function parseYgo(t) {
    var T = t.toUpperCase().replace(/[‐-―]/g, '-');
    var re = /\b([A-Z0-9]{2,4}[A-Z0-9])\s?-\s?(EN|FR|DE|IT|SP|PT|JP|KR|E|F|G|I|S|P|J|K)?\s?([0-9OILSBZ]{3})\b/g, m;
    while ((m = re.exec(T))) {
      var set = m[1], lg = m[2] || 'EN', n = digits(m[3]);
      if (!/^\d{3}$/.test(n) || /^\d+$/.test(set)) continue;
      return { set: set, code: set + '-' + (m[2] || '') + n, en: set + '-EN' + n, lang: YLANG[lg] || 'en' };
    }
    return null;
  }
  function parsePoke(t, top) {
    var m = t.replace(/[|\\]/g, '/').match(/\b(\d{1,3})\s*\/\s*(\d{2,3})\b/);
    if (!m) return null;
    var name = '';
    (top || t).split('\n').some(function (l) {
      var w = l.replace(/[^A-Za-zÀ-ÿ'\- ]/g, ' ').trim().split(/\s+/).filter(function (x) { return x.length >= 3 && !/^(PV|HP|KP|PS|STAGE|BASE|BASIC|NIVEAU|STADE|BASIS)$/i.test(x); });
      if (w.length) { name = w[0]; return true; } return false;
    });
    return { num: String(parseInt(m[1], 10)), den: parseInt(m[2], 10), name: name };
  }

  /* ---------- cataloghi pubblici ---------- */
  function getJson(url, ms) {
    var c = window.AbortController ? new AbortController() : null;
    var to = setTimeout(function () { if (c) c.abort(); }, ms || 12000);
    return fetch(url, c ? { signal: c.signal } : {}).then(function (r) {
      clearTimeout(to); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json();
    });
  }
  function ygo(code) {
    var base = 'https://db.ygoprodeck.com/api/v7/';
    return getJson(base + 'cardsetsinfo.php?setcode=' + encodeURIComponent(code.en)).then(function (s) {
      if (!s || !s.id) throw new Error('codice non trovato');
      var lq = ['fr', 'de', 'it', 'pt'].indexOf(code.lang) >= 0 ? '&language=' + code.lang : '';
      return getJson(base + 'cardinfo.php?id=' + s.id + lq).catch(function () { return getJson(base + 'cardinfo.php?id=' + s.id); }).then(function (ci) {
        var c = ci && ci.data && ci.data[0] || {}, pr = c.card_prices && c.card_prices[0] || {};
        return { gioco: 'Yu-Gi-Oh!', nome: c.name || s.name, set: code.code + ' · ' + s.set_name + ' · ' + s.set_rarity, lingua: code.lang,
          rif: parseFloat(pr.cardmarket_price) || null, fonte: 'YGOPRODeck (prezzo Cardmarket generico, non è media dei venduti)', certo: true, venduti: false };
      });
    });
  }
  function poke(p) {
    var langs = ['fr', 'en', 'de', 'it', 'es'], i = 0;
    function next() {
      if (i >= langs.length) return Promise.reject(new Error('carta non trovata'));
      var lg = langs[i++];
      var q = 'https://api.tcgdex.net/v2/' + lg + '/cards?localId=' + encodeURIComponent(p.num) + (p.name ? '&name=' + encodeURIComponent(p.name) : '');
      return getJson(q).then(function (list) {
        if (!list || !list.length) return next();
        return Promise.all(list.slice(0, 8).map(function (c) { return getJson('https://api.tcgdex.net/v2/' + lg + '/cards/' + encodeURIComponent(c.id)).catch(function () { return null; }); }))
          .then(function (det) {
            det = det.filter(Boolean);
            var hit = det.filter(function (d) { var cc = d.set && d.set.cardCount || {}; return cc.official === p.den || cc.total === p.den; })[0];
            var d = hit || (det.length === 1 ? det[0] : null);
            if (!d) return next();
            var cm = d.pricing && d.pricing.cardmarket || {};
            return { gioco: 'Pokémon', nome: d.name, set: (d.set ? d.set.name + ' ' : '') + d.localId + '/' + p.den + (d.rarity ? ' · ' + d.rarity : ''), lingua: lg,
              rif: cm.avg30 || cm.trend || cm.avg || null, fonte: 'TCGdex: media venduti Cardmarket 30 gg (tutte le lingue)', certo: !!hit, venduti: !!(cm.avg30) };
          });
      }).catch(function (e) { if (/HTTP 4/.test(e.message)) return next(); throw e; });
    }
    return next();
  }

  /* ---------- prezzo e canale con le Regole prezzi v1 ---------- */
  function r2(n) { return Math.round(n * 100) / 100; }
  function prezzi(rif, lingua) {
    if (rif == null) return { canale: 'Cardmarket', prezzo: null, minimo: null };
    var canale = ['fr', 'de', 'it', 'pt'].indexOf(lingua) >= 0 || rif < 5 ? 'Cardmarket' : 'Vinted ES';
    var prezzo = canale === 'Cardmarket' ? r2(rif * 0.95) : r2(rif * 1.15);
    return { canale: canale, prezzo: Math.max(prezzo, 0.02), minimo: r2(rif * 0.8) };
  }

  /* ---------- una foto ---------- */
  function una(file) {
    return loadImg(file).then(function (im) {
      var full = canvasOf(im, 1800), keep = canvasOf(im, 900);
      return Promise.all([ocr(full), ocr(canvasOf(im, 1600, [0, 0.82, 1, 0.18])), ocr(canvasOf(im, 1600, [0, 0, 1, 0.16])), ocr(canvasOf(im, 1600, [0.5, 0.55, 0.5, 0.2])), blobOf(keep)])
        .then(function (r) {
          var all = r[0] + '\n' + r[1] + '\n' + r[3], top = r[2], blob = r[4];
          var y = parseYgo(all), p = y ? null : parsePoke(all, top);
          var look = y ? ygo(y) : p ? poke(p) : Promise.reject(new Error('codice non letto'));
          return look.then(function (info) { return { info: info, blob: blob }; },
            function (e) { return { err: e.message, blob: blob, guess: y ? y.code : p ? (p.name + ' ' + p.num + '/' + p.den) : '', text: all.replace(/\s+/g, ' ').slice(0, 160) }; });
        });
    });
  }

  function crea(res) {
    var S = E.state(), it;
    var id = 'i' + Date.now() + Math.floor(Math.random() * 1000);
    if (res.info) {
      var f = res.info, pz = prezzi(f.rif, f.lingua);
      var note = 'Riconosciuta da foto il ' + E.today() + '. Riferimento ' + (f.rif != null ? E.eur(f.rif) : 'non trovato') + ' da ' + f.fonte + '. Condizione presunta: controllala.' + (f.rif > 30 ? ' Sopra 30 €: controlla i venduti reali.' : (!f.venduti && f.rif >= 5 ? ' Prezzo non basato sui venduti: controlla i venduti.' : ''));
      it = { id: id, nome: f.nome, tipo: 'Carta TCG', gioco: f.gioco, set: f.set, linguaCarta: f.lingua, cond: 'NM', qta: 1, costo: null,
        prezzo: pz.prezzo, minimo: pz.minimo, canale: pz.canale, ubi: 'Spagna', difetti: '', note: note, rif: f.rif, rifFonte: f.fonte, rifData: E.today(),
        stato: f.certo && f.rif != null && f.rif <= 30 && (f.venduti || f.rif < 5) ? 'da_pubblicare' : 'da_controllare', pubblicatoSu: [], creato: E.today(), foto: true };
    } else {
      it = { id: id, nome: res.guess ? 'Da controllare: ' + res.guess : 'Carta da controllare', tipo: 'Carta TCG', gioco: '', set: '', linguaCarta: '', cond: 'NM', qta: 1, costo: null,
        prezzo: null, minimo: null, canale: 'Cardmarket', ubi: 'Spagna', difetti: '', note: 'Foto non riconosciuta (' + res.err + '). Testo letto: ' + (res.text || '—'),
        stato: 'da_controllare', pubblicatoSu: [], creato: E.today(), foto: true };
    }
    // doppione: stessa carta, lingua e condizione → aumenta la quantità
    var dup = S.items.filter(function (x) { return res.info && x.nome === it.nome && x.set === it.set && x.linguaCarta === it.linguaCarta && x.cond === it.cond && x.stato !== 'in_lotto' && x.qta > 0; })[0];
    if (dup) { dup.qta += 1; return Promise.resolve({ ok: true, dup: true, it: dup }); }
    it.sku = E.nextSku('Carta TCG');
    S.items.push(it);
    return putFoto(id, res.blob).then(function () { return { ok: it.stato === 'da_pubblicare', it: it }; }, function () { it.foto = false; return { ok: it.stato === 'da_pubblicare', it: it }; });
  }

  var busy = false;
  function run(files) {
    files = Array.prototype.slice.call(files || []);
    if (!files.length || busy) return;
    busy = true; var ok = 0, chk = 0, dup = 0, n = files.length;
    E.say('Preparo il lettore di testo…', 'ok', true);
    var chain = Promise.resolve();
    files.forEach(function (f, k) {
      chain = chain.then(function () {
        E.say('Riconosco la carta ' + (k + 1) + ' di ' + n + '…', 'ok', true);
        return una(f).then(crea).then(function (r) { if (r.dup) dup++; else if (r.ok) ok++; else chk++; E.save(); });
      }).catch(function (e) {
        chk++; E.say('Errore sulla foto ' + (k + 1) + ': ' + e.message, 'err', true);
      });
    });
    chain.then(function () {
      busy = false; E.save(); E.goPezzi(chk ? 'da_controllare' : 'attivi');
      E.say(ok + (ok === 1 ? ' carta pronta' : ' carte pronte') + (dup ? ', ' + dup + ' doppioni sommati' : '') + (chk ? ', ' + chk + ' da controllare' : '') + '.');
    });
  }

  /* ---------- miniature ---------- */
  var urls = {};
  function thumbs() {
    var imgs = document.querySelectorAll('img[data-foto]');
    Array.prototype.forEach.call(imgs, function (img) {
      var id = img.getAttribute('data-foto');
      if (urls[id]) { img.src = urls[id]; return; }
      getFoto(id).then(function (b) { if (b) { urls[id] = URL.createObjectURL(b); img.src = urls[id]; } else img.remove(); }).catch(function () { img.remove(); });
    });
  }
  function remove(id) { if (urls[id]) { URL.revokeObjectURL(urls[id]); delete urls[id]; } return delFoto(id).catch(function () {}); }

  window.EVAscan = { run: run, thumbs: thumbs, remove: remove, _parseYgo: parseYgo, _parsePoke: parsePoke, _prezzi: prezzi };
})();
