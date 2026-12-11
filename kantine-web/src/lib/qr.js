// Liest den QR-Code aus einem Foto. jsQR wird erst bei Bedarf geladen.
export async function readQrCode(file) {
  const { default: jsQR } = await import("jsqr");
  const image = await createImageBitmap(file);
  // Mehrere Größen: Handyfotos sind riesig und rauschen, verkleinert klappt das Erkennen besser
  for (const max of [1000, 1600, 600]) {
    const scale = Math.min(1, max / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const found = jsQR(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
    if (found?.data) return found.data;
  }
  return "";
}
