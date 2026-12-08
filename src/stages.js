/**
 * 5-Stage layout definitions, Matter.js static world construction, and rendering
 * based on ステージ案-RevA.pdf.
 */

import { STAGE_WIDTH, STAGE_HEIGHT, PHYSICS_CONFIG, COLORS } from './config.js';

export const TOTAL_STAGES = 5;
export const MAX_ATTEMPTS_PER_STAGE = 3;

export const STAGES = [
  // Stage 1: Left-center downward-right slope + full bottom floor + bottom-left goal
  {
    id: 1,
    ballSpawn: { x: 980, y: 106, radius: PHYSICS_CONFIG.ballRadius },
    platforms: [
      { x: 350, y: 310, width: 580, height: 62, angle: 0.34, cornerRadius: 14 },
      { x: 640, y: 688, width: 1280, height: 64, angle: 0, cornerRadius: 12 },
    ],
    goalFlag: { poleX: 80, baseY: 656, poleWidth: 20, poleHeight: 185, pennantWidth: 120, pennantHeight: 92 },
  },
  // Stage 2: Shorter center vertical wall + full bottom floor + bottom-left goal
  {
    id: 2,
    ballSpawn: { x: 980, y: 106, radius: PHYSICS_CONFIG.ballRadius },
    platforms: [
      { x: 611, y: 515, width: 59, height: 292, angle: 0, cornerRadius: 14 },
      { x: 640, y: 688, width: 1280, height: 64, angle: 0, cornerRadius: 12 },
    ],
    goalFlag: { poleX: 80, baseY: 656, poleWidth: 20, poleHeight: 185, pennantWidth: 120, pennantHeight: 92 },
  },
  // Stage 3: Left raised plateau + right low floor + center gap + plateau-left goal
  {
    id: 3,
    ballSpawn: { x: 980, y: 106, radius: PHYSICS_CONFIG.ballRadius },
    platforms: [
      { x: 230, y: 576, width: 460, height: 288, angle: 0, cornerRadius: 36 },
      { x: 1050, y: 688, width: 460, height: 64, angle: 0, cornerRadius: 12 },
    ],
    goalFlag: { poleX: 80, baseY: 432, poleWidth: 20, poleHeight: 185, pennantWidth: 120, pennantHeight: 92 },
  },
  // Stage 4: Lowered left floating platform + lower-right right-triangle ramp (sloping down-right) + goal
  {
    id: 4,
    ballSpawn: { x: 980, y: 106, radius: PHYSICS_CONFIG.ballRadius },
    platforms: [
      { x: 140, y: 400, width: 198, height: 59, angle: 0, cornerRadius: 12 },
      {
        type: 'triangle',
        vertices: [
          { x: 515, y: 452 },
          { x: 1280, y: 720 },
          { x: 515, y: 720 },
        ],
      },
    ],
    goalFlag: { poleX: 78, baseY: 371, poleWidth: 20, poleHeight: 185, pennantWidth: 120, pennantHeight: 92 },
  },
  // Stage 5: Left shelf (with goal, moves vertically 1/3 of screen = 240px, 3s one-way) + right angled kicker + bottom-center floor
  {
    id: 5,
    ballSpawn: { x: 980, y: 106, radius: PHYSICS_CONFIG.ballRadius },
    movingGoal: { platformIndex: 0, amplitudeY: 120, oneWayMs: 3000 },
    platforms: [
      { x: 72, y: 402, width: 143, height: 59, angle: 0, cornerRadius: 12 },
      { x: 1012, y: 422, width: 146, height: 59, angle: -0.496, cornerRadius: 12 },
      { x: 538, y: 690, width: 607, height: 59, angle: 0, cornerRadius: 12 },
    ],
    goalFlag: { poleX: 65, baseY: 373, poleWidth: 20, poleHeight: 185, pennantWidth: 120, pennantHeight: 92 },
  },
];

export function getStageConfig(stageNumber) {
  const idx = Math.max(0, Math.min(STAGES.length - 1, (stageNumber || 1) - 1));
  return STAGES[idx];
}

/**
 * Build Matter.js static terrain bodies and goal sensors for the given stage (1..5).
 */
