// Make the two print figures once, away from the page's main thread.
self.onmessage = ({ data: { width, animate } }) => {
  const canvas = new OffscreenCanvas(width, width / 2);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  const scale = width / 1000;
  const angle = Math.PI / 180;
  for (const ratio of animate ? [3, 5] : [5]) {
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, 1000, 500);
    const grad = ctx.createLinearGradient(50, 50, 930, 460);
    grad.addColorStop(0, '#1134b2');
    grad.addColorStop(.28, '#2654ed');
    grad.addColorStop(.57, '#018ba7');
    grad.addColorStop(.78, '#0555c7');
    grad.addColorStop(1, '#2834b0');
    ctx.lineWidth = 1.28;
    ctx.globalAlpha = .78;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = grad;
    for (let phase = -24; phase <= 24; phase++) {
      ctx.beginPath();
      for (let n = 0; n <= 560; n++) {
        const t = Math.PI * n / 280;
        ctx.lineTo(500 + 493 * Math.cos(t), 250 - 242 * Math.sin(ratio * t + phase * angle));
      }
      ctx.stroke();
    }
    const bitmap = canvas.transferToImageBitmap();
    self.postMessage({ ratio, bitmap }, [bitmap]);
  }
  self.close();
};
