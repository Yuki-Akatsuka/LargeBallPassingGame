/**
 * Camera stream management + 2-stage AI person segmentation:
 * - Real-time preview: MediaPipe ImageSegmenter (Multiclass 6-class or Fast binary)
 *   with Temporal EMA + 3x3 spatial smoothing + anti-aliased mask upscaling.
 * - High-precision capture: Web Worker running BiRefNet-lite or MODNet via Transformers.js
 *   (with automatic fallback to preview mask if WebGPU/WASM fails).
 */

import {
  STAGE_WIDTH,
  STAGE_HEIGHT,
  POST_CAPTURE_ORIENTATION,
  PREVIEW_MODELS,
  CAPTURE_MODELS,
} from './config.js';

const TASKS_VISION_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/vision_bundle.mjs';
const TASKS_VISION_WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm';
const PLAYABLE_BOTTOM_Y = 640; // Top surface of Stage 1 bottomFloor (prevents spawning inside the floor)

const PREVIEW_MODEL_URLS = {
  [PREVIEW_MODELS.MULTICLASS]:
    'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite',
  [PREVIEW_MODELS.FAST]:
    'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite',
};

export class PersonSegmenter {
  constructor() {
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.video.autoplay = true;

    this.stream = null;
    this.visionFileset = null;
    this.visionModule = null;
    this.segmenter = null;
    this.activePreviewModel = null;
    this.segmenterReady = false;
    this.segmenterLoading = false;
    this.segmenterError = null;

    this.cameraReady = false;
    this.cameraError = null;
    this.virtualMode = false;
    this.virtualPose = 'diagonal_ramp';

    this.personLabelIndex = 0;
    this.invertFromLabel = false;
    this.lastVideoTime = -1;
    this.lastTimestampMs = 0;

    // Temporal EMA buffer for flicker-free preview
    this.emaMask = null;
    this.emaWidth = 0;
    this.emaHeight = 0;
    this.smoothScratch = null;

    // Reusable stage-sized canvases
    this.stageFrameCanvas = document.createElement('canvas');
    this.stageFrameCanvas.width = STAGE_WIDTH;
    this.stageFrameCanvas.height = STAGE_HEIGHT;
    this.stageFrameCtx = this.stageFrameCanvas.getContext('2d', { willReadFrequently: true });

    this.maskSmallCanvas = document.createElement('canvas');
    this.maskSmallCtx = this.maskSmallCanvas.getContext('2d');
    this.maskImageData = null;

    this.outputCanvas = document.createElement('canvas');
    this.outputCanvas.width = STAGE_WIDTH;
    this.outputCanvas.height = STAGE_HEIGHT;
    this.outputCtx = this.outputCanvas.getContext('2d');

    // Web Worker for BiRefNet / MODNet high-precision capture
    this.bgWorker = null;
    this.bgReqCounter = 0;
    this.bgPending = new Map();
    this.bgModelStatus = {
      birefnet: { state: 'idle', progress: 0, device: null, error: null },
      modnet: { state: 'idle', progress: 0, device: null, error: null },
    };
    this.onBgStatusChange = null;
  }

