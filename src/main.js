/**
 * Entry point: wires DOM controls, settings persistence, MediaPipe segmentation,
 * and OodamaGame lifecycle.
 */

import { DEFAULT_SETTINGS, PHASES, RESULT_TYPES, CAPTURE_MODELS } from './config.js';
import { PersonSegmenter } from './segmentation.js';
import { OodamaGame } from './game.js';

const STORAGE_KEY = 'oodama_okuri_proto_settings_v1';

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(settings) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota errors
  }
}

const el = {
  canvas: document.getElementById('gameCanvas'),
  stagePill: document.getElementById('stagePill'),
  statusDot: document.getElementById('statusDot'),
  statusText: document.getElementById('statusText'),
  debugToggleBtn: document.getElementById('debugToggleBtn'),
  settingsOpenBtn: document.getElementById('settingsOpenBtn'),
  settingsBackdrop: document.getElementById('settingsBackdrop'),
  settingsCloseBtn: document.getElementById('settingsCloseBtn'),

  cameraAlertBanner: document.getElementById('cameraAlertBanner'),
  cameraAlertMessage: document.getElementById('cameraAlertMessage'),
  retryCameraBtn: document.getElementById('retryCameraBtn'),
  enableVirtualBtn: document.getElementById('enableVirtualBtn'),

  virtualBar: document.getElementById('virtualBar'),
  virtualPoseSelect: document.getElementById('virtualPoseSelect'),
  exitVirtualBtn: document.getElementById('exitVirtualBtn'),

  countdownOverlay: document.getElementById('countdownOverlay'),
  countdownNumber: document.getElementById('countdownNumber'),
  telopOverlay: document.getElementById('telopOverlay'),
  telopText: document.getElementById('telopText'),
  capturingOverlay: document.getElementById('capturingOverlay'),
  capturingText: document.getElementById('capturingText'),
  startBtn: document.getElementById('startBtn'),
  startBtnSub: document.getElementById('startBtnSub'),
  quickResetBtn: document.getElementById('quickResetBtn'),

  resultOverlay: document.getElementById('resultOverlay'),
  resultCard: document.getElementById('resultCard'),
  resultBadge: document.getElementById('resultBadge'),
  resultTitle: document.getElementById('resultTitle'),
  resultMessage: document.getElementById('resultMessage'),
  retryBtn: document.getElementById('retryBtn'),

  facingUserBtn: document.getElementById('facingUserBtn'),
  facingEnvBtn: document.getElementById('facingEnvBtn'),
  mirrorPreviewInput: document.getElementById('mirrorPreviewInput'),
  postCaptureSelect: document.getElementById('postCaptureSelect'),
  previewModelSelect: document.getElementById('previewModelSelect'),
  smoothPreviewInput: document.getElementById('smoothPreviewInput'),
  captureModelSelect: document.getElementById('captureModelSelect'),
  captureModelStatusBadge: document.getElementById('captureModelStatusBadge'),
  countdownSlider: document.getElementById('countdownSlider'),
  countdownVal: document.getElementById('countdownVal'),
  segThresholdSlider: document.getElementById('segThresholdSlider'),
  segThresholdVal: document.getElementById('segThresholdVal'),
  bridgeSplitSlider: document.getElementById('bridgeSplitSlider'),
  bridgeSplitVal: document.getElementById('bridgeSplitVal'),
  invertMaskInput: document.getElementById('invertMaskInput'),
  debugModeInput: document.getElementById('debugModeInput'),
  virtualModeInput: document.getElementById('virtualModeInput'),

  portraitHint: document.getElementById('portraitHint'),
  dismissPortraitBtn: document.getElementById('dismissPortraitBtn'),
  titleOverlay: document.getElementById('titleOverlay'),
  enterStageBtn: document.getElementById('enterStageBtn'),
};

const settings = loadSettings();
const segmenter = new PersonSegmenter();

let lastDisplayedSecond = null;

