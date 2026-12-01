import { useEffect, useState } from "react";

// QR code of a URL as an SVG image. The qrcode library loads on demand so it
// stays out of the main bundle.
export function QrCode({ value, size = 132 }: { value: string; size?: number }) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    import("qrcode")
      .then((QR) => QR.toString(value, { type: "svg", margin: 1, errorCorrectionLevel: "M" }))
      .then((svg) => !cancelled && setSrc(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`))
      .catch(() => !cancelled && setSrc(null)); // no QR is fine; the link and Copy button remain
    return () => {
      cancelled = true;
    };
  }, [value]);

  if (!src) return null;
  return (
    <div className="qr">
      <img src={src} alt="QR code that opens the proof link" width={size} height={size} />
    </div>
  );
}
