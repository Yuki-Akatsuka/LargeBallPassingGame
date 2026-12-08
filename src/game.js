/**
 * Core game state machine, Matter.js world loop, stability/clear/fail detection,
 * and stage + debug rendering.
 */

import Matter from 'https://cdn.jsdelivr.net/npm/matter-js@0.20.0/+esm';
import {
  STAGE_WIDTH,
  STAGE_HEIGHT,
  PHASES,
  RESULT_TYPES,
  PHYSICS_CONFIG,
  COLORS,
} from './config.js';
import {
  TOTAL_STAGES,
  MAX_ATTEMPTS_PER_STAGE,
  createStageWorld,
  eraseStageTerrainFromCanvas,
  drawStageBackground,
  drawStageTerrain,
  drawBigBall,
} from './stages.js';
import { createPlayerBlocksFromCanvas } from './silhouettePhysics.js';

const DEBUG_PALETTE = [
  'rgba(231, 76, 60, 0.45)',
  'rgba(52, 152, 219, 0.45)',
  'rgba(155, 89, 182, 0.45)',
  'rgba(241, 196, 15, 0.45)',
  'rgba(26, 188, 156, 0.45)',
  'rgba(230, 126, 34, 0.45)',
];

export class OodamaGame {
  constructor(canvas, segmenter, callbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.segmenter = segmenter;
    this.callbacks = callbacks;

    this.settings = null;
    this.phase = PHASES.READY;
    this.result = RESULT_TYPES.NONE;
    this.failReason = '';

    // Timed sequence state (wall-clock based)
    this.phaseEndTimeMs = 0;
    this.countdownRemainingMs = 0;
    this.countdownEndTimeMs = 0;
    this.shutterFlashAlpha = 0;

    // Physics world state
    this.engine = null;
    this.stageWorld = null;
    this.playerBlocks = [];
    this.ballBody = null;

    // Timing counters
    this.fallElapsedMs = 0;
    this.settleHoldMs = 0;
    this.rollElapsedMs = 0;
    this.ballStopHoldMs = 0;
    this.stageAnimMs = 0;
    this.goalOffsetY = 0;
    this.blocksLocked = false;
    this.lockFlashAlpha = 0;
    this.currentStage = 1;
    this.attemptsLeft = MAX_ATTEMPTS_PER_STAGE;
    this.attemptsCount = 0;

    // Elastic rubber ball squash-and-stretch state
    this.ballSquash = 0;
    this.ballSquashVel = 0;
    this.ballSquashAngle = 0;

    // Loop bookkeeping
    this.rafId = null;
    this.lastFrameTime = 0;
    this.physicsAccumulator = 0;
    this.livePreviewCanvas = null;
    this.frozenRawFrame = null;
    this.captureInfo = null;
  }

  init(settings) {
    this.settings = settings;
    this._setupWorld();
    this._setPhase(PHASES.READY);
    this._startLoop();
  }

  updateSettings(newSettings) {
    this.settings = newSettings;
  }

