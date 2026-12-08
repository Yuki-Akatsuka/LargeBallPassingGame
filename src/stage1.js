/**
 * Stage 1 layout geometry, Matter.js static world construction, and stage rendering.
 * Matches the Stage 1 specification diagram:
 * - Orange big ball spawns top-center and drops straight down
 * - Left & right green sloped platforms with a wide gap in the center
 * - Wide green horizontal bottom floor
 * - White goal flag on the left end of the bottom floor
 */

import { STAGE_WIDTH, STAGE_HEIGHT, PHYSICS_CONFIG, COLORS } from './config.js';

export const STAGE1_GEOMETRY = Object.freeze({
  leftSlope: {
    x: 265,
    y: 245,
    width: 360,
    height: 72,
    angle: 0.50, // sloping down toward center-right
    cornerRadius: 18,
  },
  rightSlope: {
    x: 1015,
    y: 245,
    width: 360,
    height: 72,
    angle: -0.50, // sloping down toward center-left
    cornerRadius: 18,
  },
  bottomFloor: {
    x: 640,
    y: 678,
    width: 1180,
    height: 76,
    angle: 0,
    cornerRadius: 18,
  },
  // Bottom floor top surface = 678 - 38 = 640
  goalFlag: {
    poleX: 120,
    baseY: 640,
    poleWidth: 22,
    poleHeight: 192,
    pennantWidth: 132,
    pennantHeight: 102,
  },
});

/**
 * Build Stage 1 static terrain bodies and goal sensors for Matter.js.
 * @param {object} Matter
 * @returns {{ terrainBodies: Array, goalSensors: Array, ballSpawn: {x: number, y: number, radius: number} }}
 */
export function createStage1World(Matter) {
  const { leftSlope, rightSlope, bottomFloor, goalFlag } = STAGE1_GEOMETRY;

  const makePlatform = (cfg, label) =>
    Matter.Bodies.rectangle(cfg.x, cfg.y, cfg.width, cfg.height, {
      isStatic: true,
      angle: cfg.angle,
      chamfer: { radius: cfg.cornerRadius },
      friction: 0.04,
      frictionStatic: 0.08,
      restitution: 0.22,
      label,
    });

  const terrainBodies = [
    makePlatform(leftSlope, 'stage-left-slope'),
    makePlatform(rightSlope, 'stage-right-slope'),
    makePlatform(bottomFloor, 'stage-bottom-floor'),
  ];

  // Goal sensors: flagpole + triangular pennant (so touching any part of the white flag triggers instant clear)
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

  // Triangle vertices relative to its centroid for the pennant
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

  const goalSensors = [poleSensor, pennantSensor];

  return {
    terrainBodies,
    goalSensors,
    ballSpawn: {
      x: PHYSICS_CONFIG.ballSpawnX,
      y: PHYSICS_CONFIG.ballSpawnY,
      radius: PHYSICS_CONFIG.ballRadius,
    },
  };
}

/**
 * Draw the sky + subtle architectural grid backdrop matching the stage design.
 * @param {CanvasRenderingContext2D} ctx
 */