  _ensureBgWorker() {
    if (this.bgWorker) return this.bgWorker;
    if (typeof Worker === 'undefined') return null;

    try {
      this.bgWorker = new Worker(new URL('./bgWorker.js', import.meta.url), { type: 'module' });
      this.bgWorker.onmessage = (event) => {
        const msg = event.data;
        if (!msg) return;

        if (msg.type === 'progress') {
          const st = this.bgModelStatus[msg.modelKey];
          if (st) {
            st.state = 'loading';
            st.progress = msg.progress;
            this.onBgStatusChange?.(msg.modelKey, { ...st });
          }
        } else if (msg.type === 'ready') {
          const st = this.bgModelStatus[msg.modelKey];
          if (st) {
            st.state = 'ready';
            st.progress = 100;
            st.device = msg.device;
            st.error = null;
            this.onBgStatusChange?.(msg.modelKey, { ...st });
          }
        } else if (msg.type === 'error') {
          const st = this.bgModelStatus[msg.modelKey];
          if (st) {
            if (!st.retriedOnce) {
              st.retriedOnce = true;
              st.state = 'loading';
              st.error = null;
              this.onBgStatusChange?.(msg.modelKey, { ...st });
              setTimeout(() => {
                this.bgWorker?.postMessage({ type: 'preload', modelKey: msg.modelKey });
              }, 1500);
            } else {
              st.state = 'error';
              st.error = msg.error;
              this.onBgStatusChange?.(msg.modelKey, { ...st });
            }
          }
        } else if (msg.type === 'segmented') {
          const st = this.bgModelStatus[msg.modelKey];
          if (st) {
            st.state = 'ready';
            st.progress = 100;
            st.device = msg.device;
            this.onBgStatusChange?.(msg.modelKey, { ...st });
          }
          const pending = this.bgPending.get(msg.id);
          if (pending) {
            this.bgPending.delete(msg.id);
            pending.resolve(msg);
          }
        } else if (msg.type === 'segment_error') {
          const pending = this.bgPending.get(msg.id);
          if (pending) {
            this.bgPending.delete(msg.id);
            pending.reject(new Error(msg.error));
          }
        }
      };

      this.bgWorker.onerror = (err) => {
        console.warn('bgWorker error:', err);
        for (const [, p] of this.bgPending) {
          p.reject(new Error(err?.message || 'Worker error'));
        }
        this.bgPending.clear();
      };

      return this.bgWorker;
    } catch (err) {
      console.warn('Could not initialize bgWorker:', err);
      return null;
    }
  }

  /**
   * Preload high-precision capture model (BiRefNet or MODNet) in the background worker.
   */
  preloadCaptureModel(captureModel) {
    if (captureModel !== CAPTURE_MODELS.BIREFNET && captureModel !== CAPTURE_MODELS.MODNET) {
      return;
    }
    const st = this.bgModelStatus[captureModel];
    if (st && (st.state === 'loading' || st.state === 'ready')) return;

    const worker = this._ensureBgWorker();
    if (!worker) return;

    if (st) {
      st.state = 'loading';
      st.progress = 0;
      st.error = null;
      this.onBgStatusChange?.(captureModel, { ...st });
    }
    worker.postMessage({ type: 'preload', modelKey: captureModel });
  }

  /**
   * Initialize or switch MediaPipe ImageSegmenter preview model.
   */
  async initSegmenter(previewModel = PREVIEW_MODELS.MULTICLASS, onStatus) {
    if (this.segmenterLoading) return;
    if (this.segmenterReady && this.activePreviewModel === previewModel) return;

    this.segmenterLoading = true;
    this.segmenterReady = false;
    this.emaMask = null;

    try {
      const modelUrl = PREVIEW_MODEL_URLS[previewModel] || PREVIEW_MODEL_URLS[PREVIEW_MODELS.MULTICLASS];
      onStatus?.(
        previewModel === PREVIEW_MODELS.MULTICLASS
          ? 'プレビューAI（Multiclass）を読み込み中...'
          : 'プレビューAI（Fast）を読み込み中...'
      );

      if (!this.visionModule) {
        this.visionModule = await import(TASKS_VISION_CDN);
      }
      if (!this.visionFileset) {
        this.visionFileset = await this.visionModule.FilesetResolver.forVisionTasks(TASKS_VISION_WASM);
      }

      if (this.segmenter) {
        try {
          this.segmenter.close();
        } catch {
          // Ignore close error
        }
        this.segmenter = null;
      }

      const { ImageSegmenter } = this.visionModule;
      const createWithDelegate = async (delegate) =>
        ImageSegmenter.createFromOptions(this.visionFileset, {
          baseOptions: {
            modelAssetPath: modelUrl,
            delegate,
          },
          runningMode: 'VIDEO',
          outputConfidenceMasks: true,
          outputCategoryMask: false,
        });

      try {
        this.segmenter = await createWithDelegate('GPU');
      } catch (gpuErr) {
        console.warn('GPU delegate failed, falling back to CPU:', gpuErr);
        this.segmenter = await createWithDelegate('CPU');
      }

      // Determine foreground vs background polarity cleanly
      const labels = typeof this.segmenter.getLabels === 'function' ? this.segmenter.getLabels() : [];
      if (labels.length > 1) {
        // Multiclass model: index 0 is almost always 'background'; use 1 - background for full person!
        const bgIdx = labels.findIndex((l) => String(l).toLowerCase().includes('background'));
        if (bgIdx >= 0) {
          this.personLabelIndex = bgIdx;
          this.invertFromLabel = true;
        } else {
          this.personLabelIndex = 1;
          this.invertFromLabel = false;
        }
      } else if (labels.length === 1) {
        this.personLabelIndex = 0;
        this.invertFromLabel = String(labels[0]).toLowerCase().includes('background');
      } else {
        this.personLabelIndex = 0;
        this.invertFromLabel = false;
      }

      this.activePreviewModel = previewModel;
      this.segmenterReady = true;
      this.segmenterError = null;
      this.lastVideoTime = -1;
      onStatus?.('AI人物切り抜き 準備完了');
    } catch (err) {
      console.error('Failed to initialize MediaPipe ImageSegmenter:', err);
      this.segmenterError = err?.message || '人物切り抜きモデルの読み込みに失敗しました';
      this.segmenterReady = false;
    } finally {
      this.segmenterLoading = false;
    }
  }