export function createStageWorld(Matter, stageNumber = 1) {
  const stage = getStageConfig(stageNumber);

  const terrainBodies = stage.platforms.map((cfg, i) => {
    if (cfg.type === 'triangle') {
      const cx = (cfg.vertices[0].x + cfg.vertices[1].x + cfg.vertices[2].x) / 3;
      const cy = (cfg.vertices[0].y + cfg.vertices[1].y + cfg.vertices[2].y) / 3;
      return Matter.Bodies.fromVertices(cx, cy, [cfg.vertices], {
        isStatic: true,
        friction: 0.04,
        frictionStatic: 0.08,
        restitution: 0.25,
        label: `stage-${stage.id}-platform-${i}`,
      });
    }
    return Matter.Bodies.rectangle(cfg.x, cfg.y, cfg.width, cfg.height, {
      isStatic: true,
      angle: cfg.angle,
      chamfer: { radius: cfg.cornerRadius },
      friction: 0.04,
      frictionStatic: 0.08,
      restitution: 0.25,
      label: `stage-${stage.id}-platform-${i}`,
    });
  });

  const { goalFlag } = stage;
  const poleTopY = goalFlag.baseY - goalFlag.poleHeight;
  const poleSensor = Matter.Bodies.rectangle(
    goalFlag.poleX,
    goalFlag.baseY - goalFlag.poleHeight / 2,
    goalFlag.poleWidth + 8,
    goalFlag.poleHeight,
    {
      isStatic: true,
      isSensor: true,
      label: 'goal-flag',
    }
  );

  const triVerts = [
    { x: goalFlag.poleX + goalFlag.poleWidth / 2, y: poleTopY },
    { x: goalFlag.poleX + goalFlag.poleWidth / 2 + goalFlag.pennantWidth, y: poleTopY + goalFlag.pennantHeight / 2 },
    { x: goalFlag.poleX + goalFlag.poleWidth / 2, y: poleTopY + goalFlag.pennantHeight },
  ];
  const triCx = (triVerts[0].x + triVerts[1].x + triVerts[2].x) / 3;
  const triCy = (triVerts[0].y + triVerts[1].y + triVerts[2].y) / 3;
  const pennantSensor = Matter.Bodies.fromVertices(triCx, triCy, [triVerts], {
    isStatic: true,
    isSensor: true,
    label: 'goal-flag',
  });

  return {
    terrainBodies,
    goalSensors: [poleSensor, pennantSensor],
    goalBasePositions: [
      { x: poleSensor.position.x, y: poleSensor.position.y },
      { x: pennantSensor.position.x, y: pennantSensor.position.y },
    ],
    movingGoal: stage.movingGoal ? { ...stage.movingGoal } : null,
    platformBasePositions: stage.platforms.map((p) => ({ x: p.x, y: p.y })),
    ballSpawn: { ...stage.ballSpawn },
  };
}

/**
 * Erase the current stage's static terrain regions from a captured silhouette canvas
 * so player blocks never spawn overlapping green platforms.
 */
export function eraseStageTerrainFromCanvas(canvas, stageNumber = 1, marginPx = 4) {
  const stage = getStageConfig(stageNumber);
  const ctx = canvas.getContext('2d');

  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000000';
  for (const cfg of stage.platforms) {
    if (cfg.type === 'triangle') {
      ctx.beginPath();
      ctx.moveTo(cfg.vertices[0].x, cfg.vertices[0].y);
      ctx.lineTo(cfg.vertices[1].x, cfg.vertices[1].y);
      ctx.lineTo(cfg.vertices[2].x, cfg.vertices[2].y);
      ctx.closePath();
      ctx.lineWidth = marginPx * 2;
      ctx.strokeStyle = '#000000';
      ctx.fill();
      ctx.stroke();
      continue;
    }
    ctx.save();
    ctx.translate(cfg.x, cfg.y);
    ctx.rotate(cfg.angle);
    const w = cfg.width + marginPx * 2;
    const h = cfg.height + marginPx * 2;
    ctx.beginPath();
    ctx.roundRect(-w / 2, -h / 2, w, h, cfg.cornerRadius + marginPx);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

export function drawStageBackground(ctx) {
  const grad = ctx.createLinearGradient(0, 0, 0, STAGE_HEIGHT);
  grad.addColorStop(0, COLORS.skyTop);
  grad.addColorStop(1, COLORS.skyBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);

  ctx.save();
  ctx.strokeStyle = COLORS.gridLine;
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 6]);
  const step = 80;
  ctx.beginPath();
  for (let x = step; x < STAGE_WIDTH; x += step) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, STAGE_HEIGHT);
  }
  for (let y = step; y < STAGE_HEIGHT; y += step) {
    ctx.moveTo(0, y);
    ctx.lineTo(STAGE_WIDTH, y);
  }
  ctx.stroke();
  ctx.restore();
}

