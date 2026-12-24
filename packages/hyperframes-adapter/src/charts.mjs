const escapeXml = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;');
const safeHex = (value, fallback) => /^#[0-9a-f]{3,8}$/i.test(String(value || '').trim()) ? String(value).trim() : fallback;
const DEFAULT_PALETTE = ['#6ea8fe', '#22c55e', '#f59e0b', '#ec4899', '#a78bfa', '#06b6d4', '#f97316', '#94a3b8'];

export function renderChartSvg(config, options = {}) {
  if (!config || typeof config !== 'object' || !Array.isArray(config.data) || config.data.length === 0 || config.data.length > 100) {
    throw new Error('Chart data must contain between 1 and 100 points.');
  }
  const chartType = config.chartType || 'bar';
  if (!['bar', 'line', 'area', 'donut'].includes(chartType)) {
    throw new Error('Unsupported chartType: ' + chartType + '. Supported: bar, line, area, donut.');
  }
  const xKey = config.xKey || 'label';
  const yKey = config.yKey || 'value';
  const points = config.data.map((item, index) => {
    const value = Number(item?.[yKey]);
    if (!Number.isFinite(value)) throw new Error('Chart point ' + index + ' has a non-numeric value.');
    return { label: String(item?.[xKey] ?? ''), value, color: item?.color ? safeHex(item.color, null) : null };
  });
  const width = 960, height = 540;
  const fill = safeHex(options.color, '#6ea8fe');
  const title = escapeXml(config.title || 'Data visualization');

  if (chartType === 'donut') {
    if (points.some(point => point.value < 0)) throw new Error('Donut chart values must be non-negative.');
    const total = points.reduce((sum, point) => sum + point.value, 0);
    if (!(total > 0)) throw new Error('Donut chart requires a positive sum of values.');
    const cx = 300, cy = 270, radius = 175, strokeWidth = 62;
    const circumference = 2 * Math.PI * radius;
    let offset = 0;
    const slices = points.map((point, index) => {
      const length = (point.value / total) * circumference;
      const color = point.color || (index === 0 && options.color && /^#[0-9a-f]{3,8}$/i.test(options.color) ? fill : DEFAULT_PALETTE[index % DEFAULT_PALETTE.length]);
      const slice = '<circle cx="' + cx + '" cy="' + cy + '" r="' + radius + '" fill="none" stroke="' + color + '" stroke-width="' + strokeWidth + '" stroke-dasharray="' + length.toFixed(2) + ' ' + circumference.toFixed(2) + '" stroke-dashoffset="' + (-offset).toFixed(2) + '" transform="rotate(-90 ' + cx + ' ' + cy + ')"/>';
      offset += length;
      return slice;
    }).join('');
    const legend = points.slice(0, 10).map((point, index) => {
      const color = point.color || (index === 0 && options.color && /^#[0-9a-f]{3,8}$/i.test(options.color) ? fill : DEFAULT_PALETTE[index % DEFAULT_PALETTE.length]);
      const y = 100 + index * 38;
      const pct = (point.value / total * 100).toFixed(1) + '%';
      return '<rect x="545" y="' + (y - 14) + '" width="18" height="18" rx="4" fill="' + color + '"/>' +
        '<text x="575" y="' + y + '" fill="#e2e8f0" font-size="18">' + escapeXml(point.label) + ' (' + pct + ')</text>';
    }).join('');
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" role="img" aria-label="' + title + '" width="100%" height="100%">' +
      '<title>' + title + '</title>' + slices +
      '<text x="' + cx + '" y="' + (cy + 8) + '" fill="#f8fafc" font-size="32" font-weight="700" text-anchor="middle">' + escapeXml(config.centerLabel || total.toFixed(0)) + '</text>' +
      legend + '</svg>';
  }

  const left = 88, right = 28, top = 32, bottom = 82;
  const plotWidth = width - left - right, plotHeight = height - top - bottom;
  const max = Math.max(0, ...points.map(point => point.value));
  const min = Math.min(0, ...points.map(point => point.value));
  const range = max - min || 1;
  const grid = Array.from({ length: 5 }, (_, index) => {
    const value = max - range * index / 4;
    const y = top + plotHeight * index / 4;
    return '<line x1="' + left + '" y1="' + y + '" x2="' + (width - right) + '" y2="' + y + '" stroke="#64748b" stroke-opacity=".25"/>' +
      '<text x="' + (left - 12) + '" y="' + (y + 5) + '" fill="#94a3b8" font-size="16" text-anchor="end">' + value.toFixed(1) + '</text>';
  }).join('');
  const zeroY = top + plotHeight * max / range;
  let marks;
  if (chartType === 'line' || chartType === 'area') {
    const coordinates = points.map((point, index) => ({
      x: left + (points.length === 1 ? plotWidth / 2 : plotWidth * index / (points.length - 1)),
      y: top + plotHeight * (max - point.value) / range
    }));
    const linePts = coordinates.map(point => point.x + ',' + point.y).join(' ');
    const areaPath = chartType === 'area'
      ? '<polygon fill="' + fill + '" fill-opacity="0.22" points="' +
        coordinates[0].x + ',' + zeroY + ' ' + linePts + ' ' + coordinates[coordinates.length - 1].x + ',' + zeroY + '"/>'
      : '';
    marks = areaPath +
      '<polyline fill="none" stroke="' + fill + '" stroke-width="6" stroke-linecap="round" stroke-linejoin="round" points="' + linePts + '"/>' +
      coordinates.map(point => '<circle cx="' + point.x + '" cy="' + point.y + '" r="7" fill="' + fill + '"/>').join('');
  } else {
    const slot = plotWidth / points.length;
    const barWidth = Math.min(88, slot * .62);
    marks = points.map((point, index) => {
      const x = left + slot * index + (slot - barWidth) / 2;
      const y = top + plotHeight * (max - Math.max(0, point.value)) / range;
      const barHeight = Math.abs(point.value) / range * plotHeight;
      return '<rect x="' + x + '" y="' + (point.value < 0 ? zeroY : y) + '" width="' + barWidth + '" height="' + barHeight + '" rx="8" fill="' + (point.color || fill) + '"/>';
    }).join('');
  }
  // Thin dense x-axis labels deterministically to prevent overlaps (>12 points).
  const labelStride = Math.max(1, Math.ceil(points.length / 12));
  const labels = points.map((point, index) => {
    if (index % labelStride !== 0 && index !== points.length - 1) return '';
    const x = left + plotWidth * (index + .5) / points.length;
    return '<text x="' + x + '" y="' + (height - 28) + '" fill="#cbd5e1" font-size="16" text-anchor="middle">' + escapeXml(point.label) + '</text>';
  }).join('');
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540" role="img" aria-label="' + title + '" width="100%" height="100%">' +
    '<title>' + title + '</title>' + grid + '<line x1="' + left + '" y1="' + zeroY + '" x2="' + (width - right) + '" y2="' + zeroY + '" stroke="#94a3b8" stroke-opacity=".5"/>' +
    marks + labels + '</svg>';
}