  async startCamera(facingMode = 'user') {
    this.stopCamera();
    this.cameraReady = false;
    this.cameraError = null;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.cameraError = 'このブラウザまたは接続環境（HTTPS / localhost以外）ではカメラAPIを利用できません';
      return false;
    }

    try {
      const constraints = {
        audio: false,
        video: {
          facingMode: { ideal: facingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      this.stream = stream;
      this.video.srcObject = stream;

      await new Promise((resolve, reject) => {
        const onLoaded = () => {
          cleanup();
          resolve();
        };
        const onError = (e) => {
          cleanup();
          reject(e);
        };
        const cleanup = () => {
          this.video.removeEventListener('loadedmetadata', onLoaded);
          this.video.removeEventListener('error', onError);
        };
        this.video.addEventListener('loadedmetadata', onLoaded);
        this.video.addEventListener('error', onError);
      });

      await this.video.play();
      this.cameraReady = true;
      this.lastVideoTime = -1;
      this.emaMask = null;
      return true;
    } catch (err) {
      console.warn('Camera start failed:', err);
      if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
        this.cameraError = 'カメラへのアクセスが拒否されました。設定からカメラ権限を許可してください。';
      } else if (err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError') {
        this.cameraError = 'カメラが見つかりません。テストモードまたはカメラ接続デバイスをお試しください。';
      } else {
        this.cameraError = `カメラ起動エラー: ${err?.message || err?.name || '不明なエラー'}`;
      }
      return false;
    }
  }

  stopCamera() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.video.srcObject = null;
    this.cameraReady = false;
  }

  _drawCoverVideo(ctx, mirrored) {
    const vw = this.video.videoWidth || STAGE_WIDTH;
    const vh = this.video.videoHeight || STAGE_HEIGHT;
    const targetH = PLAYABLE_BOTTOM_Y;
    const scale = Math.max(STAGE_WIDTH / vw, targetH / vh);
    const drawW = vw * scale;
    const drawH = vh * scale;
    const dx = (STAGE_WIDTH - drawW) * 0.5;
    const dy = (targetH - drawH) * 0.5;

    ctx.save();
    ctx.clearRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
    ctx.beginPath();
    ctx.rect(0, 0, STAGE_WIDTH, targetH);
    ctx.clip();
    if (mirrored) {
      ctx.translate(STAGE_WIDTH, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(this.video, dx, dy, drawW, drawH);
    ctx.restore();
  }

  /**
   * 3x3 weighted spatial smooth ([1,2,1; 2,4,2; 1,2,1]/16) to soften jagged mask edges.
   */
  _spatialSmooth3x3(src, w, h) {
    const len = w * h;
    if (!this.smoothScratch || this.smoothScratch.length !== len) {
      this.smoothScratch = new Float32Array(len);
    }
    const dst = this.smoothScratch;
    dst.set(src);

    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        dst[i] =
          (src[i - w - 1] +
            2 * src[i - w] +
            src[i - w + 1] +
            2 * src[i - 1] +
            4 * src[i] +
            2 * src[i + 1] +
            src[i + w - 1] +
            2 * src[i + w] +
            src[i + w + 1]) *
          0.0625;
      }
    }
    return dst;
  }

