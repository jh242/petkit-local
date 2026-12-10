// Square crop for a pet's reference photo. The output is 224×224 JPEG, the
// size the device's NPU is fed and the size PetKit's own cloud serves, so the
// server stores it as is (media/transcode.py::normalize_face_photo) and the
// crop made here is the one the device gets.
import { useEffect, useRef, useState } from 'react';
import { EditorDialog, errText } from './ui';

const FACE_SIZE = 224;
const VIEW = 280;

const RULES = [
  'Front view, both eyes visible, looking at the camera',
  'The whole head in frame, evenly lit',
  'No side views, night-vision shots or backlighting',
  'One cat per photo, nothing covering the face',
];

export function FaceCropper({
  file,
  petName,
  onClose,
  onUpload,
}: {
  file: File | null;
  petName: string;
  onClose: () => void;
  onUpload: (jpeg: Blob) => Promise<void>;
}) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [off, setOff] = useState({ x: 0, y: 0 });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  useEffect(() => {
    setImg(null);
    setZoom(1);
    setOff({ x: 0, y: 0 });
    setErr(null);
    if (!file) return;
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => setImg(im);
    im.onerror = () => setErr('That file is not an image this browser can read.');
    im.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);

  // Scale at zoom 1: the image just covers the square.
  const base = img ? VIEW / Math.min(img.naturalWidth, img.naturalHeight) : 1;
  const sizeAt = (z: number) =>
    img ? { w: img.naturalWidth * base * z, h: img.naturalHeight * base * z } : { w: 0, h: 0 };
  const { w, h } = sizeAt(zoom);
  const clampAt = (z: number, o: { x: number; y: number }) => {
    const s = sizeAt(z);
    return {
      x: Math.min(0, Math.max(VIEW - s.w, o.x)),
      y: Math.min(0, Math.max(VIEW - s.h, o.y)),
    };
  };
  // Centre the image once it has loaded.
  useEffect(() => {
    if (!img) return;
    const s = VIEW / Math.min(img.naturalWidth, img.naturalHeight);
    setOff({ x: (VIEW - img.naturalWidth * s) / 2, y: (VIEW - img.naturalHeight * s) / 2 });
  }, [img]);
  /** Zoom about the centre of the square, keeping it covered. */
  const zoomTo = (z: number) => {
    const s0 = base * zoom;
    const s1 = base * z;
    const cx = (VIEW / 2 - off.x) / s0;
    const cy = (VIEW / 2 - off.y) / s0;
    setZoom(z);
    setOff(clampAt(z, { x: VIEW / 2 - cx * s1, y: VIEW / 2 - cy * s1 }));
  };

  const render = () =>
    new Promise<Blob>((resolve, reject) => {
      if (!img) return reject(new Error('no image'));
      const c = document.createElement('canvas');
      c.width = c.height = FACE_SIZE;
      const ctx = c.getContext('2d')!;
      const k = FACE_SIZE / VIEW;
      ctx.drawImage(img, off.x * k, off.y * k, w * k, h * k);
      c.toBlob(
        b => (b ? resolve(b) : reject(new Error('could not encode JPEG'))),
        'image/jpeg',
        0.92,
      );
    });

  return (
    <EditorDialog
      open={!!file}
      setOpen={o => !o && onClose()}
      title={`Reference photo for ${petName}`}
      sub="Drag to position the face, zoom to fill the square."
    >
      <div className="dialog-body">
        <div
          className="crop"
          style={{
            width: VIEW,
            height: VIEW,
            cursor: img ? 'grab' : 'default',
            touchAction: 'none',
          }}
          onPointerDown={e => {
            (e.target as Element).setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, y: e.clientY, ox: off.x, oy: off.y };
          }}
          onPointerMove={e => {
            const d = drag.current;
            if (d) setOff(clampAt(zoom, { x: d.ox + e.clientX - d.x, y: d.oy + e.clientY - d.y }));
          }}
          onPointerUp={() => (drag.current = null)}
        >
          {img && (
            <img
              src={img.src}
              alt=""
              draggable={false}
              style={{
                position: 'absolute',
                left: off.x,
                top: off.y,
                width: w,
                height: h,
                maxWidth: 'none',
                objectFit: 'fill',
              }}
            />
          )}
        </div>
        <label className="row t3" style={{ gap: 8, justifyContent: 'center' }}>
          Zoom
          <input
            type="range"
            min={1}
            max={4}
            step={0.01}
            value={zoom}
            onChange={e => zoomTo(Number(e.target.value))}
            style={{ width: 200 }}
          />
        </label>
        <ul className="t3" style={{ margin: 0, paddingLeft: 18 }}>
          {RULES.map(r => (
            <li key={r}>{r}</li>
          ))}
        </ul>
        {err && (
          <p className="err-text" role="alert">
            {err}
          </p>
        )}
      </div>
      <div className="dialog-foot">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!img || busy}
          onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              await onUpload(await render());
              onClose();
            } catch (ex) {
              setErr(errText(ex));
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Uploading…' : 'Use this photo'}
        </button>
      </div>
    </EditorDialog>
  );
}
