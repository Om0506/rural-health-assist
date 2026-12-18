import { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { FaQrcode, FaTimes, FaCamera, FaUpload } from 'react-icons/fa';
import Button from './ui/Button';
import { decodeQrImageFile, decodeVideoFrame } from '../utils/qrDecode';

function QRScannerModal({ open, onClose, onScanSuccess, loading = false, error = '' }) {
  const [cameraReady, setCameraReady] = useState(false);
  const [localError, setLocalError] = useState('');
  const [capturing, setCapturing] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const fileInputRef = useRef(null);
  const busyRef = useRef(false);
  const cooldownUntilRef = useRef(0);
  const onScanSuccessRef = useRef(onScanSuccess);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onScanSuccessRef.current = onScanSuccess;
    onCloseRef.current = onClose;
  }, [onScanSuccess, onClose]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => {
    if (!open) return undefined;

    let cancelled = false;
    setLocalError('');
    setCameraReady(false);
    setCapturing(false);
    busyRef.current = false;
    cooldownUntilRef.current = 0;

    const startPreview = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setLocalError('Camera is not supported in this browser. You can upload a QR image instead.');
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });

        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          if (video.readyState < 1) {
            await new Promise((resolve) => {
              const onMeta = () => {
                video.removeEventListener('loadedmetadata', onMeta);
                resolve();
              };
              video.addEventListener('loadedmetadata', onMeta, { once: true });
            });
          }
          if (cancelled) return;
          await video.play();
          if (!cancelled) setCameraReady(true);
        }
      } catch {
        if (!cancelled) {
          setLocalError('Unable to open camera. Allow camera permission or upload a QR image.');
        }
      }
    };

    startPreview();

    return () => {
      cancelled = true;
      stopCamera();
      setCameraReady(false);
    };
  }, [open, stopCamera]);

  useEffect(() => {
    if (!loading) setCapturing(false);
  }, [loading, error]);

  // Continuous auto-scan while camera preview is active.
  useEffect(() => {
    if (!open || !cameraReady) return undefined;

    let cancelled = false;
    let timerId = null;

    const tick = async () => {
      if (cancelled) return;

      const video = videoRef.current;
      if (
        video &&
        !busyRef.current &&
        !loading &&
        Date.now() >= cooldownUntilRef.current
      ) {
        try {
          const decodedText = await decodeVideoFrame(video, { thorough: false });
          if (decodedText && !cancelled && !busyRef.current) {
            busyRef.current = true;
            setLocalError('');
            try {
              const scanResult = await onScanSuccessRef.current?.(decodedText);
              if (scanResult === true) {
                stopCamera();
                onCloseRef.current?.();
                return;
              }
              cooldownUntilRef.current = Date.now() + 1800;
            } finally {
              busyRef.current = false;
            }
          }
        } catch {
          // Ignore transient frame decode failures during background auto-scan.
        }
      }

      if (!cancelled) {
        timerId = setTimeout(tick, 300);
      }
    };

    timerId = setTimeout(tick, 300);
    return () => {
      cancelled = true;
      if (timerId) clearTimeout(timerId);
    };
  }, [open, cameraReady, loading, stopCamera]);

  const submitDecodedText = async (decodedText) => {
    setLocalError('');
    const scanResult = await onScanSuccessRef.current?.(decodedText);
    if (scanResult === true) {
      stopCamera();
      onCloseRef.current?.();
      return true;
    }
    cooldownUntilRef.current = Date.now() + 1800;
    return false;
  };

  const handleManualScan = async () => {
    if (!videoRef.current || busyRef.current || capturing) return;
    busyRef.current = true;
    setCapturing(true);
    setLocalError('');

    try {
      const decodedText = await decodeVideoFrame(videoRef.current, { thorough: true });
      if (!decodedText) {
        setLocalError('QR code not detected. Hold steady and try again.');
        return;
      }
      await submitDecodedText(decodedText);
    } catch {
      setLocalError('QR code not detected. Hold steady and try again.');
    } finally {
      busyRef.current = false;
      setCapturing(false);
    }
  };

  const handleUploadFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file || busyRef.current) {
      event.target.value = '';
      return;
    }
    busyRef.current = true;
    setCapturing(true);
    setLocalError('');

    try {
      const decodedText = await decodeQrImageFile(file);
      await submitDecodedText(decodedText);
    } catch (err) {
      if (err?.message === 'QR_DECODE_FAILED') {
        setLocalError('Could not read QR from image. Please upload a clear QR image.');
      } else {
        setLocalError('Unable to process QR code. Please try again.');
      }
    } finally {
      event.target.value = '';
      busyRef.current = false;
      setCapturing(false);
    }
  };

  const displayedError = error || localError;

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-[100] bg-slate-950"
        >
          <div className="relative h-full flex flex-col">
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-4 bg-slate-900/90 backdrop-blur border-b border-slate-800">
              <div className="flex items-center gap-2 text-white font-semibold">
                <FaQrcode className="text-brand-400" />
                <span>Scan Patient QR</span>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-xl bg-white/10 text-white hover:bg-white/20 transition"
                aria-label="Close scanner"
              >
                <FaTimes />
              </button>
            </div>

            {/* Scanner viewport */}
            <div className="flex-1 relative flex items-center justify-center overflow-hidden">
              <video
                ref={videoRef}
                playsInline
                muted
                className="absolute inset-0 w-full h-full object-cover"
              />

              {/* Overlay */}
              <div className="absolute inset-0 bg-slate-950/30" />

              {/* Scan frame */}
              <div className="relative z-10 w-64 h-64 sm:w-72 sm:h-72">
                <div className="absolute inset-0 rounded-3xl border-2 border-white/90 scanner-frame" />
                <div className="absolute top-0 left-0 w-8 h-8 border-t-4 border-l-4 border-brand-400 rounded-tl-2xl" />
                <div className="absolute top-0 right-0 w-8 h-8 border-t-4 border-r-4 border-brand-400 rounded-tr-2xl" />
                <div className="absolute bottom-0 left-0 w-8 h-8 border-b-4 border-l-4 border-brand-400 rounded-bl-2xl" />
                <div className="absolute bottom-0 right-0 w-8 h-8 border-b-4 border-r-4 border-brand-400 rounded-br-2xl" />
                <div className="absolute left-4 right-4 h-0.5 bg-gradient-to-r from-transparent via-brand-400 to-transparent animate-scan-line top-1/2" />
              </div>

              {!cameraReady && (
                <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-950/80 z-20 text-white gap-3">
                  <FaCamera className="w-12 h-12 text-brand-400 animate-pulse-soft" />
                  <p className="text-sm">Starting camera...</p>
                  <p className="text-xs text-slate-400 max-w-xs text-center px-4">
                    Allow camera access when prompted, or upload a QR image below
                  </p>
                </div>
              )}
            </div>

            {/* Controls */}
            <div className="p-4 sm:p-6 bg-slate-900/95 backdrop-blur border-t border-slate-800 space-y-3">
              <p className="text-center text-sm text-slate-400">
                Align the patient QR code inside the frame
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleUploadFile}
                className="hidden"
              />
              <div className="flex gap-3 max-w-md mx-auto">
                <Button
                  onClick={handleManualScan}
                  disabled={!cameraReady || capturing || loading}
                  loading={capturing || loading}
                  className="flex-1"
                >
                  {capturing || loading ? 'Scanning...' : 'Scan Now'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={capturing || loading}
                  className="!bg-slate-800 !text-white !border-slate-700"
                >
                  <FaUpload className="mr-1.5" />
                  Upload
                </Button>
                <Button variant="ghost" onClick={onClose} className="!bg-slate-800 !text-white !border-slate-700">
                  Cancel
                </Button>
              </div>
              {displayedError && (
                <p className="text-center text-sm text-red-400" role="alert">{displayedError}</p>
              )}
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export default QRScannerModal;