  /**
   * Real-time preview segmentation (runs on every animation frame during READY / COUNTDOWN).
   */
  updateLiveFrame(settings) {
    if (this.virtualMode) {
      return this._renderVirtualPose(this.virtualPose, settings.mirrorPreview);
    }

    if (!this.cameraReady || this.video.readyState < 2) {
      return null;
    }

    const mirrored = Boolean(settings.mirrorPreview);
    this._drawCoverVideo(this.stageFrameCtx, mirrored);

    if (!this.segmenterReady || !this.segmenter) {
      this.outputCtx.clearRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
      this.outputCtx.save();
      this.outputCtx.globalAlpha = 0.45;
      this.outputCtx.drawImage(this.stageFrameCanvas, 0, 0);
      this.outputCtx.restore();
      return this.outputCanvas;
    }

    const currentVideoTime = this.video.currentTime;
    if (currentVideoTime !== this.lastVideoTime) {
      this.lastVideoTime = currentVideoTime;
      const nowMs = Math.max(this.lastTimestampMs + 1, Math.round(performance.now()));
      this.lastTimestampMs = nowMs;

      const result = this.segmenter.segmentForVideo(this.stageFrameCanvas, nowMs);
      try {
        if (result?.confidenceMasks?.length > 0) {
          const idx = Math.min(this.personLabelIndex, result.confidenceMasks.length - 1);
          const confMask = result.confidenceMasks[idx];
          const mw = confMask.width;
          const mh = confMask.height;
          const rawData = confMask.getAsFloat32Array();
          const len = mw * mh;

          if (this.maskSmallCanvas.width !== mw || this.maskSmallCanvas.height !== mh) {
            this.maskSmallCanvas.width = mw;
            this.maskSmallCanvas.height = mh;
            this.maskImageData = this.maskSmallCtx.createImageData(mw, mh);
            this.emaMask = new Float32Array(len);
            this.emaWidth = mw;
            this.emaHeight = mh;
          }

          const invert = Boolean(settings.invertMask) !== this.invertFromLabel;
          const smooth = settings.smoothPreview !== false;

          // Temporal EMA smoothing reduces flicker & random holes
          if (smooth && this.emaMask && this.emaWidth === mw && this.emaHeight === mh) {
            const blend = 0.65;
            for (let i = 0; i < len; i++) {
              const p = invert ? 1 - rawData[i] : rawData[i];
              this.emaMask[i] = blend * p + (1 - blend) * this.emaMask[i];
            }
          } else {
            for (let i = 0; i < len; i++) {
              this.emaMask[i] = invert ? 1 - rawData[i] : rawData[i];
            }
          }

          const probField = smooth ? this._spatialSmooth3x3(this.emaMask, mw, mh) : this.emaMask;
          const outPixels = this.maskImageData.data;
          const threshold = settings.segmentationThreshold ?? 0.5;
          const feather = smooth ? 0.16 : 0.10;

          for (let i = 0; i < len; i++) {
            const p = probField[i];
            let alpha = 0;
            if (p >= threshold + feather) {
              alpha = 255;
            } else if (p > threshold - feather) {
              // Smoothstep curve for natural anti-aliased edge
              const t = (p - (threshold - feather)) / (2 * feather);
              alpha = Math.round(t * t * (3 - 2 * t) * 255);
            }
            const o = i * 4;
            outPixels[o] = 255;
            outPixels[o + 1] = 255;
            outPixels[o + 2] = 255;
            outPixels[o + 3] = alpha;
          }

          this.maskSmallCtx.putImageData(this.maskImageData, 0, 0);
          confMask.close?.();
        }
      } finally {
        result?.close?.();
      }
    }

    // Composite person cutout with anti-aliased mask upscaling
    this.outputCtx.clearRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
    this.outputCtx.drawImage(this.stageFrameCanvas, 0, 0);
    this.outputCtx.save();
    this.outputCtx.globalCompositeOperation = 'destination-in';
    this.outputCtx.imageSmoothingEnabled = true;
    this.outputCtx.imageSmoothingQuality = 'high';
    if (settings.smoothPreview !== false) {
      this.outputCtx.filter = 'blur(2px)';
    }
    this.outputCtx.drawImage(this.maskSmallCanvas, 0, 0, STAGE_WIDTH, STAGE_HEIGHT);
    this.outputCtx.restore();

    return this.outputCanvas;
  }

