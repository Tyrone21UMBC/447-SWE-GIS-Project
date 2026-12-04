import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { X, RefreshCw, RotateCcw, Check, Camera } from 'lucide-react';

type Props = {
  onCapture: (file: File) => void;
  onClose: () => void;
  remaining: number;          // photos the report still has room for
};

type Shot = { blob: Blob; url: string };

// Why the camera didn't open, in words the inspector can act on
function cameraError(err: unknown) {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return "Camera access is blocked. Allow the camera for this site in your browser's settings, then try again.";
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera was found on this device.';
  if (name === 'NotReadableError') return 'The camera is being used by another app. Close that app and try again.';
  return 'The camera could not be started.';
}

// Local time, e.g. 20261204-153012, so the name matches the clock the inspector sees
const stamp = () => {
  const d = new Date(), pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
};

// In-page camera for laptops and desktops (phones and tablets use their own camera app).
// Photos are taken one after another; each one is checked before it's added.
export default function CameraCapture({ onCapture, onClose, remaining }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [cameraIndex, setCameraIndex] = useState(0);
  const [live, setLive] = useState(false);
  const [mirrored, setMirrored] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shot, setShot] = useState<Shot | null>(null);
  const [taken, setTaken] = useState(0);

  const stop = () => {
    stream.current?.getTracks().forEach(t => t.stop());
    stream.current = null;
    setLive(false);
  };

  const start = useCallback(async (deviceId?: string) => {
    stop();
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(window.isSecureContext
        ? "This browser can't use the camera. Choose a photo from your computer instead."
        : 'The camera only works when the app is opened over HTTPS or on localhost. Choose a photo from your computer instead.');
      return;
    }
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: deviceId
          ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
          : { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
      stream.current = s;
      // Webcams that face the user are shown mirrored, like a mirror; the photo itself isn't
      setMirrored(s.getVideoTracks()[0]?.getSettings().facingMode !== 'environment');
      if (video.current) {
        video.current.srcObject = s;
        await video.current.play().catch(() => {});
      }
      setLive(true);
      // Device names are only available once the camera is allowed
      const devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
      setCameras(devices);
    } catch (err) {
      setError(cameraError(err));
    }
  }, []);

  useEffect(() => {
    start();
    return stop;
  }, [start]);

  // Release the preview image when it's replaced or the camera closes
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  async function capture() {
    const v = video.current;
    if (!v || !live || !v.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext('2d')!.drawImage(v, 0, 0);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (blob) setShot({ blob, url: URL.createObjectURL(blob) });
  }

  function keepPhoto() {
    if (!shot) return;
    onCapture(new File([shot.blob], `camera-${stamp()}.jpg`, { type: 'image/jpeg' }));
    setShot(null);
    setTaken(n => n + 1);
    if (remaining - 1 <= 0) onClose();   // the report is full
  }

  function switchCamera() {
    const next = (cameraIndex + 1) % cameras.length;
    setCameraIndex(next);
    start(cameras[next].deviceId);
  }

  // Escape closes; Space or Enter takes the photo (or keeps it)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onClose(); return; }
      const onButton = (e.target as HTMLElement).closest('button');
      if ((e.key === ' ' || e.key === 'Enter') && !onButton) {
        e.preventDefault();
        if (shot) keepPhoto(); else capture();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  return (
    <div style={cameraStyles.backdrop}>
      <div role="dialog" aria-modal="true" aria-labelledby="camera-title" style={cameraStyles.dialog}>
        <div style={cameraStyles.header}>
          <h2 id="camera-title" style={cameraStyles.title}><Camera size={20} /> Take a photo</h2>
          {taken > 0 && <span style={cameraStyles.count}>{taken} added</span>}
          <button type="button" onClick={onClose} style={cameraStyles.close} aria-label="Close camera"><X size={22} /></button>
        </div>

        <div style={cameraStyles.stage}>
          <video
            ref={video}
            playsInline
            muted
            style={{ ...cameraStyles.media, ...(mirrored ? { transform: 'scaleX(-1)' } : {}), ...(shot ? { display: 'none' } : {}) }}
          />
          {shot && <img src={shot.url} alt="The photo you just took" style={cameraStyles.media} />}
          {!live && !error && <p style={cameraStyles.status}>Starting camera…</p>}
          {error && (
            <div role="alert" style={cameraStyles.status}>
              <p style={{ margin: '0 0 12px' }}>{error}</p>
              <button type="button" style={cameraStyles.secondary} onClick={() => start(cameras[cameraIndex]?.deviceId)}>Try again</button>
            </div>
          )}
        </div>

        <div style={cameraStyles.controls}>
          {shot ? (
            <>
              <button type="button" style={cameraStyles.secondary} onClick={() => setShot(null)}>
                <RotateCcw size={18} /> Retake
              </button>
              <button type="button" style={cameraStyles.primary} onClick={keepPhoto} autoFocus>
                <Check size={18} /> Use photo
              </button>
            </>
          ) : (
            <>
              <span style={cameraStyles.side}>
                {cameras.length > 1 && (
                  <button type="button" style={cameraStyles.iconButton} onClick={switchCamera}
                    aria-label="Switch camera" title={`Switch camera (${cameraIndex + 1} of ${cameras.length})`}>
                    <RefreshCw size={20} />
                  </button>
                )}
              </span>
              <button type="button" style={{ ...cameraStyles.shutter, ...(live ? {} : { opacity: 0.4, cursor: 'default' }) }}
                onClick={capture} disabled={!live} aria-label="Take photo">
                <span style={cameraStyles.shutterInner} />
              </button>
              <span style={{ ...cameraStyles.side, justifyContent: 'flex-end' }}>
                <button type="button" style={cameraStyles.secondary} onClick={onClose}>Done</button>
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const button: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  padding: '10px 18px',
  borderRadius: '10px',
  font: 'inherit',
  fontWeight: 600,
  cursor: 'pointer',
};

const cameraStyles: Record<string, CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 10003,                  // above the header and the drop overlay
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '16px',
    backgroundColor: 'rgba(0, 0, 0, 0.7)',
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  },
  dialog: {
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    width: '100%',
    maxWidth: '860px',
    maxHeight: 'calc(100vh - 32px)',
    borderRadius: '14px',
    overflow: 'hidden',
    backgroundColor: '#111',
    color: '#f9fafb',
    boxShadow: '0 20px 40px rgba(0, 0, 0, 0.4)',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
    padding: '12px 16px',
  },
  title: {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    margin: 0,
    fontSize: '18px',
  },
  count: {
    padding: '2px 10px',
    borderRadius: '9999px',
    backgroundColor: '#f7cc0d',
    color: '#000',
    fontSize: '13px',
    fontWeight: 700,
  },
  close: {
    display: 'flex',
    marginLeft: 'auto',
    padding: '6px',
    border: 'none',
    borderRadius: '8px',
    background: 'none',
    color: 'inherit',
    cursor: 'pointer',
  },
  stage: {
    position: 'relative',
    flex: '1 1 auto',
    minHeight: '240px',
    aspectRatio: '16 / 9',
    backgroundColor: '#000',
  },
  media: {
    position: 'absolute',
    inset: 0,
    width: '100%',
    height: '100%',
    objectFit: 'contain',
  },
  status: {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    margin: 0,
    padding: '24px',
    color: '#d1d5db',
    textAlign: 'center',
  },
  controls: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '16px',
    padding: '14px 16px',
  },
  side: {
    flex: 1,
    display: 'flex',
  },
  shutter: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '68px',
    height: '68px',
    padding: 0,
    border: '4px solid #fff',
    borderRadius: '9999px',
    background: 'none',
    cursor: 'pointer',
  },
  shutterInner: {
    width: '52px',
    height: '52px',
    borderRadius: '9999px',
    backgroundColor: '#f7cc0d',
  },
  iconButton: {
    display: 'flex',
    padding: '10px',
    border: '1px solid rgba(255, 255, 255, 0.3)',
    borderRadius: '9999px',
    background: 'none',
    color: 'inherit',
    cursor: 'pointer',
  },
  primary: {
    ...button,
    border: 'none',
    backgroundColor: '#f7cc0d',
    color: '#000',
  },
  secondary: {
    ...button,
    border: '1px solid rgba(255, 255, 255, 0.35)',
    backgroundColor: 'transparent',
    color: '#f9fafb',
  },
};
