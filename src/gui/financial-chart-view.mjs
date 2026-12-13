// Generated from financial-chart-view.mts. Change the TypeScript and run node scripts/browser-assets.mjs --write.
function record(value) {
    return value !== null && typeof value === 'object';
}
const NS = 'http://www.w3.org/2000/svg';
const COLORS = [
    '#1565c0',
    '#00796b',
    '#9c3364',
    '#8a4d00',
    '#5237ad',
    '#725244',
    '#407651',
    '#396071'
];
const fmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 6 });
const tickFmt = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2, useGrouping: false });
const compactTick = new Intl.NumberFormat('zh-CN', {
    notation: 'compact',
    maximumFractionDigits: 2
});
const scientificTick = new Intl.NumberFormat('zh-CN', {
    notation: 'scientific',
    maximumFractionDigits: 2
});
const tick = (v) => Math.abs(v) >= 1e4
    ? compactTick.format(v)
    : v !== 0 && Math.abs(v) < 0.01
        ? scientificTick.format(v)
        : tickFmt.format(v);
const keyTick = (key, max) => /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(key) && Number.isFinite(Number(key))
    ? tick(Number(key))
    : key.slice(0, max);
// Choose readable 1/2/2.5/5 × 10ⁿ steps. Work relative to an exact baseline
// on narrow ranges at a large magnitude, so reduced-precision ticks stay distinct.
function verticalScale(min, max, zeroBased) {
    if (zeroBased) {
        min = Math.min(min, 0);
        max = Math.max(max, 0);
    }
    const magnitude = Math.max(Math.abs(min), Math.abs(max));
    const useOffset = !zeroBased &&
        min !== 0 &&
        Math.sign(min) === Math.sign(max) &&
        (max === min
            ? magnitude < 1
            : max - min < Math.max(magnitude * 0.002, magnitude >= 0.01 ? 0.04 : 0));
    const offset = useOffset ? min : 0;
    let lo = min - offset, hi = max - offset;
    if (lo === hi) {
        if (zeroBased && lo === 0)
            hi = 1;
        else {
            const pad = magnitude === 0 ? 0.01 : Math.max(magnitude * 0.01, Number.MIN_VALUE);
            lo -= pad;
            hi += pad;
        }
    }
    else if (!zeroBased) {
        const pad = (hi - lo) * 0.06;
        lo -= pad;
        hi += pad;
    }
    const width = hi - lo, estimate = width / 4;
    const power = 10 ** Math.floor(Math.log10(estimate));
    if (!Number.isFinite(power) || power <= 0)
        return { offset, lo, hi, ticks: [lo, hi] };
    const ratio = estimate / power;
    const step = ([1, 2, 2.5, 5, 10].find((v) => v >= ratio) ?? NaN) * power;
    if (!Number.isFinite(step) || step <= 0)
        return { offset, lo, hi, ticks: [lo, hi] };
    const start = Math.floor(lo / step), end = Math.ceil(hi / step);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end - start > 8 || start >= end)
        return { offset, lo, hi, ticks: [lo, hi] };
    const roundedLo = start * step, roundedHi = end * step;
    // Roundoff on the bounds must never put the actual mark outside the plot.
    lo = Math.min(lo, roundedLo);
    hi = Math.max(hi, roundedHi);
    return {
        offset,
        lo,
        hi,
        ticks: Array.from({ length: end - start + 1 }, (_, i) => (start + i) * step)
    };
}
const number = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e9;
const safe = (s) => typeof s === 'string' && s.length <= 200 && !/[\p{C}]/u.test(s);
const candle = (v) => record(v) &&
    Object.keys(v).sort().join(',') === 'close,high,low,open' &&
    number(v.open) &&
    number(v.high) &&
    number(v.low) &&
    number(v.close) &&
    v.low > 0 &&
    v.low <= Math.min(v.open, v.close) &&
    v.high >= Math.max(v.open, v.close);
const dualKinds = {
    'dual-combo': 'financial-dual-combo',
    'dual-line': 'financial-dual-line',
    'stacked-area-line': 'financial-stacked-area-line'
};
const dualCharts = Object.keys(dualKinds);
const timeCharts = ['line', 'candlestick', 'multi-line', 'area', ...dualCharts];
const suppliedBases = {
    'user-supplied': 'user-supplied',
    'agent-supplied': 'agent-supplied',
    'source-checked': 'document-reported'
};
const supplied = (view) => typeof view.basis === 'string' &&
    Object.hasOwn(suppliedBases, view.basis) &&
    suppliedBases[view.basis] === view.provenance;
const newCharts = ['heatmap', 'combo', 'multi-line', 'area', ...dualCharts];
const seriesBounds = (chart) => chart === 'heatmap'
    ? [2, 12]
    : chart === 'combo'
        ? [2, 2]
        : chart === 'multi-line'
            ? [2, 4]
            : chart === 'stacked-area-line'
                ? [3, 4]
                : dualCharts.includes(chart)
                    ? [2, 2]
                    : ['line', 'bar', 'stacked'].includes(chart)
                        ? [1, 4]
                        : [1, 1];
