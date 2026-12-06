/**
 * Web Worker for high-precision client-side foreground matting using Transformers.js:
 * - BiRefNet-lite (wonfy/BiRefNet_lite-ONNX-webgpu)
 * - MODNet (Xenova/modnet)
 */

const TRANSFORMERS_CDN = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/+esm';
const BIREFNET_REPO = 'wonfy/BiRefNet_lite-ONNX-webgpu';
const MODNET_REPO = 'Xenova/modnet';

let tfModule = null;
const loadedModels = new Map();
const loadingPromises = new Map();

async function getTransformers() {
  if (!tfModule) {
    tfModule = await import(TRANSFORMERS_CDN);
  }
  return tfModule;
}

async function detectDevice() {
  try {
    if (typeof navigator !== 'undefined' && navigator.gpu) {
      const adapter = await navigator.gpu.requestAdapter();
      if (adapter) return 'webgpu';
    }
  } catch {
    // Fallback to wasm
  }
  return 'wasm';
}

function reportProgress(modelKey, info) {
  if (info?.status === 'progress' && typeof info.progress === 'number') {
    self.postMessage({
      type: 'progress',
      modelKey,
      progress: Math.round(info.progress),
      file: info.file || '',
    });
  }
}

async function ensureModel(modelKey) {
  if (loadedModels.has(modelKey)) {
    return loadedModels.get(modelKey);
  }
  if (loadingPromises.has(modelKey)) {
    return loadingPromises.get(modelKey);
  }

  const promise = (async () => {
    const tf = await getTransformers();
    const device = await detectDevice();

    if (modelKey === 'birefnet') {
      const { AutoModel, AutoProcessor } = tf;
      const progress_callback = (info) => reportProgress('birefnet', info);

      const model = await AutoModel.from_pretrained(BIREFNET_REPO, {
        device,
        dtype: 'fp32',
        model_file_name: device === 'webgpu' ? 'model_fp16' : 'model',
        progress_callback,
      });
      const processor = await AutoProcessor.from_pretrained(BIREFNET_REPO);
      const entry = { kind: 'birefnet', device, model, processor };
      loadedModels.set('birefnet', entry);
      return entry;
    }

    if (modelKey === 'modnet') {
      const { pipeline, RawImage } = tf;
      const progress_callback = (info) => reportProgress('modnet', info);

      let activeDevice = device;
      let segmenter = null;
      try {
        segmenter = await pipeline('background-removal', MODNET_REPO, {
          device: activeDevice,
          dtype: activeDevice === 'webgpu' ? 'fp32' : 'q8',
          progress_callback,
        });
      } catch (gpuErr) {
        if (activeDevice === 'webgpu') {
          console.warn('MODNet WebGPU failed, falling back to WASM:', gpuErr);
          activeDevice = 'wasm';
          segmenter = await pipeline('background-removal', MODNET_REPO, {
            device: 'wasm',
            dtype: 'q8',
            progress_callback,
          });
        } else {
          throw gpuErr;
        }
      }

      // Pre-compile shaders in background so first capture is fast (< 1s)
      try {
        const dummy = new RawImage(new Uint8ClampedArray(64 * 64 * 4), 64, 64, 4);
        await segmenter(dummy);
      } catch {
        // Ignore warmup error
      }
      const entry = { kind: 'modnet', device: activeDevice, segmenter };
      loadedModels.set('modnet', entry);
      return entry;
    }

    throw new Error(`Unsupported modelKey: ${modelKey}`);
  })();

  loadingPromises.set(modelKey, promise);
  try {
    return await promise;
  } finally {
    loadingPromises.delete(modelKey);
  }
}

self.onmessage = async (event) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'preload') {
    try {
      const entry = await ensureModel(msg.modelKey);
      self.postMessage({ type: 'ready', modelKey: msg.modelKey, device: entry.device });
    } catch (err) {
      self.postMessage({
        type: 'error',
        modelKey: msg.modelKey,
        error: err?.message || String(err),
      });
    }
    return;
  }

  if (msg.type === 'segment') {
    const { id, modelKey, width, height, rgbaBuffer } = msg;
    try {
      const tf = await getTransformers();
      const entry = await ensureModel(modelKey);
      const rawImage = new tf.RawImage(new Uint8ClampedArray(rgbaBuffer), width, height, 4);

      const t0 = performance.now();
      let maskWidth = 0;
      let maskHeight = 0;
      let alphaBytes = null;

      if (entry.kind === 'birefnet') {
        const { pixel_values } = await entry.processor(rawImage);
        const { output_image } = await entry.model({ input_image: pixel_values });
        const dims = output_image.dims; // [1, 1, H, W]
        maskHeight = dims[2];
        maskWidth = dims[3];
        const logits = output_image.data;
        alphaBytes = new Uint8ClampedArray(maskWidth * maskHeight);
        for (let i = 0; i < alphaBytes.length; i++) {
          const prob = 1 / (1 + Math.exp(-logits[i]));
          alphaBytes[i] = Math.max(0, Math.min(255, Math.round(prob * 255)));
        }
      } else if (entry.kind === 'modnet') {
        const res = await entry.segmenter(rawImage);
        const outImg = Array.isArray(res) ? res[0] : res;
        maskWidth = outImg.width;
        maskHeight = outImg.height;
        const src = outImg.data;
        const channels = outImg.channels || 4;
        alphaBytes = new Uint8ClampedArray(maskWidth * maskHeight);
        if (channels === 1) {
          alphaBytes.set(src);
        } else {
          for (let i = 0; i < alphaBytes.length; i++) {
            alphaBytes[i] = src[i * channels + (channels - 1)];
          }
        }
      }

      const elapsedMs = Math.round(performance.now() - t0);
      self.postMessage(
        {
          type: 'segmented',
          id,
          modelKey,
          device: entry.device,
          elapsedMs,
          maskWidth,
          maskHeight,
          alphaBuffer: alphaBytes.buffer,
        },
        [alphaBytes.buffer]
      );
    } catch (err) {
      self.postMessage({
        type: 'segment_error',
        id,
        modelKey,
        error: err?.message || String(err),
      });
    }
  }
};
