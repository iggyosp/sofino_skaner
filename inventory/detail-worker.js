// Look for long or rotated labels beyond the central aiming box, at camera resolution.
importScripts('vendor/zxing-reader-2.2.1.js');
ZXingWASM.prepareZXingModule({overrides: {
  locateFile: () => 'vendor/zxing_reader.wasm'
}});
self.onmessage = async ({data: frame}) => {
  try {
    const codes = await ZXingWASM.readBarcodes(frame, {tryHarder: true, tryRotate: true});
    let nearest = null, distance = Infinity;
    for (const code of codes) {
      const corners = Object.values(code.position);
      const x = corners.reduce((sum, p) => sum + p.x, 0) / corners.length / frame.width - 0.5;
      const y = corners.reduce((sum, p) => sum + p.y, 0) / corners.length / frame.height - 0.5;
      if (code.text && Math.abs(x) <= 0.32 && Math.abs(y) <= 0.32 && x*x + y*y < distance) {
        nearest = code.text;
        distance = x*x + y*y;
      }
    }
    self.postMessage({code: nearest});
  } catch { self.postMessage({failed: true}); }
};