function valid(view) {
    if (!record(view) || typeof view.chart !== 'string' || typeof view.provenance !== 'string')
        return false;
    const { chart, keys, series } = view;
    const [min, max] = seriesBounds(chart);
    if (view?.schemaVersion !== 'financial-chart-view@1' ||
        typeof view.integrity !== 'string' ||
        !/^[a-f0-9]{64}$/.test(view.integrity) ||
        !['line', 'bar', 'pie', 'candlestick', 'stacked', ...newCharts].includes(view.chart) ||
        !safe(view.title) ||
        !safe(view.unit) ||
        !safe(view.basis) ||
        !(safe(view.asOf) ||
            (view.asOf === null &&
                supplied(view) &&
                ['bar', 'stacked', 'pie', 'heatmap', 'combo'].includes(view.chart))) ||
        (view.periodStart !== null && !safe(view.periodStart)) ||
        ![
            'synthetic',
            'provider-reported',
            'document-reported',
            'user-supplied',
            'agent-supplied'
        ].includes(view.provenance) ||
        !Array.isArray(keys) ||
        keys.length < (newCharts.includes(chart) ? 2 : 1) ||
        keys.length > (timeCharts.includes(chart) ? 180 : chart === 'heatmap' ? 12 : 24) ||
        !keys.every(safe) ||
        !Array.isArray(series) ||
        series.length < min ||
        series.length > max)
        return false;
    if (timeCharts.includes(chart) &&
        !keys.every((x, i) => /^\d{4}-\d{2}-\d{2}$/.test(x) &&
            Number.isFinite(Date.parse(x)) &&
            (i === 0 || x > keys[i - 1])))
        return false;
    if (!series.every((s) => record(s) &&
        safe(s.label) &&
        Array.isArray(s.values) &&
        s.values.length === keys.length &&
        s.values.every((v) => v === null || (chart === 'candlestick' ? candle(v) : number(v)))))
        return false;
    if (newCharts.includes(chart) &&
        (!supplied(view) ||
            new Set(keys).size !== keys.length ||
            new Set(series.map((s) => s.label)).size !== series.length ||
            series.some((s) => !s.values.some(number))))
        return false;
    if (chart === 'combo' && (series[0].mark !== 'bar' || series[1].mark !== 'line'))
        return false;
    if (dualCharts.includes(chart)) {
        if (!record(view.axes) || !record(view.axes.right) || !record(view.axes.left))
            return false;
        const rightUnit = view.axes.right.unit, leftUnit = view.axes.left.unit;
        const stackArea = chart === 'stacked-area-line';
        if (view.kind !== dualKinds[chart] ||
            !safe(leftUnit) ||
            !safe(rightUnit) ||
            leftUnit !== view.unit ||
            rightUnit === leftUnit ||
            !series.every((s, i) => {
                const right = i === series.length - 1;
                return (s.axis === (right ? 'right' : 'left') &&
                    s.unit === (right ? rightUnit : leftUnit) &&
                    s.mark === (right || chart === 'dual-line' ? 'line' : stackArea ? 'area' : 'bar') &&
                    (!stackArea ||
                        s.values.every((v) => v === null || (typeof v === 'number' && v >= 0 && (!right || v <= 100)))));
            }) ||
            (stackArea &&
                (rightUnit !== '%' ||
                    leftUnit === '%' ||
                    !keys.some((_, j) => j > 0 &&
                        series.slice(0, -1).every((s) => s.values[j] !== null && s.values[j - 1] !== null)))))
            return false;
    }
    else if (view.axes !== undefined ||
        series.some((s) => s.axis !== undefined || s.unit !== undefined))
        return false;
    if (chart === 'candlestick' && supplied(view) && view.kind !== 'financial-ohlc')
        return false;
    if (view.kind === 'financial-ohlc' &&
        (chart !== 'candlestick' ||
            !supplied(view) ||
            !['CNY/share', 'USD/share', 'HKD/share'].includes(view.unit) ||
            !series[0].values.some(candle)))
        return false;
    if (chart === 'pie') {
        const c = view.coverage;
        return (record(c) &&
            c.total === 100 &&
            number(c.remainder) &&
            c.remainder >= 0 &&
            c.remainder <= 100 &&
            safe(c.remainderLabel) &&
            series[0].values.every((x) => x === null || (typeof x === 'number' && x >= 0)) &&
            Math.abs(series[0].values.reduce((a, b) => a + (typeof b === 'number' ? b : 0), 0) +
                c.remainder -
                100) < 1e-6);
    }
    return true;
}
export function createFinancialChartView(doc, projection) {
    if (!valid(projection))
        throw new Error('Invalid approved chart projection');
    const view = projection;
    const html = (name, text) => {
        const el = doc.createElement(name);
        if (text !== undefined)
            el.textContent = text;
        return el;
    };
    const svgEl = (name, attrs = {}, text) => {
        const el = doc.createElementNS(NS, name);
        for (const [key, val] of Object.entries(attrs))
            el.setAttribute(key, String(val));
        if (text !== undefined)
            el.textContent = text;
        return el;
    };
    const dual = dualCharts.includes(view.chart), linked = view.chart === 'combo' || dual;
    const unitFor = (series) => (dual ? series.unit : view.unit);
    const eventCharts = [
        'line',
        'multi-line',
        'area',
        'candlestick',
        'combo',
        'dual-line',
        'dual-combo',
        'stacked-area-line'
    ];
    const isEventDate = (d) => {
        if (typeof d !== 'string')
            return false;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d ?? ''))
            return false;
        const ts = Date.parse(d);
        return Number.isFinite(ts) && new Date(ts).toISOString().slice(0, 10) === d;
    };
    const events = eventCharts.includes(view.chart) && Array.isArray(view.events)
        ? view.events
            .slice(0, 6)
            .filter((e) => record(e) &&
            safe(e.label) &&
            e.label.trim().length > 0 &&
            e.label.length <= 60 &&
            (e.details === undefined || (safe(e.details) && e.details.length <= 180)) &&
            isEventDate(e.date) &&
            typeof e.series === 'number' &&
            Number.isInteger(e.series) &&
            Boolean(view.series[e.series]) &&
            (timeCharts.includes(view.chart)
                ? e.date >= view.keys[0] && e.date <= view.keys[view.keys.length - 1]
                : view.series[e.series].values[view.keys.indexOf(e.date)] != null))
        : [];
    const figure = html('figure'), caption = html('figcaption', view.title +
        ' · ' +
        (dual ? '左轴 ' + view.axes.left.unit + ' / 右轴 ' + view.axes.right.unit : view.unit) +
        (view.asOf === null ? ' · 未提供日期' : ' · 截至 ' + view.asOf));
    figure.setAttribute('class', 'financial-chart-figure');
    figure.append(caption, html('p', view.provenance === 'synthetic'
        ? '合成样例，不是实时数据。'
        : view.provenance === 'user-supplied'
            ? '用户提供的数据，未独立核验。'
            : view.provenance === 'agent-supplied'
                ? '由模型整理或计算，图中数值未逐项核验。'
                : '按来源报告的数据，不代表独立验证或实时行情。'));
    const svg = svgEl('svg', { viewBox: '0 0 640 320', role: 'group', 'aria-label': view.title });
    svg.append(svgEl('title', {}, view.title), svgEl('desc', {}, '下方表格列出原始数值、缺失项和口径。'));
    figure.append(svg);
    const marks = (name, attrs) => {
        const node = svgEl(name, attrs);
        svg.append(node);
        return node;
    };
    const tooltip = html('div');
    tooltip.setAttribute('class', 'financial-chart-tooltip');
    tooltip.setAttribute('aria-hidden', 'true'); // Each focusable target carries the equivalent accessible label.
    tooltip.hidden = true;
    figure.append(tooltip);
    const targets = [];
    let hovered = null, focused = null, pinned = null, updateGuide = () => { };
    const exact = (value, unit = view.unit) => value === null ? '缺失' : String(value) + ' ' + unit;
    function update() {
        const active = hovered ?? focused ?? pinned;
        tooltip.hidden = active === null;
        updateGuide(active);
        if (active === null)
            return;
        tooltip.replaceChildren(html('strong', active.heading), ...active.rows.map((row) => html('span', row)));
        if (!tooltip.style || !figure.getBoundingClientRect || !svg.getBoundingClientRect)
            return;
        const frame = figure.getBoundingClientRect(), plot = svg.getBoundingClientRect();
        if (!plot.width || !plot.height)
            return;
        const anchorX = plot.left - frame.left + (active.x * plot.width) / 640;
        const anchorY = plot.top - frame.top + (active.y * plot.height) / 320;
        const width = tooltip.offsetWidth, height = tooltip.offsetHeight;
        const x = Math.max(6, Math.min(frame.width - width - 6, anchorX + 10));
        const above = anchorY - height - 10;
        // Place above the data when possible; stay within the figure on mobile.
        const y = above >= 6 ? above : Math.max(6, Math.min(frame.height - height - 6, anchorY + 10));
        tooltip.style.left = x + 'px';
        tooltip.style.top = y + 'px';
    }
    function interactive(node, heading, rows, x, y) {
        const entry = { node, heading, rows, x, y };
        let directPointer = false;
        targets.push(entry);
        node.setAttribute('tabindex', targets.length === 1 || linked ? '0' : '-1');
        node.setAttribute('aria-label', heading + '：' + rows.join('；'));
        node.addEventListener?.('pointerenter', (e) => {
            if (e?.pointerType !== 'touch') {
                hovered = entry;
                update();
            }
        });
        node.addEventListener?.('pointerleave', () => {
            if (hovered === entry) {
                hovered = null;
                update();
            }
        });
        node.addEventListener?.('pointercancel', () => {
            if (hovered === entry)
                hovered = null;
            if (pinned === entry)
                pinned = null;
            update();
        });
        node.addEventListener?.('focus', () => {
            focused = entry;
            update();
        });
        node.addEventListener?.('blur', () => {
            if (focused === entry) {
                focused = null;
                update();
            }
        });
        node.addEventListener?.('pointerdown', (e) => {
            directPointer = e?.pointerType === 'touch' || e?.pointerType === 'pen';
        });
        node.addEventListener?.('click', (e) => {
            const kind = e && 'pointerType' in e ? e.pointerType : undefined;
            if (!directPointer && kind !== 'touch' && kind !== 'pen')
                return;
            directPointer = false;
            hovered = focused = null;
            pinned = pinned === entry ? null : entry;
            update();
        });
        node.addEventListener?.('keydown', (e) => {
            if (e.key === 'Escape') {
                hovered = focused = pinned = null;
                update();
                e.preventDefault();
                return;
            }
            if (e.key === 'Enter' || e.key === ' ') {
                if (!tooltip.hidden) {
                    hovered = focused = pinned = null;
                }
                else
                    focused = entry;
                update();
                e.preventDefault();
                return;
            }
            const at = targets.indexOf(entry), step = e.key === 'ArrowRight'
                ? 1
                : e.key === 'ArrowLeft'
                    ? -1
                    : e.key === 'ArrowDown' || e.key === 'ArrowUp'
                        ? (e.key === 'ArrowDown' ? 1 : -1) *
                            (view.chart === 'heatmap' ? view.keys.length : 1)
                        : 0;
            const next = e.key === 'Home'
                ? targets[0]
                : e.key === 'End'
                    ? targets.at(-1)
                    : step
                        ? targets[at + step]
                        : null;
            if (next) {
                if (!linked) {
                    node.setAttribute('tabindex', '-1');
                    next.node.setAttribute('tabindex', '0');
                }
                hovered = pinned = null;
                next.node.focus?.();
                e.preventDefault();
            }
        });
    }
    figure.addEventListener?.('click', (e) => {
        if (!targets.some((t) => t.node === e.target || t.node.contains?.(e.target))) {
            pinned = null;
            update();
        }
    });
    const coordinate = (x, y) => [x.toFixed(3), y.toFixed(3)].join(' ');
    if (view.chart === 'pie') {
        let start = -Math.PI / 2;
        const values = [...view.series[0].values, view.coverage.remainder], radius = 120, cx = 320, cy = 160;
        values.forEach((value, i) => {
            if (typeof value !== 'number' || value <= 0)
                return;
            const color = i === values.length - 1 ? '#8a9099' : COLORS[i % COLORS.length];
            const label = i === values.length - 1 ? view.coverage.remainderLabel : view.keys[i];
            if (value >= 100) {
                interactive(marks('circle', { cx, cy, r: radius, fill: color }), label, [exact(value)], cx, cy);
                return;
            }
            const end = start + (value * Math.PI) / 50;
            const at = (angle) => coordinate(cx + radius * Math.cos(angle), cy + radius * Math.sin(angle));
            const mark = marks('path', {
                d: 'M ' +
                    coordinate(cx, cy) +
                    ' L ' +
                    at(start) +
                    ' A ' +
                    radius +
                    ' ' +
                    radius +
                    ' 0 ' +
                    (value > 50 ? 1 : 0) +
                    ' 1 ' +
                    at(end) +
                    ' Z',
                fill: color
            });
            const midpoint = (start + end) / 2;
            interactive(mark, label, [exact(value)], cx + radius * 0.65 * Math.cos(midpoint), cy + radius * 0.65 * Math.sin(midpoint));
            start = end;
        });
    }
    else if (view.chart === 'heatmap') {
        const flat = view.series.flatMap((s) => s.values).filter(number);
        const lo = Math.min(...flat), hi = Math.max(...flat), extent = Math.max(Math.abs(lo), Math.abs(hi));
        const mix = (start, end, t) => 'rgb(' + start.map((v, i) => Math.round(v + (end[i] - v) * t)).join(' ') + ')';
        const neutral = [241, 245, 249], blue = [21, 101, 192], red = [177, 37, 57], spread = hi > lo ? hi - lo : 0;
        const color = (v) => v === null
            ? '#dfe5ea'
            : lo < 0 && hi > 0
                ? mix(neutral, v < 0 ? red : blue, Math.abs(v) / extent)
                : mix(neutral, blue, spread ? (v - lo) / spread : 0.65);
        const x0 = 132, y0 = 50, w = 482 / view.keys.length, h = 212 / view.series.length;
        view.keys.forEach((key, j) => svg.append(svgEl('text', { x: x0 + (j + 0.5) * w, y: 36, 'text-anchor': 'middle', 'font-size': 10 }, keyTick(key, view.keys.length > 8 ? 4 : 8))));
        view.series.forEach((s, i) => {
            svg.append(svgEl('text', { x: x0 - 8, y: y0 + (i + 0.5) * h + 4, 'text-anchor': 'end', 'font-size': 11 }, s.label.slice(0, 14)));
            s.values.forEach((v, j) => {
                if (v !== null && typeof v !== 'number')
                    throw Error('Invalid approved chart projection');
                const rect = svgEl('rect', {
                    x: x0 + j * w,
                    y: y0 + i * h,
                    width: w,
                    height: h,
                    fill: color(v),
                    stroke: '#fff'
                });
                rect.append(svgEl('title', {}, s.label +
                    ' / ' +
                    view.keys[j] +
                    '：' +
                    (typeof v !== 'number' ? '缺失' : fmt.format(v) + ' ' + view.unit)));
                svg.append(rect);
                interactive(rect, view.keys[j], [s.label + ' ' + exact(v)], x0 + (j + 0.5) * w, y0 + (i + 0.5) * h);
                if (v === null)
                    svg.append(svgEl('text', {
                        x: x0 + (j + 0.5) * w,
                        y: y0 + (i + 0.5) * h + 4,
                        'text-anchor': 'middle',
                        'font-size': 10,
                        'pointer-events': 'none'
                    }, '—'));
            });
        });
        const scale = lo === hi ? [lo] : lo < 0 && hi > 0 ? [-extent, 0, extent] : [lo, hi];
        scale.forEach((v, i) => {
            const sx = x0 + i * 138;
            marks('rect', { x: sx, y: 281, width: 26, height: 13, fill: color(v) });
            svg.append(svgEl('text', { x: sx + 31, y: 292, 'font-size': 11 }, tick(v)));
        });
        svg.append(svgEl('text', { x: 510, y: 292, 'font-size': 11 }, '灰色：缺失'));
    }
    else {
        const stackArea = view.chart === 'stacked-area-line';
        const leftSeries = dual ? view.series.slice(0, -1) : view.series;
        const flattened = leftSeries.flatMap((s) => s.values
            .filter((v) => v !== null)
            .flatMap((v) => (typeof v === 'number' ? [v] : [v.low, v.high])));
        if (!flattened.length)
            throw new Error('Empty approved chart projection');
        const stacks = view.keys.map((_, j) => leftSeries.reduce((pair, s) => {
            const v = s.values[j];
            if (typeof v === 'number')
                pair[v < 0 ? 0 : 1] += v;
            return pair;
        }, [0, 0]));
        if (view.chart === 'stacked')
            flattened.push(...stacks.flat());
        const completeStack = view.keys.map((_, j) => leftSeries.every((s) => s.values[j] !== null));
        if (stackArea)
            flattened.push(...stacks.filter((_, j) => completeStack[j]).map((pair) => pair[1]));
        const zeroBased = [
            'bar',
            'stacked',
            'combo',
            'area',
            'dual-combo',
            'stacked-area-line'
        ].includes(view.chart);
        const { offset, lo, hi, ticks } = verticalScale(Math.min(...flattened), Math.max(...flattened), zeroBased);
        if (offset !== 0)
            figure.append(html('p', (dual ? '左轴基准：' : '纵轴基准：') +
                String(offset) +
                ' ' +
                view.unit +
                '（刻度为相对值）'));
        const x0 = 66, x1 = dual ? 574 : 616, y0 = (dual ? 30 : 18) + events.length * 17, y1 = 278, W = x1 - x0;
        const rightData = dual ? view.series[view.series.length - 1].values.filter(number) : [];
        const rightScale = dual
            ? stackArea
                ? { lo: 0, hi: 100, offset: 0, ticks: [0, 25, 50, 75, 100] }
                : verticalScale(Math.min(...rightData), Math.max(...rightData), false)
            : null;
        const rightY = (v) => {
            if (!rightScale)
                throw Error('Invalid approved chart projection');
            return (y1 - ((v - rightScale.offset - rightScale.lo) / (rightScale.hi - rightScale.lo)) * (y1 - y0));
        };
        if (rightScale?.offset)
            figure.append(html('p', '右轴基准：' +
                String(rightScale.offset) +
                ' ' +
                view.axes.right.unit +
                '（刻度为相对值）'));
        const axisY = (v) => y1 - ((v - lo) / (hi - lo)) * (y1 - y0);
        const y = (v) => axisY(v - offset);
        const dateAxis = timeCharts.includes(view.chart);
        const xValues = dateAxis ? view.keys.map((k) => Date.parse(k)) : [];
        const periodPadding = view.chart === 'dual-combo' ? Math.min(14, (W / view.keys.length) * 0.4) : 0;
        const xDate = (value) => xValues.length === 1
            ? (x0 + x1) / 2
            : x0 +
                periodPadding +
                ((W - 2 * periodPadding) * (value - xValues[0])) /
                    (xValues[xValues.length - 1] - xValues[0]);
        const x = (i) => dateAxis ? xDate(xValues[i]) : x0 + (W * (i + 0.5)) / view.keys.length;
        marks('line', { x1: x0, y1: y0, x2: x0, y2: y1, stroke: '#68737b' });
        const zeroVisible = -offset >= lo && -offset <= hi;
        marks('line', {
            x1: x0,
            y1: zeroVisible ? y(0) : y1,
            x2: x1,
            y2: zeroVisible ? y(0) : y1,
            stroke: '#68737b'
        });
        for (const value of ticks) {
            const cy = axisY(value);
            if (!(zeroVisible && value === -offset))
                marks('path', {
                    d: 'M ' + coordinate(x0, cy) + ' H ' + x1,
                    fill: 'none',
                    stroke: '#e2e8f0',
                    'aria-hidden': 'true'
                });
            svg.append(svgEl('text', { x: x0 - 6, y: cy + 4, 'text-anchor': 'end', fill: '#293542', 'font-size': 11 }, tick(value)));
        }
        if (dual && rightScale) {
            marks('line', { x1: x1, x2: x1, y1: y0, y2: y1, stroke: '#68737b' });
            for (const value of rightScale.ticks)
                svg.append(svgEl('text', {
                    x: x1 + 6,
                    y: rightY(value + rightScale.offset) + 4,
                    'text-anchor': 'start',
                    fill: '#293542',
                    'font-size': 11
                }, tick(value)));
            svg.append(svgEl('text', {
                x: x0,
                y: 17 + events.length * 17,
                'text-anchor': 'start',
                fill: '#293542',
                'font-size': 11
            }, '左轴 ' + view.axes.left.unit + (offset ? '（相对值）' : '')), svgEl('text', {
                x: x1,
                y: 17 + events.length * 17,
                'text-anchor': 'end',
                fill: '#293542',
                'font-size': 11
            }, '右轴 ' + view.axes.right.unit + (rightScale.offset ? '（相对值）' : '')));
        }
        const bases = view.keys.map(() => [0, 0]);
        view.series.forEach((s, i) => {
            const color = COLORS[i], seriesY = dual && s.axis === 'right' ? rightY : y;
            if (stackArea && s.mark === 'area') {
                let upper = [], lower = [];
                const flush = () => {
                    if (upper.length > 1)
                        marks('polygon', {
                            points: [...upper, ...lower.reverse()].join(' '),
                            fill: color,
                            'fill-opacity': 0.3,
                            'data-chart-mark': 'stack-area'
                        });
                    upper = [];
                    lower = [];
                };
                s.values.forEach((v, j) => {
                    if (!completeStack[j] || typeof v !== 'number') {
                        flush();
                        return;
                    }
                    const bottom = bases[j][1], top = bottom + v;
                    bases[j][1] = top;
                    upper.push(coordinate(x(j), y(top)));
                    lower.push(coordinate(x(j), y(bottom)));
                });
                flush();
            }
            else if (view.chart === 'area') {
                let points = [];
                const flush = () => {
                    if (points.length > 1)
                        marks('polygon', {
                            points: [
                                coordinate(points[0][0], y(0)),
                                ...points.map(([px, py]) => coordinate(px, py)),
                                coordinate(points[points.length - 1][0], y(0))
                            ].join(' '),
                            fill: color,
                            'fill-opacity': 0.22
                        });
                    if (points.length > 1)
                        marks('polyline', {
                            points: points.map(([px, py]) => coordinate(px, py)).join(' '),
                            fill: 'none',
                            stroke: color,
                            'stroke-width': 2
                        });
                    for (const [cx, cy] of points)
                        marks('circle', { cx, cy, r: 2, fill: color });
                    points = [];
                };
                s.values.forEach((v, j) => {
                    if (typeof v !== 'number')
                        flush();
                    else
                        points.push([x(j), y(v)]);
                });
                flush();
            }
            else if (['line', 'multi-line'].includes(view.chart) || (linked && s.mark === 'line')) {
                let prior = null;
                s.values.forEach((v, j) => {
                    if (typeof v !== 'number') {
                        prior = null;
                        return;
                    }
                    const point = { x: x(j), y: seriesY(v) };
                    if (prior)
                        marks('line', {
                            x1: prior.x,
                            x2: point.x,
                            y1: prior.y,
                            y2: point.y,
                            stroke: color,
                            'stroke-width': 2
                        });
                    marks('circle', { cx: point.x, cy: point.y, r: 2, fill: color });
                    prior = point;
                });
            }
            else if (['bar', 'stacked', 'combo', 'dual-combo'].includes(view.chart)) {
                const stacked = view.chart === 'stacked', slots = stacked || linked ? 1 : view.series.length;
                const nearby = view.chart === 'dual-combo'
                    ? Math.min(...view.keys.slice(1).map((_, j) => x(j + 1) - x(j))) * 0.76
                    : Infinity;
                const width = Math.min(25, ((W / view.keys.length) * 0.75) / slots, nearby, view.chart === 'dual-combo' ? 2 * periodPadding : Infinity);
                s.values.forEach((v, j) => {
                    if (typeof v !== 'number' || v === 0)
                        return;
                    const b = stacked ? bases[j][v < 0 ? 0 : 1] : 0;
                    if (stacked)
                        bases[j][v < 0 ? 0 : 1] += v;
                    marks('rect', {
                        x: x(j) + (stacked ? -width / 2 : (i - slots / 2) * width),
                        y: Math.min(y(b), y(b + v)),
                        width,
                        height: Math.abs(y(b) - y(b + v)),
                        fill: color
                    });
                });
            }
            else {
                const width = Math.max(1, Math.min(10, (W / view.keys.length) * 0.6));
                s.values.forEach((v, j) => {
                    if (v === null || typeof v === 'number')
                        return;
                    const cx = x(j), up = v.close >= v.open, stroke = up ? '#02714a' : '#b72234';
                    marks('line', { x1: cx, x2: cx, y1: y(v.high), y2: y(v.low), stroke });
                    marks('rect', {
                        x: cx - width / 2,
                        y: Math.min(y(v.open), y(v.close)),
                        width,
                        height: Math.max(1, Math.abs(y(v.open) - y(v.close))),
                        fill: up ? '#fff' : stroke,
                        stroke
                    });
                });
            }
        });
        [0, view.keys.length - 1]
            .filter((x, i, a) => a.indexOf(x) === i)
            .forEach((i) => svg.append(svgEl('text', {
            x: x(i),
            y: 307,
            'text-anchor': i === 0 ? 'start' : 'end',
            fill: '#293542',
            'font-size': 11
        }, keyTick(view.keys[i], 18))));
        const combo = linked;
        const help = dual
            ? '将鼠标移到某期或用 Tab 选中，查看两轴的原始数值。'
            : '将鼠标移到某期或用 Tab 选中，查看同一时期的柱值和线值。';
        if (combo) {
            const readout = html('p', help);
            readout.setAttribute('aria-live', 'polite');
            readout.setAttribute('class', 'financial-chart-combo-readout');
            figure.append(readout);
            const guide = marks('line', {
                x1: x0,
                x2: x0,
                y1: y0,
                y2: y1,
                stroke: '#374151',
                'stroke-dasharray': '4 3',
                visibility: 'hidden',
                'pointer-events': 'none',
                'aria-hidden': 'true'
            });
            updateGuide = (active) => {
                guide.setAttribute('visibility', active ? 'visible' : 'hidden');
                if (active) {
                    guide.setAttribute('x1', String(active.x));
                    guide.setAttribute('x2', String(active.x));
                }
                readout.textContent = active ? active.heading + '：' + active.rows.join('；') : help;
            };
        }
        view.keys.forEach((heading, j) => {
            // Midpoints grant the nearest period even with uneven dates; include full plot edges.
            const cx = x(j), left = j === 0 ? x0 : (x(j - 1) + cx) / 2, right = j === view.keys.length - 1 ? x1 : (cx + x(j + 1)) / 2;
            const rows = view.series.flatMap((s) => {
                const value = s.values[j];
                if (view.chart === 'candlestick' && value !== null && typeof value !== 'number')
                    return [
                        ['开', value.open],
                        ['高', value.high],
                        ['低', value.low],
                        ['收', value.close]
                    ].map(([label, v]) => label + ' ' + exact(v));
                const role = dual
                    ? '（' + (s.axis === 'right' ? '右轴' : '左轴') + '）'
                    : combo
                        ? s.mark === 'bar'
                            ? '（柱）'
                            : '（线）'
                        : '';
                return [s.label + role + ' ' + exact(value, unitFor(s))];
            });
            const available = view.series.flatMap((s) => s.values[j] === null
                ? []
                : [
                    (s.axis === 'right' ? rightY : y)(typeof s.values[j] === 'number' ? s.values[j] : s.values[j].high)
                ]);
            const markerY = available.length ? Math.min(...available) : (y0 + y1) / 2;
            const hit = combo
                ? marks('rect', {
                    x: left,
                    y: y0,
                    width: right - left,
                    height: y1 - y0,
                    fill: 'transparent',
                    class: 'financial-chart-period-hit'
                })
                : marks('path', {
                    d: 'M ' + coordinate(left, y0) + ' H ' + right + ' V ' + y1 + ' H ' + left + ' Z',
                    fill: 'transparent',
                    class: 'financial-chart-period-hit'
                });
            interactive(hit, heading, rows, cx, markerY);
        });
        for (const [lane, event] of events.entries()) {
            const j = view.keys.indexOf(event.date), s = view.series[event.series], v = s.values[j];
            const cx = dateAxis ? xDate(Date.parse(event.date)) : x(j);
            const stack = stackArea && s.axis === 'left';
            const observed = v != null && (!stack || leftSeries.every((component) => component.values[j] != null));
            const value = typeof v === 'number' ? v : v?.close;
            const plotted = observed && stack
                ? leftSeries.slice(0, event.series + 1).reduce((sum, component) => {
                    const entry = component.values[j];
                    if (typeof entry !== 'number')
                        throw Error('Invalid approved chart projection');
                    return sum + entry;
                }, 0)
                : value;
            // Calendar events can sit between reports. Anchor to the time axis without inventing an ordinate.
            const cy = observed && plotted !== undefined ? (dual && s.axis === 'right' ? rightY : y)(plotted) : y1;
            const labelY = 13 + lane * 17, chars = [...event.label], short = chars.length > 24 ? chars.slice(0, 23).join('') + '…' : event.label;
            const tag = event.date.slice(5) + ' ' + short;
            const width = [...tag].reduce((n, c) => n + (/^[\x00-\x7f]$/.test(c) ? 7 : 12), 0);
            const tx = Math.max(6 + width / 2, Math.min(634 - width / 2, cx));
            const group = marks('g', { class: 'financial-chart-event', role: 'button' });
            group.append(svgEl('text', { x: tx, y: labelY, 'text-anchor': 'middle', fill: '#293542', 'font-size': 12 }, tag), svgEl('line', {
                x1: cx,
                x2: cx,
                y1: labelY + 4,
                y2: cy,
                stroke: '#596573',
                'stroke-width': 1.1,
                'stroke-dasharray': '4 3',
                'pointer-events': 'none'
            }), svgEl('circle', { cx, cy, r: 12, fill: 'transparent' }), svgEl('circle', {
                cx,
                cy,
                r: 5,
                fill: observed ? '#f59e0b' : '#ffffff',
                stroke: '#7c4007',
                'stroke-width': 1
            }));
            const source = Array.isArray(view.sources)
                ? view.sources.find((row) => event.ref && row?.ref === event.ref)
                : null;
            let sourceText;
            try {
                if (!record(source) || typeof source.url !== 'string')
                    throw Error('Missing source');
                const u = new URL(source.url);
                if (u.protocol === 'https:' && !u.username && !u.password)
                    sourceText = '出处：' + u.hostname + (source.pdf ? ' · 第 ' + source.page + ' 页' : '');
            }
            catch { }
            interactive(group, event.date + ' · ' + event.label, [
                ...(event.details ? [event.details] : []),
                observed
                    ? s.label +
                        (typeof v === 'number' ? '' : '（收盘）') +
                        ' ' +
                        exact(value, s.unit ?? view.unit)
                    : '该日期无数据观测',
                ...(sourceText ? [sourceText] : [])
            ], cx, cy);
        }
    }
    if (supplied(view) && view.chart !== 'heatmap') {
        const legend = html('p');
        legend.setAttribute('aria-label', '图例');
        legend.setAttribute('class', 'financial-chart-legend');
        const legendItems = view.chart === 'pie'
            ? [...view.keys, view.coverage.remainderLabel]
            : view.series.map((s) => s.label +
                (dual
                    ? '（' + unitFor(s) + ' · ' + (s.axis === 'right' ? '右轴' : '左轴') + '）'
                    : s.mark === 'bar'
                        ? '（柱）'
                        : s.mark === 'line'
                            ? '（线）'
                            : ''));
        legendItems.forEach((label, i) => {
            const swatch = svgEl('svg', {
                viewBox: '0 0 10 10',
                width: 10,
                height: 10,
                'aria-hidden': 'true'
            });
            swatch.append(svgEl('rect', {
                width: 10,
                height: 10,
                fill: view.chart === 'pie' && i === legendItems.length - 1
                    ? '#8a9099'
                    : COLORS[i % COLORS.length]
            }));
            const item = html('span');
            item.append(swatch, html('span', label));
            legend.append(item);
        });
        figure.append(legend);
    }
    const details = html('details');
    details.append(html('summary', '查看数字、口径和证据'));
    details.append(html('p', '统计口径：' + view.basis + (view.periodStart ? ' · 开始 ' + view.periodStart : '')));
    const table = html('table'), header = html('tr'), body = html('tbody'), rows = [...view.keys];
    const matrix = view.chart === 'heatmap';
    [
        '项目',
        ...(matrix
            ? view.keys
            : view.series.map((s) => s.label + (dual ? '（' + unitFor(s) + '）' : '')))
    ].forEach((label) => header.append(html('th', label)));
    const head = html('thead');
    head.append(header);
    table.append(head, body);
    if (view.chart === 'pie')
        rows.push(view.coverage.remainderLabel);
    if (matrix)
        view.series.forEach((s) => {
            const row = html('tr');
            row.append(html('th', s.label));
            s.values.forEach((v) => row.append(html('td', typeof v !== 'number' ? '缺失' : fmt.format(v))));
            body.append(row);
        });
    else
        rows.forEach((key, i) => {
            const row = html('tr');
            row.append(html('th', key));
            view.series.forEach((s) => {
                const value = i === view.keys.length ? view.coverage.remainder : s.values[i];
                const text = value === null
                    ? '缺失'
                    : typeof value === 'number'
                        ? fmt.format(value)
                        : '开 ' +
                            fmt.format(value.open) +
                            '；高 ' +
                            fmt.format(value.high) +
                            '；低 ' +
                            fmt.format(value.low) +
                            '；收 ' +
                            fmt.format(value.close);
                row.append(html('td', text));
            });
            body.append(row);
        });
    const tableWrap = html('div');
    tableWrap.setAttribute('class', 'financial-chart-table');
    tableWrap.append(table);
    details.append(tableWrap);
    details.append(html('p', '证据回执：' +
        view.series
            .map((s) => typeof s.receiptId === 'string' &&
            /^chart-evidence:sha256:[a-f0-9]{64}$/.test(s.receiptId)
            ? s.receiptId
            : '不可用')
            .join('、')));
    const sourceIds = [
        ...new Set(view.series.flatMap((s) => Array.isArray(s.originReceiptIds) ? s.originReceiptIds.slice(0, 8) : []))
    ].filter((x) => typeof x === 'string' &&
        /^(?:result|calculation|artifact|typed-source):sha256:[a-f0-9]{64}$/.test(x));
    details.append(html('p', '上游来源回执：' + (sourceIds.join('、') || '不可用')));
    for (const source of Array.isArray(view.sources) ? view.sources.slice(0, 7) : []) {
        let u;
        try {
            if (!record(source) || typeof source.url !== 'string')
                continue;
            u = new URL(source.url);
        }
        catch {
            continue;
        }
        if (u.protocol !== 'https:' || u.username || u.password)
            continue;
        const link = html('a', source.pdf ? '原始 PDF 第 ' + source.page + ' 页' : '打开原始网页');
        link.setAttribute('href', u.href);
        link.setAttribute('target', '_blank');
        link.setAttribute('rel', 'noopener noreferrer');
        const line = html('p');
        line.append(link);
        details.append(line);
    }
    figure.append(details);
    return figure;
}