function drawRoundedPlatform(ctx, cfg) {
  if (cfg.type === 'triangle') {
    const [v0, v1, v2] = cfg.vertices;
    const minY = Math.min(v0.y, v1.y, v2.y);
    const maxY = Math.max(v0.y, v1.y, v2.y);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(v0.x, v0.y);
    ctx.lineTo(v1.x, v1.y);
    ctx.lineTo(v2.x, v2.y);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, minY, 0, maxY);
    grad.addColorStop(0, COLORS.terrainFill);
    grad.addColorStop(1, COLORS.terrainFillDark);
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = COLORS.terrainStroke;
    ctx.stroke();
    ctx.restore();
    return;
  }

  ctx.save();
  ctx.translate(cfg.x, cfg.y);
  ctx.rotate(cfg.angle);

  const hw = cfg.width / 2;
  const hh = cfg.height / 2;

  ctx.beginPath();
  ctx.roundRect(-hw, -hh, cfg.width, cfg.height, cfg.cornerRadius);

  const grad = ctx.createLinearGradient(0, -hh, 0, hh);
  grad.addColorStop(0, COLORS.terrainFill);
  grad.addColorStop(1, COLORS.terrainFillDark);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.lineWidth = 3;
  ctx.strokeStyle = COLORS.terrainStroke;
  ctx.stroke();

  ctx.beginPath();
  ctx.roundRect(-hw + 8, -hh + 4, Math.max(8, cfg.width - 16), 10, 5);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.fill();

  ctx.restore();
}

export function drawGoalFlag(ctx, goalFlag, isReached = false) {
  const { poleX, baseY, poleWidth, poleHeight, pennantWidth, pennantHeight } = goalFlag;
  const topY = baseY - poleHeight;
  const leftX = poleX - poleWidth / 2;
  const rightX = poleX + poleWidth / 2;

  ctx.save();
  if (isReached) {
    ctx.shadowColor = 'rgba(255, 215, 0, 0.9)';
    ctx.shadowBlur = 24;
  } else {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.14)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 3;
  }

  ctx.fillStyle = COLORS.flagPole;
  ctx.strokeStyle = COLORS.flagStroke;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.rect(leftX, topY, poleWidth, poleHeight);
  ctx.fill();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(rightX, topY);
  ctx.lineTo(rightX + pennantWidth, topY + pennantHeight / 2);
  ctx.lineTo(rightX, topY + pennantHeight);
  ctx.closePath();
  ctx.fillStyle = isReached ? '#fff8cc' : COLORS.flagCloth;
  ctx.fill();
  ctx.stroke();

  ctx.shadowBlur = 0;
  ctx.fillStyle = '#23303d';
  ctx.font = 'bold 18px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('GOAL', rightX + 12, topY + pennantHeight / 2 + 1);

  ctx.restore();
}

export function drawStageTerrain(
  ctx,
  stageNumber = 1,
  { showWaitingBall = true, goalReached = false, goalOffsetY = 0 } = {}
) {
  const stage = getStageConfig(stageNumber);
  const movingIdx = stage.movingGoal ? stage.movingGoal.platformIndex : -1;
  stage.platforms.forEach((cfg, idx) => {
    if (idx === movingIdx && goalOffsetY !== 0) {
      drawRoundedPlatform(ctx, { ...cfg, y: cfg.y + goalOffsetY });
    } else {
      drawRoundedPlatform(ctx, cfg);
    }
  });
  const flagCfg =
    goalOffsetY !== 0 ? { ...stage.goalFlag, baseY: stage.goalFlag.baseY + goalOffsetY } : stage.goalFlag;
  drawGoalFlag(ctx, flagCfg, goalReached);

  if (showWaitingBall) {
    const { x, y, radius: r } = stage.ballSpawn;

    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(243, 152, 110, 0.35)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.setLineDash([10, 8]);
    ctx.strokeStyle = 'rgba(212, 88, 38, 0.75)';
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(212, 88, 38, 0.65)';
    ctx.beginPath();
    ctx.moveTo(x - 14, y + r + 10);
    ctx.lineTo(x + 14, y + r + 10);
    ctx.lineTo(x, y + r + 28);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
}

export function drawBigBall(ctx, ballBody, deform = {}) {
  if (!ballBody) return;
  const { x, y } = ballBody.position;
  const r = PHYSICS_CONFIG.ballRadius;
  const squash = deform.squash || 0;
  const squashAngle = deform.squashAngle || 0;

  ctx.save();
  ctx.translate(x, y);

  if (Math.abs(squash) > 0.002) {
    ctx.rotate(squashAngle);
    const scaleX = Math.max(0.68, 1 - squash);
    const scaleY = Math.min(1.32, 1 + squash * 0.85);
    ctx.scale(scaleX, scaleY);
    ctx.rotate(-squashAngle);
  }

  ctx.rotate(ballBody.angle);

  const grad = ctx.createRadialGradient(-r * 0.3, -r * 0.3, r * 0.15, 0, 0, r);
  grad.addColorStop(0, COLORS.ballHighlight);
  grad.addColorStop(0.55, COLORS.ballFill);
  grad.addColorStop(1, COLORS.ballShadow);

  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.78, -0.4, 1.3);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.78, Math.PI - 0.4, Math.PI + 1.3);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = COLORS.ballStroke;
  ctx.stroke();

  ctx.restore();
}