  /**
   * Capture a synchronous preview snapshot (used for virtual poses, tests, or fast fallback).
   */
  captureSnapshot(settings) {
    this.updateLiveFrame(settings);
    const snap = document.createElement('canvas');
    snap.width = STAGE_WIDTH;
    snap.height = STAGE_HEIGHT;
    const sctx = snap.getContext('2d');

    const shouldUnmirror =
      Boolean(settings.mirrorPreview) &&
      settings.postCaptureOrientation === POST_CAPTURE_ORIENTATION.UNMIRROR;

    if (shouldUnmirror) {
      sctx.translate(STAGE_WIDTH, 0);
      sctx.scale(-1, 1);
    }
    sctx.drawImage(this.outputCanvas, 0, 0);
    return snap;
  }

  /**
   * Capture raw unmasked camera frame at full 1280x720 resolution for high-precision AI matting.
   */
  captureRawFrame(settings) {
    const rawCanvas = document.createElement('canvas');
    rawCanvas.width = STAGE_WIDTH;
    rawCanvas.height = STAGE_HEIGHT;
    const rctx = rawCanvas.getContext('2d', { willReadFrequently: true });

    const effectiveMirror =
      Boolean(settings.mirrorPreview) &&
      settings.postCaptureOrientation !== POST_CAPTURE_ORIENTATION.UNMIRROR;

    if (!this.virtualMode && this.cameraReady && this.video.readyState >= 2) {
      this._drawCoverVideo(rctx, effectiveMirror);
    }
    return rawCanvas;
  }

  /**
   * 2-stage capture: runs BiRefNet-lite or MODNet in background Web Worker on the captured frame,
   * falling back cleanly to the MediaPipe preview mask if unavailable or on error.
   */
  async captureHighPrecisionSnapshot(settings, onProgressMsg) {
    const previewSnapshot = this.captureSnapshot(settings);

    if (this.virtualMode || settings.captureModel === CAPTURE_MODELS.PREVIEW) {
      return {
        snapshotCanvas: previewSnapshot,
        modelUsed: 'preview',
        elapsedMs: 0,
        device: 'canvas',
        fallbackReason: null,
      };
    }

    if (!this.cameraReady || this.video.readyState < 2) {
      return {
        snapshotCanvas: previewSnapshot,
        modelUsed: 'preview',
        elapsedMs: 0,
        device: 'cpu',
        fallbackReason: 'カメラ映像が待機中のためプレビューマスクを使用',
      };
    }

    const worker = this._ensureBgWorker();
    if (!worker) {
      return {
        snapshotCanvas: previewSnapshot,
        modelUsed: 'preview',
        elapsedMs: 0,
        device: 'cpu',
        fallbackReason: 'Web Worker非対応のためプレビューマスクを使用',
      };
    }

    const rawCanvas = this.captureRawFrame(settings);
    const rawCtx = rawCanvas.getContext('2d', { willReadFrequently: true });
    const imgData = rawCtx.getImageData(0, 0, STAGE_WIDTH, STAGE_HEIGHT);

    const modelKey = settings.captureModel;
    onProgressMsg?.(
      modelKey === CAPTURE_MODELS.BIREFNET
        ? 'BiRefNet で人物を高精度切り抜き中...'
        : 'MODNet で人物を切り抜き中...'
    );

    try {
      const id = ++this.bgReqCounter;
      const bufferCopy = imgData.data.buffer.slice(0);
      const response = await new Promise((resolve, reject) => {
        this.bgPending.set(id, { resolve, reject });
        worker.postMessage(
          {
            type: 'segment',
            id,
            modelKey,
            width: STAGE_WIDTH,
            height: STAGE_HEIGHT,
            rgbaBuffer: bufferCopy,
          },
          [bufferCopy]
        );
      });

      // Composite high-res alpha mask onto the captured RGB frame
      const { maskWidth, maskHeight, alphaBuffer, elapsedMs, device } = response;
      const alphaBytes = new Uint8ClampedArray(alphaBuffer);

      const maskCanvas = document.createElement('canvas');
      maskCanvas.width = maskWidth;
      maskCanvas.height = maskHeight;
      const mctx = maskCanvas.getContext('2d');
      const mImg = mctx.createImageData(maskWidth, maskHeight);
      const dst = mImg.data;
      const thresholdByte = Math.round((settings.segmentationThreshold ?? 0.5) * 255);
      const lowCut = Math.max(0, thresholdByte - 36);
      const highCut = Math.min(255, thresholdByte + 36);
      const span = Math.max(1, highCut - lowCut);

      for (let i = 0; i < alphaBytes.length; i++) {
        const a = alphaBytes[i];
        let outA = 0;
        if (a >= highCut) outA = 255;
        else if (a > lowCut) outA = Math.round(((a - lowCut) / span) * 255);

        const o = i * 4;
        dst[o] = 255;
        dst[o + 1] = 255;
        dst[o + 2] = 255;
        dst[o + 3] = outA;
      }
      mctx.putImageData(mImg, 0, 0);

      const resultCanvas = document.createElement('canvas');
      resultCanvas.width = STAGE_WIDTH;
      resultCanvas.height = STAGE_HEIGHT;
      const resCtx = resultCanvas.getContext('2d');
      resCtx.drawImage(rawCanvas, 0, 0);
      resCtx.globalCompositeOperation = 'destination-in';
      resCtx.imageSmoothingEnabled = true;
      resCtx.imageSmoothingQuality = 'high';
      resCtx.drawImage(maskCanvas, 0, 0, STAGE_WIDTH, STAGE_HEIGHT);
      resCtx.globalCompositeOperation = 'source-over';

      return {
        snapshotCanvas: resultCanvas,
        modelUsed: modelKey,
        elapsedMs,
        device,
        fallbackReason: null,
      };
    } catch (err) {
      console.warn(`High-precision segmentation (${modelKey}) failed, falling back to preview:`, err);
      return {
        snapshotCanvas: previewSnapshot,
        modelUsed: 'preview',
        elapsedMs: 0,
        device: 'fallback',
        fallbackReason: `${modelKey} 実行エラーのためプレビューマスクを使用 (${err?.message || '不明'})`,
      };
    }
  }