const game = new OodamaGame(el.canvas, segmenter, {
  onCountdownTick(sec) {
    if (sec !== lastDisplayedSecond && sec > 0) {
      lastDisplayedSecond = sec;
      el.countdownNumber.textContent = String(sec);
      // Re-trigger pop animation cleanly
      el.countdownNumber.style.animation = 'none';
      void el.countdownNumber.offsetWidth;
      el.countdownNumber.style.animation = '';
    }
  },
  onCaptureProgress(msg) {
    el.capturingText.textContent = msg;
  },
  onPhaseChange(state) {
    syncPhaseUI(state);
  },
});

function syncCaptureModelStatusUI() {
  const modelKey = settings.captureModel;
  const badge = el.captureModelStatusBadge;
  badge.classList.remove('ready', 'loading', 'error');

  if (modelKey === CAPTURE_MODELS.PREVIEW) {
    badge.textContent = '即時（プレビュー流用）';
    badge.classList.add('ready');
    return;
  }

  const st = segmenter.bgModelStatus[modelKey];
  if (!st || st.state === 'idle') {
    badge.textContent = '未読込（撮影時に読込）';
  } else if (st.state === 'loading') {
    badge.textContent = `読込中 ${st.progress}%`;
    badge.classList.add('loading');
  } else if (st.state === 'ready') {
    badge.textContent = `準備完了 (${st.device || 'webgpu'})`;
    badge.classList.add('ready');
  } else if (st.state === 'error') {
    const shortErr = st.error ? `: ${String(st.error).slice(0, 36)}` : '';
    badge.textContent = `読込失敗（タップで再試行）${shortErr}`;
    badge.title = st.error || '';
    badge.classList.add('error');
  }
}

segmenter.onBgStatusChange = () => {
  syncCaptureModelStatusUI();
};

function syncSettingsUI() {
  el.facingUserBtn.classList.toggle('active', settings.facingMode === 'user');
  el.facingEnvBtn.classList.toggle('active', settings.facingMode === 'environment');
  el.mirrorPreviewInput.checked = Boolean(settings.mirrorPreview);
  el.postCaptureSelect.value = settings.postCaptureOrientation;

  el.previewModelSelect.value = settings.previewModel;
  el.smoothPreviewInput.checked = settings.smoothPreview !== false;
  el.captureModelSelect.value = settings.captureModel;
  syncCaptureModelStatusUI();

  el.countdownSlider.value = String(settings.countdownSeconds);
  el.countdownVal.textContent = String(settings.countdownSeconds);
  el.startBtnSub.textContent = `${settings.countdownSeconds}秒後にポーズ撮影`;

  el.segThresholdSlider.value = String(settings.segmentationThreshold);
  el.segThresholdVal.textContent = Number(settings.segmentationThreshold).toFixed(2);

  el.bridgeSplitSlider.value = String(settings.bridgeSplitPx);
  el.bridgeSplitVal.textContent = String(settings.bridgeSplitPx);

  el.invertMaskInput.checked = Boolean(settings.invertMask);
  el.debugModeInput.checked = Boolean(settings.debugMode);
  el.debugToggleBtn.setAttribute('aria-pressed', String(Boolean(settings.debugMode)));

  el.virtualModeInput.checked = segmenter.virtualMode;
  el.virtualBar.classList.toggle('hidden', !segmenter.virtualMode);
}

