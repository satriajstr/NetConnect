const maximumWindow = 5000;
const time = new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const percent = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });

export function performanceChart(canvas, readout) {
  const context = canvas.getContext('2d');
  if (!context) return () => {};

  let samples = [];
  let timestamp = 0;
  const theme = getComputedStyle(canvas);
  const series = [
    { key: 'cpu', color: theme.getPropertyValue('--chart-cpu').trim() },
    { key: 'ram', color: theme.getPropertyValue('--chart-ram').trim() },
  ];
  const ink = theme.getPropertyValue('--muted').trim();
  const grid = theme.getPropertyValue('--line').trim();
  let pointer = null;

  function draw() {
    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    const pixelsWide = Math.round(width * ratio);
    const pixelsHigh = Math.round(height * ratio);
    if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
      canvas.width = pixelsWide;
      canvas.height = pixelsHigh;
    }

    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.font = '11px Roboto, system-ui, sans-serif';
    context.fillStyle = ink;
    context.lineWidth = 1;
    context.strokeStyle = grid;
    context.textBaseline = 'middle';
    const left = 42;
    const right = width - 14;
    const top = 15;
    const bottom = height - 30;
    const y = value => bottom - (bottom - top) * Math.max(0, Math.min(value, 100)) / 100;

    for (const value of [100, 75, 50, 25, 0]) {
      context.textAlign = 'right';
      context.fillText(`${value}%`, left - 8, y(value));
      context.beginPath();
      context.moveTo(left, y(value));
      context.lineTo(right, y(value));
      context.stroke();
    }

    const latest = samples.at(-1);
    if (!latest) {
      context.textAlign = 'center';
      context.fillText('Waiting for server samples', (left + right) / 2, (top + bottom) / 2);
      return;
    }

    const start = timestamp - maximumWindow;
    const x = at => left + (right - left) * (at - start) / maximumWindow;
    const visible = samples.filter(sample => sample.at >= start);
    const steps = width < 360 ? 2 : 4;
    for (let index = 0; index <= steps; index++) {
      const at = start + maximumWindow * index / steps;
      context.textAlign = index === 0 ? 'left' : index === steps ? 'right' : 'center';
      context.fillText(time.format(at), x(at), bottom + 17);
    }

    let focused;
    if (pointer !== null && pointer >= left - 5 && pointer <= right + 5) {
      focused = visible.reduce((nearest, sample) => !nearest || Math.abs(pointer - x(sample.at)) < Math.abs(pointer - x(nearest.at)) ? sample : nearest, undefined);
      if (focused && Math.abs(pointer - x(focused.at)) > 22) focused = undefined;
    }
    if (focused) {
      context.beginPath();
      context.moveTo(x(focused.at), top);
      context.lineTo(x(focused.at), bottom);
      context.stroke();
    }
    readout.textContent = focused
      ? `${time.format(focused.at)} · CPU ${formatPercent(focused.cpu)} · RAM ${formatPercent(focused.ram)}`
      : '';

    const traces = series.map(({ key, color }) => {
      const line = new Path2D();
      const area = new Path2D();
      let previous = null;
      function closeArea() {
        if (!previous) return;
        area.lineTo(x(previous.at), bottom);
        area.closePath();
        previous = null;
      }
      for (const sample of visible) {
        if (sample[key] === null) {
          closeArea();
          continue;
        }
        const pointX = x(sample.at);
        const pointY = y(sample[key]);
        if (!previous || sample.at - previous.at > 3000) {
          closeArea();
          area.moveTo(pointX, bottom);
          line.moveTo(pointX, pointY);
        } else {
          line.lineTo(pointX, pointY);
        }
        area.lineTo(pointX, pointY);
        previous = sample;
      }
      closeArea();
      return { key, color, line, area };
    });

    context.save();
    context.globalAlpha = 0.16;
    for (const { color, area } of traces) {
      context.fillStyle = color;
      context.fill(area);
    }
    context.restore();

    context.lineWidth = 2.5;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    for (const { key, color, line } of traces) {
      context.strokeStyle = context.fillStyle = color;
      context.stroke(line);
      const marker = focused ?? latest;
      if (marker[key] !== null) {
        context.beginPath();
        context.arc(x(marker.at), y(marker[key]), focused ? 4.5 : 3.5, 0, Math.PI * 2);
        context.fill();
      }
    }
  }

  function formatPercent(value) {
    return value === null ? '—' : `${percent.format(value)}%`;
  }

  canvas.addEventListener('pointermove', event => {
    pointer = event.clientX - canvas.getBoundingClientRect().left;
    draw();
  });
  canvas.addEventListener('pointerleave', () => { pointer = null; draw(); });
  new ResizeObserver(draw).observe(canvas);

  return (at, recent) => {
    timestamp = at;
    samples = recent;
    draw();
  };
}
