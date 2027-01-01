/* Interactive diagrams. Usage: <div class="viz" data-viz="split|compare|share|grid|ranges|join|topk|bars"></div>
   Anything already inside the element (a table, a sentence) is the no-JS and RSS fallback. */
(function () {
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function add(parent) {
    for (var i = 1; i < arguments.length; i++) parent.appendChild(arguments[i]);
    return parent;
  }
  // A row of toggle buttons; onPick(index) also fires once for the first option.
  function choices(label, names, onPick) {
    var g = el('div', 'group');
    g.setAttribute('role', 'group'); g.setAttribute('aria-label', label);
    var buttons = names.map(function (n, i) {
      var b = el('button', '', n); b.type = 'button';
      b.addEventListener('click', function () { pick(i); });
      g.appendChild(b); return b;
    });
    function pick(i) {
      buttons.forEach(function (b, j) { b.setAttribute('aria-pressed', String(i === j)); });
      onPick(i);
    }
    return { node: g, pick: pick };
  }
  function result() { var p = el('p', 'result'); p.setAttribute('aria-live', 'polite'); return p; }
  function num(n) { return n.toLocaleString('en-US'); }

  var kinds = {};

  // 280 segments of the benchmark table: 200,000 customers, inserted in order.
  kinds.grid = function (root) {
    var N = 280, PER = 200000 / N;
    var cases = [
      { name: '51 neighbours', keys: range(51000, 51050), label: 'Customers 51,000 to 51,050' },
      { name: '50 scattered', keys: range(1, 50).map(function (k) { return k * 4000; }), label: 'Every 4,000th customer' },
      { name: '40,000 in a row', keys: range(1, 40000), label: 'Customers 1 to 40,000' }
    ];
    function range(a, b) { var r = []; for (; a <= b; a++) r.push(a); return r; }
    var cells = el('div', 'cells'), out = result(), list = [];
    for (var i = 0; i < N; i++) list.push(cells.appendChild(el('i')));
    cells.setAttribute('aria-hidden', 'true');
    var pick = choices('Join keys', cases.map(function (c) { return c.name; }), function (n) {
      var hit = {};
      cases[n].keys.forEach(function (k) { hit[Math.floor((k - 1) / PER)] = 1; });
      list.forEach(function (c, i) { c.classList.toggle('on', !!hit[i]); });
      var read = Object.keys(hit).length;
      out.textContent = '';
      add(out, document.createTextNode(cases[n].label + ': read '), el('b', '', read), document.createTextNode(' of 280 segments.'));
    });
    add(root, add(el('div', 'controls'), pick.node), cells, out, el('p', 'hint', 'Each square is one segment of the index. Blue ones had to be read for the join.'));
    pick.pick(0);
  };

  // How a table's rows end up in segments, and where each min and max comes from.
  kinds.split = function (root) {
    var slices = [[42, 7, 93], [377, 318, 305], [501, 600, 560]], id = 0;
    var box = el('div', 'split');
    add(box, el('h4', '', 'orders table'), el('span'), el('h4', '', 'Index'));
    slices.forEach(function (ids, n) {
      var min = Math.min.apply(null, ids), max = Math.max.apply(null, ids), rows = el('ul', 'rows');
      ids.forEach(function (c) {
        var edge = c === min || c === max;
        add(rows, add(el('li', edge ? 'on' : ''), el('span', '', '#' + (++id)), el('span', '', 'customer ' + c)));
      });
      var arrow = el('span', 'arrow', '→'); arrow.setAttribute('aria-hidden', 'true');
      var card = add(el('div', 'seg'), el('b', '', 'Segment ' + (n + 1)), el('span', '', 'orders ' + (id - 2) + ' to ' + id),
        add(el('p', 'stats'), el('span', '', 'min ' + min), el('span', '', 'max ' + max)));
      add(box, rows, arrow, card);
    });
    add(root, box, el('p', 'hint', 'Highlighted values supply each segment\'s min and max customer id. Real segments hold far more rows.'));
  };

  // One or two rows of segments, each marked read or skipped. Pick with data-case.
  var OFF = 'Without pruning', ON = 'With pruning';
  var quarters = ['1 to 500', '501 to 1000', '1001 to 1500', '1501 to 2000'];
  function marks(names, pattern, notes) {
    return names.map(function (n, i) { return { name: n, on: pattern[i] === 'r', note: notes && notes[i] }; });
  }
  var titles = ['301 to 400', '101 to 200', '601 to 700', '401 to 500'];
  var cases = {
    timestamp: { lines: [['orders, one segment per year', marks(['2024', '2025', '2026', '2027'], 'srss')]],
      hint: 'All the picked timestamps fall on one day in November 2025.' },
    neighbours: { lines: [[OFF, marks(quarters, 'rrrr')], [ON, marks(quarters, 'srss')]],
      hint: 'Keys 510, 512 and 515. Only one segment can hold them.' },
    topk: { lines: [[OFF, marks(titles, 'rrrr')],
        [ON, marks(titles, 'rsrs', ['no cutoff', 'needs > 391', 'needs > 391', 'needs > 691'])]],
      hint: 'Titles are numbered. The cutoff is the third-best title found so far.' },
    scattered: { lines: [['Using only the range', marks(quarters, 'rrrr')], ['Using the range and the list', marks(quarters, 'rssr')]],
      hint: 'Keys 120 and 1720. The range 120 to 1720 touches every segment, but the list does not.' },
    random: { lines: [[ON, marks(['3 to 1996', '1 to 1987', '12 to 2000', '5 to 1991'], 'rrrr')]],
      hint: 'Looking for customer 512. Every segment could hold it, so none can be skipped.' }
  };
  kinds.compare = function (root) {
    var c = cases[root.dataset.case];
    c.lines.forEach(function (line) {
      var tiles = el('div', 'tiles four'), read = 0;
      line[1].forEach(function (m) {
        if (m.on) read++;
        var tile = add(el('div', 'seg ' + (m.on ? 'on' : 'off')), el('b', '', m.name), el('span', '', m.on ? 'read' : 'skip'));
        if (m.note) add(tile, el('span', 'note', m.note));
        add(tiles, tile);
      });
      add(root, add(el('div', 'line'), add(el('p', 'line-title'), el('b', '', line[0]), el('span', '', 'reads ' + read + ' of ' + line[1].length)), tiles));
    });
    add(root, el('p', 'hint', c.hint));
  };

  // The two benchmark joins that pruning did not help, as shares of 280 segments.
  kinds.share = function (root) {
    [['40,000 customers, pruning off', 56, 'skipped by the search'], ['40,000 customers, pruning on', 56, 'skipped by pruning'],
     ['Every customer, pruning off', 280, ''], ['Every customer, pruning on', 280, '']].forEach(function (x) {
      var bar = el('div', 'share'), a = el('span', 'on', x[1] + ' read');
      a.style.flexBasis = x[1] / 280 * 100 + '%'; add(bar, a);
      if (x[1] < 280) add(bar, el('span', '', 280 - x[1] + ' ' + x[2]));
      add(root, add(el('div', 'line'), add(el('p', 'line-title'), el('b', '', x[0])), bar));
    });
    add(root, el('p', 'hint', 'In each pair, both runs read the same segments. Pruning only adds the cost of checking.'));
  };

  // Min/max ranges against a filter the reader drags.
  kinds.ranges = function (root) {
    var MAX = 1200, N = 12, from = 420, width = 120, mode = 0;
    var wobble = [31, 7, 52, 18, 44, 3, 60, 25, 12, 48, 36, 9];
    function seg(i) {
      if (mode === 0) return [i * 100 + 1, (i + 1) * 100];
      if (mode === 1) return [Math.max(1, i * 100 - 90 - wobble[i]), Math.min(MAX, (i + 1) * 100 + 80 + wobble[11 - i])];
      return [1 + wobble[i], MAX - wobble[(i + 5) % N]];
    }
    var lanes = el('div', 'lanes'), rows = [], out = result(), hint = el('p', 'hint');
    for (var i = 0; i < N; i++) {
      var lane = el('div', 'lane'), track = el('span', 'track'), bar = el('span', 'bar'), verdict = el('span');
      add(lanes, add(lane, el('span', '', 'S' + (i + 1)), add(track, bar), verdict));
      rows.push({ lane: lane, bar: bar, verdict: verdict });
    }
    var win = el('div', 'window'), band = el('i');
    add(lanes, add(win, band));
    function slider(name, min, max, value, set) {
      var l = el('label', 'slide', name), r = el('input');
      r.type = 'range'; r.min = min; r.max = max; r.step = 10; r.value = value;
      r.addEventListener('input', function () { set(+r.value); draw(); });
      return add(l, r);
    }
    var hints = [
      'Inserted in order: each segment holds its own slice, so a narrow filter touches one or two.',
      'Nearly in order: ranges overlap, so a few more segments survive.',
      'Random order: every segment spans almost everything, so nothing can be ruled out.'
    ];
    function draw() {
      var hi = Math.min(MAX, from + width), read = 0;
      band.style.left = from / MAX * 100 + '%';
      band.style.width = (hi - from) / MAX * 100 + '%';
      rows.forEach(function (r, i) {
        var s = seg(i), on = s[1] >= from && s[0] <= hi;
        if (on) read++;
        r.lane.classList.toggle('on', on);
        r.lane.title = 'S' + (i + 1) + ': min ' + s[0] + ', max ' + s[1];
        r.bar.style.left = s[0] / MAX * 100 + '%';
        r.bar.style.width = (s[1] - s[0]) / MAX * 100 + '%';
        r.verdict.textContent = on ? 'read' : 'skip';
      });
      out.textContent = '';
      add(out, document.createTextNode('customer_id BETWEEN ' + num(from) + ' AND ' + num(hi) + ': skip '), el('b', '', N - read), document.createTextNode(' of 12 segments.'));
      hint.textContent = hints[mode];
    }
    var order = choices('How rows were inserted', ['In order', 'Nearly in order', 'Random'], function (m) { mode = m; draw(); });
    add(root,
      add(el('div', 'controls'), order.node),
      add(el('div', 'controls'),
        slider('Start', 1, 1190, from, function (v) { from = v; }),
        slider('Width', 0, 600, width, function (v) { width = v; })),
      lanes, out, hint);
    order.pick(0);
  };

  // A hash join, step by step.
  kinds.join = function (root) {
    var customers = [[42, 'au'], [120, 'uk'], [510, 'nz'], [512, 'nz'], [515, 'nz'], [990, 'au'], [1720, 'uk']];
    var segs = [[1, 500], [501, 1000], [1001, 1500], [1501, 2000]];
    var regions = ['nz', 'au', 'uk'], region = 'nz', step = 0, timer = null;
    var steps = ['Build', 'Publish filter', 'Check statistics', 'Scan'];
    var notes = [
      'Ready. There is no filter on orders yet.',
      'The join reads customers and keeps the matching ids.',
      'Those ids become a filter on orders: a range and a list.',
      'Each segment is compared with the filter, using only its min and max.',
      'Only the surviving segments are opened and read.'
    ];
    var rows = el('ul', 'rows'), filter = el('div', 'filter mono'), box = el('div', 'segs'), out = result();
    var rowEls = customers.map(function (c) { return rows.appendChild(add(el('li'), el('span', '', c[0]), el('span', '', c[1]))); });
    var segEls = segs.map(function (s, i) {
      var d = el('div', 'seg'), why = el('span');
      add(box, add(d, el('b', '', s[0] + '–' + s[1]), why));
      return { d: d, why: why };
    });
    var next = el('button', 'go', ''), reset = el('button', 'plain', 'Start over');
    next.type = reset.type = 'button';
    function stop() { clearInterval(timer); timer = null; }
    function draw() {
      var keys = customers.filter(function (c) { return c[1] === region; }).map(function (c) { return c[0]; });
      var lo = keys[0], hi = keys[keys.length - 1], read = 0;
      rowEls.forEach(function (r, i) { r.classList.toggle('on', step >= 1 && customers[i][1] === region); });
      filter.textContent = step < 2 ? '(nothing yet)' :
        'customer_id >= ' + lo + ' AND customer_id <= ' + hi + ' AND customer_id IN (' + keys.join(', ') + ')';
      segEls.forEach(function (e, i) {
        var s = segs[i], inRange = s[1] >= lo && s[0] <= hi;
        var inList = keys.filter(function (k) { return k >= s[0] && k <= s[1]; });
        var on = inRange && inList.length > 0;
        if (on) read++;
        e.d.classList.toggle('on', step >= 3 && on);
        e.d.classList.toggle('off', step >= 3 && !on);
        e.why.textContent = step < 3 ? 'not opened' :
          on ? (step >= 4 ? 'reading rows for ' : 'may contain ') + inList.join(', ') :
          inRange ? 'skip: inside the range, but no listed id fits' : 'skip: outside the range';
      });
      out.textContent = '';
      if (step === 4) add(out, document.createTextNode('Read '), el('b', '', read), document.createTextNode(' of 4 segments.'));
      else out.textContent = notes[step];
      next.textContent = step === 4 ? 'Done' : (step + 1) + '. ' + steps[step];
      next.disabled = step === 4;
    }
    next.addEventListener('click', function () { stop(); if (step < 4) step++; draw(); });
    reset.addEventListener('click', function () { stop(); step = 0; draw(); });
    var pick = choices('Region', regions.map(function (r) { return "region '" + r + "'"; }), function (i) { stop(); region = regions[i]; draw(); });
    var left = el('div'), right = el('div');
    add(left, el('h4', '', 'customers (build side)'), rows);
    add(right, el('h4', '', 'Filter sent to orders'), filter, box);
    add(root, add(el('div', 'controls'), pick.node, next, reset), add(el('div', 'flow'), left, right), out);
    pick.pick(0);
    whenSeen(root, function () {
      timer = setInterval(function () { if (step < 4) { step++; draw(); } else stop(); }, 1500);
    });
  };

  // Top-K: the cutoff tightens as segments are read.
  kinds.topk = function (root) {
    var stored = [4, 2, 7, 1, 8, 5, 3, 6]; // segment n holds values (n-1)*100+1 .. n*100
    var desc = true, best = false, at = 0, timer = null, tiles = el('div', 'tiles');
    var topEl = el('div', 'filter mono'), cutEl = el('div', 'filter mono'), out = result();
    var next = el('button', 'go', 'Next segment'), play = el('button', 'plain', 'Play'), reset = el('button', 'plain', 'Start over');
    [next, play, reset].forEach(function (b) { b.type = 'button'; });
    function rowsOf(n) { return desc ? [n * 100, n * 100 - 4, n * 100 - 9] : [(n - 1) * 100 + 1, (n - 1) * 100 + 5, (n - 1) * 100 + 10]; }
    function better(a, b) { return desc ? b - a : a - b; }
    function run() {
      var order = best ? stored.slice().sort(better) : stored, top = [], read = 0, skipped = 0;
      tiles.textContent = '';
      order.forEach(function (n, i) {
        var lo = (n - 1) * 100 + 1, hi = n * 100, state = 'waiting', cls = '';
        if (i < at) {
          var cut = top.length === 3 ? top[2] : null;
          if (cut !== null && (desc ? hi <= cut : lo >= cut)) { state = 'skipped'; cls = ' off'; skipped++; }
          else { state = 'read'; cls = ' on'; read++; top = top.concat(rowsOf(n)).sort(better).slice(0, 3); }
        }
        add(tiles, add(el('div', 'seg' + cls), el('b', '', lo + '–' + hi), el('span', '', state)));
      });
      topEl.textContent = top.length ? top.join(', ') : '(empty)';
      cutEl.textContent = top.length === 3 ? 'title ' + (desc ? '> ' : '< ') + top[2] : '(none yet)';
      out.textContent = '';
      add(out, document.createTextNode('Read '), el('b', '', read), document.createTextNode(', skipped '), el('b', '', skipped), document.createTextNode(at === 8 ? ' of 8 segments.' : ' so far.'));
      next.disabled = play.disabled = at === 8;
    }
    function stop() { clearInterval(timer); timer = null; play.textContent = 'Play'; }
    function start() {
      if (at === 8) { at = 0; run(); }
      play.textContent = 'Pause';
      timer = setInterval(function () { at++; run(); if (at >= 8) stop(); }, 900);
    }
    next.addEventListener('click', function () { stop(); if (at < 8) at++; run(); });
    play.addEventListener('click', function () { if (timer) stop(); else start(); });
    reset.addEventListener('click', function () { stop(); at = 0; run(); });
    var dir = choices('Sort direction', ['DESC', 'ASC'], function (i) { stop(); desc = i === 0; at = 0; run(); });
    var ord = choices('Read order', ['Stored order', 'Best first (idea)'], function (i) { stop(); best = i === 1; at = 0; run(); });
    var a = el('div'), b = el('div');
    add(a, el('h4', '', 'Best 3 rows so far'), topEl);
    add(b, el('h4', '', 'Filter on the scan'), cutEl);
    add(root, add(el('div', 'controls'), dir.node, ord.node, next, play, reset), tiles, add(el('div', 'state'), a, b), out);
    dir.pick(0); ord.pick(0);
    whenSeen(root, start);
  };

  // Paired bars read from the table inside: Query | Segments skipped | off ms | on ms.
  kinds.bars = function (root, fallback) {
    var table = fallback.querySelector('table');
    var data = [].map.call(table.tBodies[0].rows, function (r) {
      return [].map.call(r.cells, function (c) { return c.textContent.trim(); });
    });
    var max = Math.max.apply(null, data.map(function (d) { return Math.max(parseFloat(d[2]), parseFloat(d[3])); }));
    var legend = el('p', 'legend'), bars = [];
    [['', 'Pruning off'], ['on', 'Pruning on']].forEach(function (k) { add(legend, add(el('span'), el('i', k[0]), document.createTextNode(k[1]))); });
    add(root, legend);
    data.forEach(function (d) {
      var pair = el('div', 'pair');
      add(pair, add(el('p'), document.createTextNode(d[0]), el('span', '', d[1] + ' skipped')));
      [d[2], d[3]].forEach(function (v, i) {
        var row = el('div', 'hbar' + (i ? ' on' : '')), bar = el('i');
        row.title = (i ? 'Pruning on: ' : 'Pruning off: ') + v;
        bar.style.width = '0';
        bars.push([bar, parseFloat(v) / max * 76]);
        add(pair, add(row, bar, document.createTextNode(v)));
      });
      add(root, pair);
    });
    var det = el('details');
    add(root, add(det, el('summary', '', 'Show as a table'), table));
    function grow() { bars.forEach(function (b) { b[0].style.width = b[1] + '%'; }); }
    grow();
  };

  // Autoplay once when scrolled into view, unless the reader prefers less motion.
  function whenSeen(node, fn) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) return;
    var used = false;
    node.addEventListener('pointerdown', function () { used = true; }, { capture: true });
    node.addEventListener('click', function () { used = true; }, { capture: true });
    var seen = new IntersectionObserver(function (es) {
      if (!es[0].isIntersecting) return;
      seen.disconnect();
      if (!used) fn();
    }, { threshold: 0.6 });
    seen.observe(node);
  }

  document.querySelectorAll('[data-viz]').forEach(function (root) {
    var make = kinds[root.dataset.viz];
    if (!make) return;
    var fallback = el('div');
    while (root.firstChild) fallback.appendChild(root.firstChild);
    make(root, fallback);
  });
})();