export function drawStageBackground(ctx) {
  const grad = ctx.createLinearGradient(0, 0, 0, STAGE_HEIGHT);
  grad.addColorStop(0, COLORS.skyTop);
  grad.addColorStop(1, COLORS.skyBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);

  // Subtle dotted/dashed grid lines for spatial pose reference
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

/**
 * Draw a rounded green platform matching Stage 1 visual style.
 */
function drawRoundedPlatform(ctx, cfg) {
  ctx.save();
  ctx.translate(cfg.x, cfg.y);
  ctx.rotate(cfg.angle);

  const hw = cfg.width / 2;
  const hh = cfg.height / 2;
  const r = cfg.cornerRadius;

  ctx.beginPath();
  ctx.roundRect(-hw, -hh, cfg.width, cfg.height, r);

  const grad = ctx.createLinearGradient(0, -hh, 0, hh);
  grad.addColorStop(0, COLORS.terrainFill);
  grad.addColorStop(1, COLORS.terrainFillDark);
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.lineWidth = 3;
  ctx.strokeStyle = COLORS.terrainStroke;
  ctx.stroke();

  // Subtle top rim highlight
  ctx.beginPath();
  ctx.roundRect(-hw + 8, -hh + 4, cfg.width - 16, 10, 5);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
  ctx.fill();

  ctx.restore();
}

/**
 * Draw the white goal flag on the bottom-left floor.
 * @param {CanvasRenderingContext2D} ctx
 * @param {boolean} isReached
 */
export function drawGoalFlag(ctx, isReached = false) {
  const { poleX, baseY, poleWidth, poleHeight, pennantWidth, pennantHeight } = STAGE1_GEOMETRY.goalFlag;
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

  // Flagpole
  ctx.fillStyle = COLORS.flagPole;
  ctx.strokeStyle = COLORS.flagStroke;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.rect(leftX, topY, poleWidth, poleHeight);
  ctx.fill();
  ctx.stroke();

  // Triangular white flag
  ctx.beginPath();
  ctx.moveTo(rightX, topY);
  ctx.lineTo(rightX + pennantWidth, topY + pennantHeight / 2);
  ctx.lineTo(rightX, topY + pennantHeight);
  ctx.closePath();
  ctx.fillStyle = isReached ? '#fff8cc' : COLORS.flagCloth;
  ctx.fill();
  ctx.stroke();

  // "GOAL" label inside/near the flag for instant legibility
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#23303d';
  ctx.font = 'bold 20px system-ui, sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText('GOAL', rightX + 14, topY + pennantHeight / 2 + 1);

  ctx.restore();
}

/**
 * Erase Stage 1 static terrain regions (with a small safety margin) from a captured
 * silhouette canvas so player blocks never spawn overlapping the green platforms.
 * @param {HTMLCanvasElement} canvas
 * @param {number} [marginPx=4]
 */
export function eraseStageTerrainFromCanvas(canvas, marginPx = 4) {
  const ctx = canvas.getContext('2d');
  const platforms = [
    STAGE1_GEOMETRY.leftSlope,
    STAGE1_GEOMETRY.rightSlope,
    STAGE1_GEOMETRY.bottomFloor,
  ];

  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000000';
  for (const cfg of platforms) {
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

/**
 * Draw all Stage 1 static terrain elements + waiting ball indicator (before ball drops).
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} options
 */
export function drawStageTerrain(ctx, { showWaitingBall = true, goalReached = false } = {}) {
  drawRoundedPlatform(ctx, STAGE1_GEOMETRY.leftSlope);
  drawRoundedPlatform(ctx, STAGE1_GEOMETRY.rightSlope);
  drawRoundedPlatform(ctx, STAGE1_GEOMETRY.bottomFloor);
  drawGoalFlag(ctx, goalReached);

  if (showWaitingBall) {
    const x = PHYSICS_CONFIG.ballSpawnX;
    const y = PHYSICS_CONFIG.ballSpawnY;
    const r = PHYSICS_CONFIG.ballRadius;

    ctx.save();
    // Waiting ball preview at top-center (translucent with dashed ring + down arrow)
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(243, 152, 110, 0.35)';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.setLineDash([10, 8]);
    ctx.strokeStyle = 'rgba(212, 88, 38, 0.75)';
    ctx.stroke();

    // Small downward arrow showing drop path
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

/**
 * Draw the active rolling orange big ball (おおだま) with rotation shading and elastic squash-stretch.
 * @param {CanvasRenderingContext2D} ctx
 * @param {object} ballBody
 * @param {{ squash?: number, squashAngle?: number }} [deform]
 */
export function drawBigBall(ctx, ballBody, deform = {}) {
  if (!ballBody) return;
  const { x, y } = ballBody.position;
  const r = PHYSICS_CONFIG.ballRadius;
  const squash = deform.squash || 0;
  const squashAngle = deform.squashAngle || 0;

  ctx.save();
  ctx.translate(x, y);

  // Apply elastic squash along collision normal and volume-preserving stretch perpendicular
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

  // Subtle gym-ball seams so spinning/rolling is visually obvious
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.78, -0.4, 1.3);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.78, Math.PI - 0.4, Math.PI + 1.3);
  ctx.stroke();

  // Outer stroke
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = COLORS.ballStroke;
  ctx.stroke();

  ctx.restore();
}
