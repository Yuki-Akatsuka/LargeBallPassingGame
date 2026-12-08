/**
 * Stage dimensions, physics tuning, and default settings for Oodama Okuri (Smartphone Prototype).
 */

export const STAGE_WIDTH = 1280;
export const STAGE_HEIGHT = 720;

export const PHASES = Object.freeze({
  READY: 'READY', // Waiting on title screen
  STAGE_INTRO: 'STAGE_INTRO', // 1s: show stage without person
  THINK_PROMPT: 'THINK_PROMPT', // 1s: "人ブロックの配置を考えて！"
  POSE_PREVIEW: 'POSE_PREVIEW', // 3s: project person onto stage
  COUNTDOWN_PROMPT: 'COUNTDOWN_PROMPT', // 1s: "撮影までのカウントダウンスタート"
  COUNTDOWN: 'COUNTDOWN', // 5s: top-right countdown
  CAPTURING: 'CAPTURING',
  BLOCK_FALLING: 'BLOCK_FALLING',
  BALL_ROLLING: 'BALL_ROLLING',
  RESULT: 'RESULT',
});

export const PREVIEW_MODELS = Object.freeze({
  MULTICLASS: 'multiclass',
  FAST: 'fast',
});

export const CAPTURE_MODELS = Object.freeze({
  BIREFNET: 'birefnet',
  MODNET: 'modnet',
  PREVIEW: 'preview',
});

export const RESULT_TYPES = Object.freeze({
  NONE: 'NONE',
  CLEAR: 'CLEAR',
  FAIL: 'FAIL',
});

export const POST_CAPTURE_ORIENTATION = Object.freeze({
  KEEP_PREVIEW: 'keep_preview',
  UNMIRROR: 'unmirror',
});

export const DEFAULT_SETTINGS = Object.freeze({
  facingMode: 'user', // 'user' | 'environment'
  mirrorPreview: true,
  postCaptureOrientation: POST_CAPTURE_ORIENTATION.KEEP_PREVIEW,
  countdownSeconds: 5,
  previewModel: PREVIEW_MODELS.MULTICLASS,
  captureModel: CAPTURE_MODELS.PREVIEW,
  smoothPreview: true,
  segmentationThreshold: 0.50,
  bridgeSplitPx: 18, // Bridges narrower than ~18px between large regions split into separate bodies
  invertMask: false,
  debugMode: false,
});

export const PHYSICS_CONFIG = Object.freeze({
  fixedDtMs: 1000 / 60,
  gravityY: 1.15,
  positionIterations: 8,
  velocityIterations: 6,

  // Grid resolution for silhouette -> physics conversion
  gridCellSize: 8, // 1280 / 8 = 160, 720 / 8 = 90
  minComponentCells: 14, // Ignore tiny noise specks
  minSplitCoreCells: 16, // Minimum core size required to treat a region as an independent split target

  // Player block properties
  blockFriction: 0.015,
  blockFrictionStatic: 0.02,
  blockRestitution: 0.1,
  blockDensity: 0.0025,
  blockFrictionAir: 0.015,

  // Stability detection (BLOCK_FALLING -> Static)
  minFallDurationMs: 450,
  settleLinearSpeed: 0.45,
  settleAngularSpeed: 0.025,
  settleHoldMs: 500,
  maxFallDurationMs: 4500,

  // Big orange ball (おおだま - elastic rubber gym ball)
  ballRadius: 72,
  ballSpawnX: 980,
  ballSpawnY: 106,
  ballRestitution: 0.58,
  ballFriction: 0.015,
  ballFrictionStatic: 0.02,
  ballFrictionAir: 0.0015,
  ballDensity: 0.0045,

  // Ball fail detection
  ballMinRollMs: 900,
  ballStopSpeed: 0.32,
  ballStopHoldMs: 1600,
  ballMaxRollMs: 14000,
});

export const COLORS = Object.freeze({
  skyTop: '#eef8ff',
  skyBottom: '#d9eefc',
  gridLine: 'rgba(120, 155, 185, 0.22)',
  terrainFill: '#8ac979',
  terrainFillDark: '#6eb35c',
  terrainStroke: '#4c923d',
  ballFill: '#f3986e',
  ballHighlight: '#f9bda0',
  ballShadow: '#df6c3d',
  ballStroke: '#d45826',
  flagPole: '#ffffff',
  flagCloth: '#ffffff',
  flagStroke: '#23303d',
  silhouetteOutline: 'rgba(255, 255, 255, 0.85)',
  silhouetteLockedGlow: 'rgba(46, 204, 113, 0.55)',
});

/**
 * Reference metadata for future multi-stage / 3-min rule expansion (Section 3.1.5 & Section 6).
 */
export const FUTURE_SERIES_SPEC = Object.freeze({
  totalStages: 5,
  totalTimeLimitSec: 180,
  maxAttemptsPerStage: 3,
});