function syncPhaseUI({
  phase,
  result,
  failReason,
  currentStage = 1,
  totalStages = 5,
  attemptsLeft = 3,
}) {
  el.stagePill.textContent = `${currentStage}/${totalStages}`;
  el.countdownOverlay.classList.toggle('hidden', phase !== PHASES.COUNTDOWN);
  el.capturingOverlay.classList.toggle('hidden', phase !== PHASES.CAPTURING);
  el.startBtn.classList.add('hidden');

  const showTelop = phase === PHASES.THINK_PROMPT || phase === PHASES.COUNTDOWN_PROMPT;
  el.telopOverlay.classList.toggle('hidden', !showTelop);
  if (phase === PHASES.THINK_PROMPT) {
    el.telopText.textContent = '人ブロックの配置を考えて！';
  } else if (phase === PHASES.COUNTDOWN_PROMPT) {
    el.telopText.textContent = '撮影までのカウントダウンスタート';
  }

  el.quickResetBtn.classList.toggle(
    'hidden',
    phase !== PHASES.BLOCK_FALLING && phase !== PHASES.BALL_ROLLING
  );
  el.resultOverlay.classList.toggle('hidden', phase !== PHASES.RESULT);

  el.statusDot.classList.remove('ready', 'active');

  if (phase === PHASES.READY) {
    lastDisplayedSecond = null;
    el.statusDot.classList.add('ready');
  } else if (phase === PHASES.COUNTDOWN) {
    el.statusDot.classList.add('active');
  } else if (phase === PHASES.RESULT) {
    lastDisplayedSecond = null;
    const isClear = result === RESULT_TYPES.CLEAR;
    el.resultCard.classList.toggle('fail', !isClear);
    el.resultBadge.textContent = `STAGE ${currentStage}/${totalStages}`;

    if (isClear) {
      el.statusDot.classList.add('ready');
      if (currentStage >= totalStages) {
        el.resultTitle.textContent = '全ステージクリア！';
        el.resultMessage.textContent = 'おめでとう！全5ステージを突破した！';
        el.retryBtn.textContent = '最初からあそぶ';
      } else {
        el.resultTitle.textContent = 'クリア！';
        el.resultMessage.textContent = 'おおだまが白のゴール旗にとどいた！';
        el.retryBtn.textContent = 'つぎのステージへ';
      }
    } else if (attemptsLeft > 0) {
      el.resultTitle.textContent = 'しっぱい…';
      el.resultMessage.textContent = `${failReason || 'ゴールに届かなかった！'}（のこり ${attemptsLeft} 回）`;
      el.retryBtn.textContent = `もう一度（のこり ${attemptsLeft} 回）`;
    } else {
      el.resultTitle.textContent = 'ゲームオーバー';
      el.resultMessage.textContent = '3回失敗しました。ステージ1から再挑戦しよう！';
      el.retryBtn.textContent = '最初からやり直す';
    }
  }
}

async function connectCameraAndAI() {
  el.cameraAlertBanner.classList.add('hidden');

  const [camOk] = await Promise.all([
    segmenter.startCamera(settings.facingMode),
    segmenter.segmenterReady && segmenter.activePreviewModel === settings.previewModel
      ? Promise.resolve()
      : segmenter.initSegmenter(settings.previewModel, (msg) => {
          if (game.phase === PHASES.READY && segmenter.cameraReady) {
            el.statusText.textContent = msg;
          }
        }),
  ]);

  // Preload high-precision capture model after MediaPipe init settles to avoid GPU context contention
  if (camOk && !segmenter.virtualMode) {
    segmenter.preloadCaptureModel(settings.captureModel);
  }

  if (!camOk && !segmenter.virtualMode) {
    el.cameraAlertMessage.textContent =
      segmenter.cameraError || 'カメラを起動できませんでした。';
    el.cameraAlertBanner.classList.remove('hidden');
  } else if (segmenter.segmenterError && !segmenter.virtualMode) {
    el.cameraAlertMessage.textContent =
      `AIモデル読み込み警告: ${segmenter.segmenterError}`;
    el.cameraAlertBanner.classList.remove('hidden');
  }

  syncPhaseUI({
    phase: game.phase,
    result: game.result,
    failReason: game.failReason,
    attemptsCount: game.attemptsCount,
    blockCount: game.playerBlocks.length,
  });
}

function applySettingsChange() {
  saveSettings(settings);
  game.updateSettings(settings);
  syncSettingsUI();
}

// Event bindings
el.startBtn.addEventListener('click', () => {
  game.startCountdown();
});

el.retryBtn.addEventListener('click', () => {
  if (game.result === RESULT_TYPES.CLEAR) {
    game.nextStage();
  } else if (game.attemptsLeft > 0) {
    game.resetToReady();
  } else {
    game.startNewGame();
  }
});

el.quickResetBtn.addEventListener('click', () => {
  game.resetToReady();
});

el.debugToggleBtn.addEventListener('click', () => {
  settings.debugMode = !settings.debugMode;
  applySettingsChange();
});

el.settingsOpenBtn.addEventListener('click', () => {
  el.settingsBackdrop.classList.remove('hidden');
});

el.settingsCloseBtn.addEventListener('click', () => {
  el.settingsBackdrop.classList.add('hidden');
});