  _setupWorld() {
    if (this.engine) {
      Matter.Events.off(this.engine);
      Matter.World.clear(this.engine.world, false);
      Matter.Engine.clear(this.engine);
    }

    this.engine = Matter.Engine.create({
      positionIterations: PHYSICS_CONFIG.positionIterations,
      velocityIterations: PHYSICS_CONFIG.velocityIterations,
    });
    this.engine.gravity.y = PHYSICS_CONFIG.gravityY;

    this.stageWorld = createStageWorld(Matter, this.currentStage);
    Matter.Composite.add(this.engine.world, [
      ...this.stageWorld.terrainBodies,
      ...this.stageWorld.goalSensors,
    ]);

    this.playerBlocks = [];
    this.ballBody = null;
    this.blocksLocked = false;
    this.lockFlashAlpha = 0;
    this.fallElapsedMs = 0;
    this.settleHoldMs = 0;
    this.rollElapsedMs = 0;
    this.ballStopHoldMs = 0;
    this.stageAnimMs = 0;
    this.goalOffsetY = 0;
    this.result = RESULT_TYPES.NONE;
    this.failReason = '';
    this.frozenRawFrame = null;
    this.captureInfo = null;
    this.ballSquash = 0;
    this.ballSquashVel = 0;
    this.ballSquashAngle = 0;
    this.roundToken = (this.roundToken || 0) + 1;

    Matter.Events.on(this.engine, 'collisionStart', (event) => {
      if (this.phase !== PHASES.BALL_ROLLING) return;
      for (const pair of event.pairs) {
        const labels = [pair.bodyA.label, pair.bodyB.label];
        if (labels.includes('big-ball') && labels.includes('goal-flag')) {
          this._finishRound(RESULT_TYPES.CLEAR);
          return;
        }
        // Trigger elastic rubber squash impulse on ball impact
        if (labels.includes('big-ball') && this.ballBody) {
          const speed = this.ballBody.speed;
          if (speed > 1.2) {
            const normal = pair.collision?.normal;
            this.ballSquashAngle = normal ? Math.atan2(normal.y, normal.x) : Math.PI * 0.5;
            const impulse = Math.min(0.28, speed * 0.024);
            if (impulse > Math.abs(this.ballSquash)) {
              this.ballSquash = impulse;
              this.ballSquashVel = 0;
            }
          }
        }
      }
    });
  }

  _setPhase(phase) {
    this.phase = phase;
    this.callbacks.onPhaseChange?.({
      phase: this.phase,
      result: this.result,
      failReason: this.failReason,
      currentStage: this.currentStage,
      totalStages: TOTAL_STAGES,
      attemptsLeft: this.attemptsLeft,
      attemptsCount: this.attemptsCount,
      blockCount: this.playerBlocks.length,
      captureInfo: this.captureInfo,
    });
  }

  /**
   * Start a brand-new 5-stage run from Stage 1.
   */
  startNewGame() {
    this.currentStage = 1;
    this.attemptsLeft = MAX_ATTEMPTS_PER_STAGE;
    this.startAutoSequence();
  }

  /**
   * Advance to the next stage (after clearing current stage).
   */
  nextStage() {
    if (this.currentStage < TOTAL_STAGES) {
      this.currentStage += 1;
      this.attemptsLeft = MAX_ATTEMPTS_PER_STAGE;
    } else {
      this.currentStage = 1;
      this.attemptsLeft = MAX_ATTEMPTS_PER_STAGE;
    }
    this.startAutoSequence();
  }

  /**
   * Begin the automatic 5-step sequence:
   * 1s stage -> 1s think telop -> 3s pose preview -> 1s countdown telop -> 5s countdown.
   */
  startAutoSequence() {
    this._setupWorld();
    this.attemptsCount += 1;
    this.phaseEndTimeMs = performance.now() + 1000;
    this._setPhase(PHASES.STAGE_INTRO);
  }

  /**
   * Legacy alias for compatibility.
   */
  startCountdown() {
    this.startAutoSequence();
  }

  /**
   * Reset and immediately start the automatic sequence for retry.
   */
  resetToReady() {
    this.startAutoSequence();
  }

