import React, { useEffect, useRef, useState } from "react";
import {
  Camera,
  Check,
  FlipHorizontal2,
  ImagePlus,
  Loader2,
  RotateCw,
  Star,
  Trash2,
  Upload,
  X,
  ZoomIn,
} from "lucide-react";
import { apiRequest } from "../services/api";

export interface ProductImageRecord {
  id: string;
  image_url: string;
  thumbnail_url: string | null;
  is_primary: boolean;
  width_px: number | null;
  height_px: number | null;
  byte_size: number;
  capture_source: string;
  is_archived: boolean;
  created_at: string;
}

interface CameraImageModalProps {
  open: boolean;
  onClose: () => void;
  productId?: string | null;
  productName?: string;
  existingImages?: ProductImageRecord[];
  onSaved: (payload: {
    imageDataUrl: string;
    thumbnailDataUrl: string;
    captureSource: "camera" | "upload";
    uploadedProduct?: unknown;
  }) => void;
  onRefreshGallery?: () => Promise<void>;
}

export const CameraImageModal: React.FC<CameraImageModalProps> = ({
  open,
  onClose,
  productId,
  productName,
  existingImages = [],
  onSaved,
  onRefreshGallery,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [mode, setMode] = useState<"choose" | "camera" | "edit" | "gallery">("choose");
  const [facingMode, setFacingMode] = useState<"environment" | "user">("environment");
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [sourceImageEl, setSourceImageEl] = useState<HTMLImageElement | null>(null);
  const [captureSource, setCaptureSource] = useState<"camera" | "upload">("upload");
  const [rotationDeg, setRotationDeg] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [aspect, setAspect] = useState<"4:3" | "1:1">("4:3");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    if (!open) {
      stopCamera();
      setSourceImageEl(null);
      setCameraError(null);
      setError(null);
      setMode("choose");
      setRotationDeg(0);
      setZoom(1);
    }
    return () => stopCamera();
  }, [open]);

  const startLiveCamera = async (facing: "environment" | "user" = facingMode) => {
    stopCamera();
    setCameraError(null);
    setError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        "Live browser camera access is unavailable on this device or context. Use 'Take Photo / Choose File' below."
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      streamRef.current = stream;
      setMode("camera");
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => undefined);
        }
      });
    } catch {
      setCameraError(
        "Camera permission was denied or no camera hardware is attached. You can still upload or capture via mobile file picker."
      );
    }
  };

  const loadDataUrlIntoEditor = (dataUrl: string, srcType: "camera" | "upload") => {
    const img = new Image();
    img.onload = () => {
      setSourceImageEl(img);
      setCaptureSource(srcType);
      setRotationDeg(0);
      setZoom(1);
      setMode("edit");
    };
    img.onerror = () => setError("Could not decode the selected image.");
    img.src = dataUrl;
  };

  const handleCaptureSnapshot = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) {
      setError("Camera frame is not ready yet.");
      return;
    }
    const tmp = document.createElement("canvas");
    tmp.width = video.videoWidth;
    tmp.height = video.videoHeight;
    const ctx = tmp.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, tmp.width, tmp.height);
    stopCamera();
    loadDataUrlIntoEditor(tmp.toDataURL("image/png"), "camera");
  };

  const handleFilePicked = (e: React.ChangeEvent<HTMLInputElement>, srcType: "camera" | "upload") => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (f.size > 10 * 1024 * 1024) {
      setError("Selected photo exceeds 10 MB limit.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        loadDataUrlIntoEditor(reader.result, srcType);
      }
    };
    reader.readAsDataURL(f);
  };

  const drawProcessedCanvas = (canvas: HTMLCanvasElement, targetWidth: number, targetHeight: number) => {
    if (!sourceImageEl) return;
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetWidth, targetHeight);

    const rotRad = (rotationDeg * Math.PI) / 180;
    const swapped = rotationDeg % 180 !== 0;
    const imgW = swapped ? sourceImageEl.height : sourceImageEl.width;
    const imgH = swapped ? sourceImageEl.width : sourceImageEl.height;
    const baseScale = Math.max(targetWidth / imgW, targetHeight / imgH) * zoom;

    ctx.save();
    ctx.translate(targetWidth / 2, targetHeight / 2);
    ctx.rotate(rotRad);
    ctx.scale(baseScale, baseScale);
    ctx.drawImage(sourceImageEl, -sourceImageEl.width / 2, -sourceImageEl.height / 2);
    ctx.restore();
  };

  useEffect(() => {
    if (mode !== "edit" || !sourceImageEl || !previewCanvasRef.current) return;
    const w = 640;
    const h = aspect === "1:1" ? 640 : 480;
    drawProcessedCanvas(previewCanvasRef.current, w, h);
  }, [mode, sourceImageEl, rotationDeg, zoom, aspect]);

  const handleConfirmSave = async () => {
    if (!sourceImageEl) return;
    setSaving(true);
    setError(null);
    try {
      const mainCanvas = document.createElement("canvas");
      const outW = 800;
      const outH = aspect === "1:1" ? 800 : 600;
      drawProcessedCanvas(mainCanvas, outW, outH);

      const thumbCanvas = document.createElement("canvas");
      drawProcessedCanvas(thumbCanvas, 280, aspect === "1:1" ? 280 : 210);

      // Prefer WebP with clean JPEG fallback if browser encoder lacks WebP
      let imageDataUrl = mainCanvas.toDataURL("image/webp", 0.86);
      if (!imageDataUrl.startsWith("data:image/webp")) {
        imageDataUrl = mainCanvas.toDataURL("image/jpeg", 0.86);
      }
      let thumbnailDataUrl = thumbCanvas.toDataURL("image/webp", 0.8);
      if (!thumbnailDataUrl.startsWith("data:image/webp")) {
        thumbnailDataUrl = thumbCanvas.toDataURL("image/jpeg", 0.8);
      }

      if (productId) {
        const uploadedProduct = await apiRequest(`/products/${productId}/image`, {
          method: "POST",
          body: JSON.stringify({
            image_data_url: imageDataUrl,
            thumbnail_data_url: thumbnailDataUrl,
            capture_source: captureSource,
          }),
        });
        if (onRefreshGallery) await onRefreshGallery();
        onSaved({ imageDataUrl, thumbnailDataUrl, captureSource, uploadedProduct });
      } else {
        onSaved({ imageDataUrl, thumbnailDataUrl, captureSource });
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save product photo.");
    } finally {
      setSaving(false);
    }
  };

  const handleSetPrimary = async (imageId: string) => {
    if (!productId) return;
    setSaving(true);
    try {
      await apiRequest(`/products/${productId}/images/${imageId}/primary`, { method: "PATCH" });
      if (onRefreshGallery) await onRefreshGallery();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update primary photo.");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleArchive = async (imageId: string, archived: boolean) => {
    if (!productId) return;
    setSaving(true);
    try {
      await apiRequest(`/products/${productId}/images/${imageId}/archive`, {
        method: "PATCH",
        body: JSON.stringify({ is_archived: archived }),
      });
      if (onRefreshGallery) await onRefreshGallery();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to archive photo.");
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4 overflow-y-auto">
      <div className="bg-white border border-slate-200 rounded-xl w-full max-w-2xl overflow-hidden shadow-xl">
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              {productName ? `Product Photo · ${productName}` : "Capture or Upload Product Photo"}
            </h3>
            <p className="text-xs text-slate-500">
              Mobile camera capture, upload, crop, rotate & optimize
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode bar */}
        <div className="px-5 pt-3 flex flex-wrap items-center gap-2 border-b border-slate-100 pb-3 text-xs">
          <button
            type="button"
            onClick={() => {
              stopCamera();
              setMode("choose");
            }}
            className={`px-3 py-1.5 rounded-lg font-medium whitespace-nowrap ${
              mode === "choose" ? "bg-[#0F294A] text-white" : "bg-slate-100 text-slate-700"
            }`}
          >
            Source Options
          </button>
          <button
            type="button"
            onClick={() => void startLiveCamera(facingMode)}
            className={`px-3 py-1.5 rounded-lg font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
              mode === "camera" ? "bg-[#0D9488] text-white" : "bg-slate-100 text-slate-700"
            }`}
          >
            <Camera className="w-3.5 h-3.5" /> Live Camera
          </button>
          {productId && (
            <button
              type="button"
              onClick={() => {
                stopCamera();
                setMode("gallery");
              }}
              className={`px-3 py-1.5 rounded-lg font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                mode === "gallery" ? "bg-[#0F294A] text-white" : "bg-slate-100 text-slate-700"
              }`}
            >
              <ImagePlus className="w-3.5 h-3.5" /> Saved Gallery ({existingImages.length})
            </button>
          )}
        </div>

        <div className="p-5 space-y-4">
          {error && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">{error}</div>
          )}
          {cameraError && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">{cameraError}</div>
          )}

          {mode === "choose" && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <button
                type="button"
                onClick={() => void startLiveCamera("environment")}
                className="p-4 border border-slate-200 rounded-xl hover:border-[#0D9488] hover:bg-teal-50/40 text-left space-y-2 transition-colors"
              >
                <Camera className="w-6 h-6 text-[#0D9488]" />
                <div className="font-semibold text-slate-900">Open Live Camera</div>
                <p className="text-slate-500">Use rear or front camera directly inside browser.</p>
              </button>

              <label className="p-4 border border-slate-200 rounded-xl hover:border-[#0F294A] hover:bg-slate-50 text-left space-y-2 cursor-pointer transition-colors">
                <Camera className="w-6 h-6 text-[#0F294A]" />
                <div className="font-semibold text-slate-900">Mobile Native Camera</div>
                <p className="text-slate-500">Launch phone camera app and import photo directly.</p>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(e) => handleFilePicked(e, "camera")}
                  className="hidden"
                />
              </label>

              <label className="p-4 border border-slate-200 rounded-xl hover:border-[#0F294A] hover:bg-slate-50 text-left space-y-2 cursor-pointer transition-colors">
                <Upload className="w-6 h-6 text-slate-700" />
                <div className="font-semibold text-slate-900">Choose Image File</div>
                <p className="text-slate-500">Upload PNG, JPEG, or WebP from gallery or desktop.</p>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => handleFilePicked(e, "upload")}
                  className="hidden"
                />
              </label>
            </div>
          )}

          {mode === "camera" && (
            <div className="space-y-3">
              <div className="relative bg-slate-900 rounded-xl overflow-hidden aspect-[4/3] flex items-center justify-center">
                <video ref={videoRef} playsInline muted autoPlay className="w-full h-full object-cover" />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    const next = facingMode === "environment" ? "user" : "environment";
                    setFacingMode(next);
                    void startLiveCamera(next);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50"
                >
                  <FlipHorizontal2 className="w-4 h-4" /> Switch Camera ({facingMode === "environment" ? "Rear" : "Front"})
                </button>
                <button
                  type="button"
                  onClick={handleCaptureSnapshot}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0D9488] hover:bg-teal-700 text-white font-semibold rounded-lg"
                >
                  <Camera className="w-4 h-4" /> Capture Photo
                </button>
              </div>
            </div>
          )}

          {mode === "edit" && sourceImageEl && (
            <div className="space-y-4">
              <div className="bg-slate-100 rounded-xl p-3 flex items-center justify-center">
                <canvas
                  ref={previewCanvasRef}
                  className="max-h-72 w-auto rounded-lg border border-slate-200 bg-white shadow-sm"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setRotationDeg((d) => (d + 90) % 360)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded-lg hover:bg-slate-50"
                  >
                    <RotateCw className="w-3.5 h-3.5" /> Rotate 90°
                  </button>
                  <button
                    type="button"
                    onClick={() => setAspect((a) => (a === "4:3" ? "1:1" : "4:3"))}
                    className="px-3 py-1.5 border border-slate-300 rounded-lg hover:bg-slate-50 font-medium"
                  >
                    Aspect: {aspect}
                  </button>
                </div>

                <label className="flex items-center gap-2 text-slate-700">
                  <ZoomIn className="w-3.5 h-3.5" />
                  <span>Zoom {zoom.toFixed(1)}x</span>
                  <input
                    type="range"
                    min="1"
                    max="2.5"
                    step="0.1"
                    value={zoom}
                    onChange={(e) => setZoom(Number(e.target.value))}
                    className="w-28"
                  />
                </label>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 text-xs">
                <button
                  type="button"
                  onClick={() => setMode("choose")}
                  className="px-4 py-2 border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50"
                >
                  Retake / Pick Another
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleConfirmSave()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0F294A] hover:bg-[#0D9488] text-white font-semibold rounded-lg"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  {productId ? "Upload & Set Primary Photo" : "Use Prepared Photo"}
                </button>
              </div>
            </div>
          )}

          {mode === "gallery" && (
            <div className="space-y-3">
              {existingImages.length === 0 ? (
                <div className="text-center py-8 text-xs text-slate-500">
                  No photos uploaded for this item yet. Capture or upload a photo above.
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  {existingImages.map((img) => (
                    <div
                      key={img.id}
                      className={`border rounded-xl overflow-hidden bg-white ${
                        img.is_primary ? "border-[#0D9488]" : "border-slate-200"
                      } ${img.is_archived ? "opacity-60" : ""}`}
                    >
                      <div className="aspect-[4/3] bg-slate-100 overflow-hidden">
                        <img
                          src={img.thumbnail_url || img.image_url}
                          alt={productName || "Product"}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="p-2.5 text-[11px] space-y-1.5">
                        <div className="text-slate-600 truncate">
                          {img.capture_source === "camera" ? "Camera" : "Upload"} ·{" "}
                          {img.width_px && img.height_px ? `${img.width_px}x${img.height_px}` : "Image"} ·{" "}
                          {Math.round(img.byte_size / 1024)} KB
                        </div>
                        <div className="flex items-center justify-between gap-1">
                          {img.is_primary ? (
                            <span className="text-[#0D9488] font-semibold">Primary</span>
                          ) : (
                            <button
                              type="button"
                              disabled={saving || img.is_archived}
                              onClick={() => void handleSetPrimary(img.id)}
                              className="inline-flex items-center gap-1 text-[#0F294A] hover:underline font-medium disabled:opacity-40"
                            >
                              <Star className="w-3 h-3" /> Set Primary
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void handleToggleArchive(img.id, !img.is_archived)}
                            className="inline-flex items-center gap-1 text-slate-600 hover:text-red-600"
                          >
                            <Trash2 className="w-3 h-3" /> {img.is_archived ? "Restore" : "Archive"}
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