el.settingsBackdrop.addEventListener('click', (e) => {
  if (e.target === el.settingsBackdrop) {
    el.settingsBackdrop.classList.add('hidden');
  }
});

el.facingUserBtn.addEventListener('click', async () => {
  if (settings.facingMode === 'user') return;
  settings.facingMode = 'user';
  settings.mirrorPreview = true;
  applySettingsChange();
  if (!segmenter.virtualMode) await connectCameraAndAI();
});

el.facingEnvBtn.addEventListener('click', async () => {
  if (settings.facingMode === 'environment') return;
  settings.facingMode = 'environment';
  settings.mirrorPreview = false;
  applySettingsChange();
  if (!segmenter.virtualMode) await connectCameraAndAI();
});

el.mirrorPreviewInput.addEventListener('change', (e) => {
  settings.mirrorPreview = e.target.checked;
  applySettingsChange();
});

el.postCaptureSelect.addEventListener('change', (e) => {
  settings.postCaptureOrientation = e.target.value;
  applySettingsChange();
});

el.previewModelSelect.addEventListener('change', async (e) => {
  settings.previewModel = e.target.value;
  applySettingsChange();
  if (!segmenter.virtualMode) {
    await segmenter.initSegmenter(settings.previewModel, (msg) => {
      if (game.phase === PHASES.READY) el.statusText.textContent = msg;
    });
    syncPhaseUI({
      phase: game.phase,
      result: game.result,
      failReason: game.failReason,
      attemptsCount: game.attemptsCount,
      blockCount: game.playerBlocks.length,
    });
  }
});

el.smoothPreviewInput.addEventListener('change', (e) => {
  settings.smoothPreview = e.target.checked;
  applySettingsChange();
});

el.captureModelSelect.addEventListener('change', (e) => {
  settings.captureModel = e.target.value;
  applySettingsChange();
  if (!segmenter.virtualMode) {
    segmenter.preloadCaptureModel(settings.captureModel);
  }
});

el.captureModelStatusBadge.addEventListener('click', () => {
  const st = segmenter.bgModelStatus[settings.captureModel];
  if (st && st.state === 'error') {
    st.state = 'idle';
    segmenter.preloadCaptureModel(settings.captureModel);
  }
});

el.countdownSlider.addEventListener('input', (e) => {
  settings.countdownSeconds = Number(e.target.value);
  applySettingsChange();
});

el.segThresholdSlider.addEventListener('input', (e) => {
  settings.segmentationThreshold = Number(e.target.value);
  applySettingsChange();
});

el.bridgeSplitSlider.addEventListener('input', (e) => {
  settings.bridgeSplitPx = Number(e.target.value);
  applySettingsChange();
});

el.invertMaskInput.addEventListener('change', (e) => {
  settings.invertMask = e.target.checked;
  applySettingsChange();
});

el.debugModeInput.addEventListener('change', (e) => {
  settings.debugMode = e.target.checked;
  applySettingsChange();
});

function setVirtualMode(enabled) {
  segmenter.virtualMode = enabled;
  if (enabled) {
    el.cameraAlertBanner.classList.add('hidden');
  } else {
    connectCameraAndAI();
  }
  syncSettingsUI();
  syncPhaseUI({
    phase: game.phase,
    result: game.result,
    failReason: game.failReason,
    attemptsCount: game.attemptsCount,
    blockCount: game.playerBlocks.length,
  });
}

el.virtualModeInput.addEventListener('change', (e) => {
  setVirtualMode(e.target.checked);
});

el.enableVirtualBtn.addEventListener('click', () => {
  setVirtualMode(true);
});

el.exitVirtualBtn.addEventListener('click', () => {
  setVirtualMode(false);
});

el.virtualPoseSelect.addEventListener('change', (e) => {
  segmenter.virtualPose = e.target.value;
});

el.retryCameraBtn.addEventListener('click', () => {
  connectCameraAndAI();
});

el.dismissPortraitBtn.addEventListener('click', () => {
  el.portraitHint.classList.add('dismissed');
});

el.enterStageBtn.addEventListener('click', () => {
  el.titleOverlay.classList.add('hidden');
  game.startNewGame();
});

// Boot application
syncSettingsUI();
game.init(settings);
connectCameraAndAI();