  async _captureAndSpawnBlocks() {
    const token = this.roundToken;
    this.shutterFlashAlpha = 0.85;
    this.frozenRawFrame = this.segmenter.captureSnapshot(this.settings);
    this._setPhase(PHASES.CAPTURING);

    const captureRes = await this.segmenter.captureHighPrecisionSnapshot(
      this.settings,
      (msg) => this.callbacks.onCaptureProgress?.(msg)
    );

    // If user reset during async BiRefNet/MODNet inference, abort cleanly
    if (token !== this.roundToken || this.phase !== PHASES.CAPTURING) return;

    this.captureInfo = {
      modelUsed: captureRes.modelUsed,
      elapsedMs: captureRes.elapsedMs,
      device: captureRes.device,
      fallbackReason: captureRes.fallbackReason,
    };
    this.frozenRawFrame = null;

    // Exclude any person pixels overlapping the green platforms so blocks never pop out
    eraseStageTerrainFromCanvas(captureRes.snapshotCanvas, this.currentStage);

    const blocks = createPlayerBlocksFromCanvas(Matter, captureRes.snapshotCanvas, {
      bridgeSplitPx: this.settings?.bridgeSplitPx ?? 18,
    });

    if (blocks.length === 0) {
      this.playerBlocks = [];
      this.blocksLocked = true;
      this._spawnBallAndRoll();
      return;
    }

    this.playerBlocks = blocks;
    Matter.Composite.add(
      this.engine.world,
      blocks.map((b) => b.body)
    );

    this.fallElapsedMs = 0;
    this.settleHoldMs = 0;
    this.blocksLocked = false;
    this._setPhase(PHASES.BLOCK_FALLING);
  }

  _lockPlayerBlocksAndDropBall() {
    // Remove any detached pieces that fell completely off-stage
    const surviving = [];
    for (const block of this.playerBlocks) {
      if (block.body.position.y > STAGE_HEIGHT + 240) {
        Matter.Composite.remove(this.engine.world, block.body);
      } else {
        Matter.Body.setVelocity(block.body, { x: 0, y: 0 });
        Matter.Body.setAngularVelocity(block.body, 0);
        Matter.Body.setStatic(block.body, true);
        surviving.push(block);
      }
    }
    this.playerBlocks = surviving;
    this.blocksLocked = true;
    this.lockFlashAlpha = 0.7;

    this._spawnBallAndRoll();
  }

  _spawnBallAndRoll() {
    const { x, y, radius } = this.stageWorld.ballSpawn;
    this.ballBody = Matter.Bodies.circle(x, y, radius, {
      restitution: PHYSICS_CONFIG.ballRestitution,
      friction: PHYSICS_CONFIG.ballFriction,
      frictionStatic: PHYSICS_CONFIG.ballFrictionStatic,
      frictionAir: PHYSICS_CONFIG.ballFrictionAir,
      density: PHYSICS_CONFIG.ballDensity,
      label: 'big-ball',
    });
    Matter.Composite.add(this.engine.world, this.ballBody);
    this.rollElapsedMs = 0;
    this.ballStopHoldMs = 0;
    this._setPhase(PHASES.BALL_ROLLING);
  }

  _finishRound(resultType, failReason = '') {
    if (this.phase === PHASES.RESULT) return;
    this.result = resultType;
    this.failReason = failReason;
    if (resultType === RESULT_TYPES.FAIL) {
      this.attemptsLeft = Math.max(0, this.attemptsLeft - 1);
    }
    this._setPhase(PHASES.RESULT);
  }