  /**
   * Virtual human silhouette generator for camera-less testing & demonstration.
   */
  _renderVirtualPose(poseName, mirrored) {
    const ctx = this.outputCtx;
    ctx.save();
    ctx.clearRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
    if (mirrored) {
      ctx.translate(STAGE_WIDTH, 0);
      ctx.scale(-1, 1);
    }

    const drawPerson = (cx, baseY, leanRad = 0, armLeftAngle = -0.4, armRightAngle = 0.4, color = '#2f5e8a') => {
      ctx.save();
      ctx.translate(cx, baseY);
      ctx.rotate(leanRad);
      ctx.fillStyle = color;
      ctx.strokeStyle = '#1b3b5a';
      ctx.lineWidth = 4;

      const fillCapsule = (x1, y1, x2, y2, r) => {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineWidth = r * 2;
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.restore();
      };

      // Legs
      fillCapsule(-22, -110, -34, -12, 19);
      fillCapsule(22, -110, 34, -12, 19);
      // Torso
      ctx.beginPath();
      ctx.roundRect(-42, -238, 84, 140, 28);
      ctx.fill();
      // Neck (connects torso to head cleanly)
      ctx.fillRect(-18, -262, 36, 36);
      // Left arm
      ctx.save();
      ctx.translate(-38, -214);
      ctx.rotate(armLeftAngle);
      fillCapsule(0, 0, -95, 16, 15);
      ctx.restore();
      // Right arm
      ctx.save();
      ctx.translate(38, -214);
      ctx.rotate(armRightAngle);
      fillCapsule(0, 0, 95, 16, 15);
      ctx.restore();
      // Head
      ctx.beginPath();
      ctx.arc(0, -276, 36, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(-12, -280, 5, 0, Math.PI * 2);
      ctx.arc(12, -280, 5, 0, Math.PI * 2);
      ctx.fill();

      ctx.restore();
    };

    if (poseName === 'diagonal_ramp') {
      drawPerson(615, 635, 1.05, -0.45, 0.35, '#2d6a9f');
    } else if (poseName === 'upper_bridge') {
      drawPerson(630, 415, 1.15, -0.35, 0.25, '#3b7a57');
    } else if (poseName === 'two_people_hands') {
      drawPerson(500, 595, -0.1, -0.5, -0.14, '#2d6a9f');
      drawPerson(760, 595, 0.1, 0.14, 0.5, '#7a4988');
      ctx.fillStyle = '#4e5894';
      ctx.fillRect(585, 392, 90, 10);
    } else {
      drawPerson(640, 600, 0, -0.35, 0.35, '#2d6a9f');
    }

    ctx.restore();
    return this.outputCanvas;
  }
}