  _startLoop() {
    this.lastFrameTime = performance.now();
    const tick = (now) => {
      const dtMs = Math.min(50, Math.max(0, now - this.lastFrameTime));
      this.lastFrameTime = now;
      this._update(dtMs);
      this._render();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  destroy() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  _update(dtMs) {
    if (this.shutterFlashAlpha > 0) {
      this.shutterFlashAlpha = Math.max(0, this.shutterFlashAlpha - dtMs / 350);
    }
    if (this.lockFlashAlpha > 0) {
      this.lockFlashAlpha = Math.max(0, this.lockFlashAlpha - dtMs / 400);
    }

    // Damped spring recovery for rubber ball squash-and-stretch
    if (Math.abs(this.ballSquash) > 0.001 || Math.abs(this.ballSquashVel) > 0.001) {
      const dtSec = dtMs / 1000;
      const stiffness = 180;
      const damping = 14;
      const accel = -stiffness * this.ballSquash - damping * this.ballSquashVel;
      this.ballSquashVel += accel * dtSec;
      this.ballSquash += this.ballSquashVel * dtSec;
    } else {
      this.ballSquash = 0;
      this.ballSquashVel = 0;
    }

    if (this.phase !== PHASES.READY && this.phase !== PHASES.RESULT) {
      this.stageAnimMs += dtMs;
      if (this.stageWorld?.movingGoal) {
        const { platformIndex, amplitudeY, oneWayMs } = this.stageWorld.movingGoal;
        const phaseRad = (this.stageAnimMs / oneWayMs) * Math.PI;
        const prevOffsetY = this.goalOffsetY;
        this.goalOffsetY = Math.sin(phaseRad) * amplitudeY;
        const velY = (this.goalOffsetY - prevOffsetY) / Math.max(1, dtMs / 16.6667);

        const platBody = this.stageWorld.terrainBodies[platformIndex];
        const platBase = this.stageWorld.platformBasePositions[platformIndex];
        if (platBody && platBase) {
          Matter.Body.setPosition(platBody, { x: platBase.x, y: platBase.y + this.goalOffsetY });
          Matter.Body.setVelocity(platBody, { x: 0, y: velY });
        }
        this.stageWorld.goalSensors.forEach((sensor, i) => {
          const base = this.stageWorld.goalBasePositions[i];
          if (base) {
            Matter.Body.setPosition(sensor, { x: base.x, y: base.y + this.goalOffsetY });
          }
        });
      }
    }

    if (this.phase === PHASES.READY) {
      return;
    }

    if (this.phase === PHASES.STAGE_INTRO) {
      if (performance.now() >= this.phaseEndTimeMs) {
        this.phaseEndTimeMs = performance.now() + 1500;
        this._setPhase(PHASES.THINK_PROMPT);
      }
      return;
    }

    if (this.phase === PHASES.THINK_PROMPT) {
      if (performance.now() >= this.phaseEndTimeMs) {
        this.phaseEndTimeMs = performance.now() + 3000;
        this._setPhase(PHASES.POSE_PREVIEW);
      }
      return;
    }

    if (this.phase === PHASES.POSE_PREVIEW) {
      this.livePreviewCanvas = this.segmenter.updateLiveFrame(this.settings);
      if (performance.now() >= this.phaseEndTimeMs) {
        this.phaseEndTimeMs = performance.now() + 1500;
        this._setPhase(PHASES.COUNTDOWN_PROMPT);
      }
      return;
    }

    if (this.phase === PHASES.COUNTDOWN_PROMPT) {
      this.livePreviewCanvas = this.segmenter.updateLiveFrame(this.settings);
      if (performance.now() >= this.phaseEndTimeMs) {
        const durationMs = (this.settings?.countdownSeconds ?? 5) * 1000;
        this.countdownRemainingMs = durationMs;
        this.countdownEndTimeMs = performance.now() + durationMs;
        this._setPhase(PHASES.COUNTDOWN);
      }
      return;
    }

    if (this.phase === PHASES.COUNTDOWN) {
      this.livePreviewCanvas = this.segmenter.updateLiveFrame(this.settings);
      this.countdownRemainingMs = Math.max(0, this.countdownEndTimeMs - performance.now());
      this.callbacks.onCountdownTick?.(Math.max(0, Math.ceil(this.countdownRemainingMs / 1000)));
      if (this.countdownRemainingMs <= 0) {
        this._captureAndSpawnBlocks();
      }
      return;
    }

    // Fixed-timestep physics stepping for BLOCK_FALLING & BALL_ROLLING
    if (this.phase === PHASES.BLOCK_FALLING || this.phase === PHASES.BALL_ROLLING) {
      this.physicsAccumulator += dtMs;
      const step = PHYSICS_CONFIG.fixedDtMs;
      let steps = 0;
      while (this.physicsAccumulator >= step && steps < 4) {
        Matter.Engine.update(this.engine, step);
        this.physicsAccumulator -= step;
        steps++;
      }
    }

    if (this.phase === PHASES.BLOCK_FALLING) {
      this.fallElapsedMs += dtMs;

      // Check if all still-in-bounds player blocks have settled
      let allSettled = true;
      for (const block of this.playerBlocks) {
        if (block.body.position.y > STAGE_HEIGHT + 240) continue;
        const speed = block.body.speed;
        const angSpeed = Math.abs(block.body.angularSpeed);
        if (
          speed > PHYSICS_CONFIG.settleLinearSpeed ||
          angSpeed > PHYSICS_CONFIG.settleAngularSpeed
        ) {
          allSettled = false;
          break;
        }
      }

      if (this.fallElapsedMs >= PHYSICS_CONFIG.minFallDurationMs && allSettled) {
        this.settleHoldMs += dtMs;
      } else {
        this.settleHoldMs = 0;
      }

      if (
        this.settleHoldMs >= PHYSICS_CONFIG.settleHoldMs ||
        this.fallElapsedMs >= PHYSICS_CONFIG.maxFallDurationMs
      ) {
        this._lockPlayerBlocksAndDropBall();
      }
      return;
    }

    if (this.phase === PHASES.BALL_ROLLING && this.ballBody) {
      this.rollElapsedMs += dtMs;
      const { x, y } = this.ballBody.position;
      const r = PHYSICS_CONFIG.ballRadius;

      // Out of bounds check
      if (y - r > STAGE_HEIGHT + 40 || x + r < -40 || x - r > STAGE_WIDTH + 40) {
        this._finishRound(RESULT_TYPES.FAIL, 'おおだまが画面外に落ちた！');
        return;
      }

      // Stopped / stuck check (e.g. settled on floor center or rolled right)
      if (this.rollElapsedMs >= PHYSICS_CONFIG.ballMinRollMs) {
        if (this.ballBody.speed < PHYSICS_CONFIG.ballStopSpeed) {
          this.ballStopHoldMs += dtMs;
        } else {
          this.ballStopHoldMs = 0;
        }

        if (this.ballStopHoldMs >= PHYSICS_CONFIG.ballStopHoldMs) {
          this._finishRound(RESULT_TYPES.FAIL, 'おおだまが止まってしまった！');
          return;
        }
      }

      if (this.rollElapsedMs >= PHYSICS_CONFIG.ballMaxRollMs) {
        this._finishRound(RESULT_TYPES.FAIL, 'タイムオーバー！ゴールに届かなかった');
      }
    }
  }

  _render() {
    const ctx = this.ctx;
    drawStageBackground(ctx);

    // Layer 1: Player live silhouette, frozen shutter frame, OR captured physics blocks
    if (
      this.phase === PHASES.POSE_PREVIEW ||
      this.phase === PHASES.COUNTDOWN_PROMPT ||
      this.phase === PHASES.COUNTDOWN
    ) {
      if (this.livePreviewCanvas) {
        ctx.save();
        ctx.shadowColor = COLORS.silhouetteOutline;
        ctx.shadowBlur = 10;
        ctx.drawImage(this.livePreviewCanvas, 0, 0);
        ctx.restore();
      }
    } else if (this.phase === PHASES.CAPTURING) {
      if (this.frozenRawFrame) {
        ctx.save();
        ctx.shadowColor = COLORS.silhouetteOutline;
        ctx.shadowBlur = 10;
        ctx.drawImage(this.frozenRawFrame, 0, 0);
        ctx.restore();
      }
    } else if (
      this.phase === PHASES.BLOCK_FALLING ||
      this.phase === PHASES.BALL_ROLLING ||
      this.phase === PHASES.RESULT
    ) {
      this._drawPlayerBlocks(ctx);
    }

    // Layer 2: Current stage static terrain + goal flag + waiting/rolling ball
    drawStageTerrain(ctx, this.currentStage, {
      showWaitingBall:
        this.phase !== PHASES.BALL_ROLLING && this.phase !== PHASES.RESULT,
      goalReached: this.result === RESULT_TYPES.CLEAR,
      goalOffsetY: this.goalOffsetY,
    });

    if (this.ballBody) {
      drawBigBall(ctx, this.ballBody, {
        squash: this.ballSquash,
        squashAngle: this.ballSquashAngle,
      });
    }

    // Layer 3: Debug overlay (collision boxes, split components, COM, velocity)
    if (this.settings?.debugMode) {
      this._drawDebugOverlay(ctx);
    }

    // Layer 4: Shutter flash
    if (this.shutterFlashAlpha > 0) {
      ctx.save();
      ctx.fillStyle = `rgba(255, 255, 255, ${this.shutterFlashAlpha})`;
      ctx.fillRect(0, 0, STAGE_WIDTH, STAGE_HEIGHT);
      ctx.restore();
    }
  }

  _drawPlayerBlocks(ctx) {
    for (const block of this.playerBlocks) {
      const { body, spriteCanvas, localComX, localComY } = block;
      ctx.save();
      ctx.translate(body.position.x, body.position.y);
      ctx.rotate(body.angle);

      if (this.blocksLocked) {
        ctx.shadowColor =
          this.lockFlashAlpha > 0
            ? `rgba(46, 204, 113, ${0.4 + this.lockFlashAlpha * 0.6})`
            : 'rgba(35, 48, 61, 0.25)';
        ctx.shadowBlur = this.lockFlashAlpha > 0 ? 18 : 6;
      } else {
        ctx.shadowColor = 'rgba(0, 0, 0, 0.2)';
        ctx.shadowBlur = 8;
      }

      ctx.drawImage(spriteCanvas, -localComX, -localComY);
      ctx.restore();
    }
  }

  _drawDebugOverlay(ctx) {
    ctx.save();

    // Draw goal sensor outline
    for (const sensor of this.stageWorld.goalSensors) {
      ctx.beginPath();
      const verts = sensor.vertices;
      ctx.moveTo(verts[0].x, verts[0].y);
      for (let i = 1; i < verts.length; i++) {
        ctx.lineTo(verts[i].x, verts[i].y);
      }
      ctx.closePath();
      ctx.strokeStyle = '#ff00ff';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Draw player block sub-part polygons, COM, and metadata
    this.playerBlocks.forEach((block, idx) => {
      const color = DEBUG_PALETTE[idx % DEBUG_PALETTE.length];
      const parts = block.body.parts.length > 1 ? block.body.parts.slice(1) : block.body.parts;

      ctx.fillStyle = color;
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 1.5;

      for (const part of parts) {
        const verts = part.vertices;
        ctx.beginPath();
        ctx.moveTo(verts[0].x, verts[0].y);
        for (let i = 1; i < verts.length; i++) {
          ctx.lineTo(verts[i].x, verts[i].y);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      // Center of mass marker
      const { x, y } = block.body.position;
      ctx.fillStyle = '#e11d48';
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.fill();

      const tag = `#${idx + 1} ${block.body.isStatic ? 'STATIC' : 'DYN'} (${parts.length}rect)${
        block.wasSplitFromBridge ? ' [SPLIT]' : ''
      }`;
      ctx.fillStyle = 'rgba(17, 24, 39, 0.85)';
      ctx.fillRect(x - 85, y - 28, 170, 20);
      ctx.fillStyle = '#ffffff';
      ctx.font = '12px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag, x, y - 18);
    });

    // Draw ball telemetry
    if (this.ballBody) {
      const { x, y } = this.ballBody.position;
      ctx.fillStyle = 'rgba(17, 24, 39, 0.8)';
      ctx.fillRect(x - 62, y - 14, 124, 28);
      ctx.fillStyle = '#fbbf24';
      ctx.font = 'bold 12px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`v=${this.ballBody.speed.toFixed(2)}`, x, y);
    }

    ctx.restore();
  }
}
