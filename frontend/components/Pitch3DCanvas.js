"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Line, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import confetti from "canvas-confetti";
import { formatBallChip } from "../lib/scoreboard";
import RollingNumber from "./RollingNumber";

const CAMERA_PRESETS = {
  Broadcast: {
    position: [4.2, 7.6, -18.4],
    target: [0, 1.0, 3.2],
  },
  Bowler: {
    position: [0.45, 2.35, -13.2],
    target: [0, 0.95, 8.6],
  },
  Keeper: {
    position: [0.35, 2.05, 14.4],
    target: [0, 0.95, -2.0],
  },
  "Top-Down": {
    position: [0.01, 27.5, 0.4],
    target: [0, 0, 0],
  },
};

const PRESET_NAMES = ["Broadcast", "Bowler", "Keeper", "Top-Down"];

const DELIVERY_FALLBACK_TYPES = [
  "Yorker",
  "Bouncer",
  "Good Length",
  "Slower One",
  "Full Toss",
];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function seededUnit(seed) {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Use backend additive telemetry when available, or deterministically synthesize
 * matching fallback values for older cached balls without telemetry fields.
 * Returns null when there is no ball yet (seq === 0 empty state).
 */
export function resolveBallTelemetry(ball) {
  if (!ball) {
    return null;
  }

  const seq = Number(ball.seq || 1);
  const runsOffBat = Number(ball.runs_off_bat || 0);
  const isWicket = Boolean(ball.is_wicket);
  const extraType = ball.extra_type || null;

  const deliveryType =
    typeof ball.delivery_type === "string" && ball.delivery_type.trim()
      ? ball.delivery_type
      : isWicket && ball.wicket_type === "bowled"
      ? "Yorker"
      : extraType === "no_ball"
      ? "Full Toss"
      : DELIVERY_FALLBACK_TYPES[seq % DELIVERY_FALLBACK_TYPES.length];

  const speedKmh =
    typeof ball.speed_kmh === "number" && Number.isFinite(ball.speed_kmh)
      ? ball.speed_kmh
      : Number((122 + seededUnit(seq * 3.1) * 28).toFixed(1));

  const bounceZ =
    typeof ball.bounce_z === "number" && Number.isFinite(ball.bounce_z)
      ? ball.bounce_z
      : deliveryType === "Yorker"
      ? 7.8
      : deliveryType === "Full Toss"
      ? 9.2
      : deliveryType === "Bouncer"
      ? -1.6
      : 3.8 + (seededUnit(seq * 5.7) - 0.5) * 2.2;

  const bounceX =
    typeof ball.bounce_x === "number" && Number.isFinite(ball.bounce_x)
      ? ball.bounce_x
      : extraType === "wide"
      ? (seq % 2 === 0 ? 1 : -1) * 1.35
      : (seededUnit(seq * 7.3) - 0.5) * 0.9;

  let targetX =
    typeof ball.target_x === "number" && Number.isFinite(ball.target_x)
      ? ball.target_x
      : null;
  let targetZ =
    typeof ball.target_z === "number" && Number.isFinite(ball.target_z)
      ? ball.target_z
      : null;

  if (targetX === null || targetZ === null) {
    if (isWicket && ball.wicket_type === "bowled") {
      targetX = 0.05 * (seq % 2 === 0 ? 1 : -1);
      targetZ = 10.0;
    } else if (runsOffBat === 6) {
      const angle = (seededUnit(seq * 11.1) - 0.5) * Math.PI * 1.4;
      targetX = Number((17 * Math.sin(angle)).toFixed(2));
      targetZ = Number((8.8 - 17 * Math.cos(angle)).toFixed(2));
    } else if (runsOffBat === 4) {
      const angle = (seededUnit(seq * 9.7) - 0.5) * Math.PI * 1.3;
      targetX = Number((13 * Math.sin(angle)).toFixed(2));
      targetZ = Number((8.8 - 13 * Math.cos(angle)).toFixed(2));
    } else if (isWicket && ball.wicket_type === "caught") {
      targetX = (seq % 2 === 0 ? 1 : -1) * 7.2;
      targetZ = -1.5;
    } else if (runsOffBat > 0) {
      targetX = (seq % 2 === 0 ? 1 : -1) * (4.5 + seededUnit(seq) * 3.5);
      targetZ = 1.5 + seededUnit(seq * 2.3) * 6;
    } else {
      targetX = bounceX;
      targetZ = extraType === "wide" ? 13.0 : 11.4;
    }
  }

  const isBoundary =
    typeof ball.is_boundary === "boolean"
      ? ball.is_boundary
      : runsOffBat >= 4;

  return {
    speed_kmh: speedKmh,
    delivery_type: deliveryType,
    bounce_x: bounceX,
    bounce_z: bounceZ,
    target_x: targetX,
    target_z: targetZ,
    is_boundary: isBoundary,
  };
}

function getOutcomeColor(ball) {
  if (!ball) return "#627368";
  if (ball.is_wicket) return "#b84a27";
  const batRuns = Number(ball.runs_off_bat || 0);
  if (batRuns === 6) return "#c48318";
  if (batRuns === 4 || ball.is_boundary) return "#c48318";
  if (ball.extra_type === "wide" || ball.extra_type === "no_ball") return "#9b6610";
  if (Number(ball.runs || 0) > 0) return "#183526";
  return "#627368";
}

function getDeliveryLabel(ball) {
  if (!ball) return "Awaiting First Delivery";
  if (ball.is_wicket) return `WICKET • ${(ball.wicket_type || "OUT").toUpperCase()}`;
  const batRuns = Number(ball.runs_off_bat || 0);
  if (ball.extra_type === "no_ball" && batRuns >= 4) return `NO BALL & ${batRuns}!`;
  if (ball.extra_type === "no_ball") return "NO BALL • FREE HIT";
  if (ball.extra_type === "wide") return "WIDE • RE-BOWL";
  if (batRuns === 6) return "SIX • TERRACE MAXIMUM";
  if (batRuns === 4) return "FOUR • GULLY GAP";
  if (Number(ball.runs || 0) === 0) return "DOT BALL";
  return `${ball.runs} RUN${Number(ball.runs) === 1 ? "" : "S"}`;
}

/**
 * Broadcast event banner descriptor for SIX, FOUR, WICKET, and DOT outcomes.
 */
function getBroadcastBanner(ball) {
  if (!ball) return null;
  if (ball.is_wicket) {
    return {
      tag: "WICKET",
      title: ball.wicket_type === "caught" ? "OUT! CAUGHT!" : "WICKET! TIMBER!",
      subtitle: `${ball.batter} dismissed by ${ball.bowler}`,
      variant: "wicket",
    };
  }
  const batRuns = Number(ball.runs_off_bat || 0);
  if (batRuns === 6) {
    return {
      tag: "SIX",
      title: "SIX • CHHAKKA!",
      subtitle: `${ball.batter} launches it onto the terrace!`,
      variant: "six",
    };
  }
  if (batRuns === 4 || ball.is_boundary) {
    return {
      tag: "FOUR",
      title: "FOUR • CHAUKA!",
      subtitle: `${ball.batter} threads the gully gap!`,
      variant: "four",
    };
  }
  if (Number(ball.runs || 0) === 0 && !ball.extra_type) {
    return {
      tag: "DOT",
      title: "DOT BALL",
      subtitle: `Tight gully line from ${ball.bowler}`,
      variant: "dot",
    };
  }
  return null;
}

/**
 * Compute exact 3D ball position [x, y, z] for animation progress t in [0, 1].
 */
function sampleBallPosition(ball, telemetry, t) {
  const clamped = clamp(t, 0, 1);
  const seq = Number(ball?.seq || 1);
  const releaseX = seq % 2 === 0 ? 0.52 : -0.52;
  const releaseY = 2.02;
  const releaseZ = -9.4;

  const bounceX = telemetry.bounce_x;
  const bounceY = 0.12;
  const bounceZ = telemetry.bounce_z;

  const contactX =
    ball?.is_wicket && ball?.wicket_type === "bowled"
      ? telemetry.target_x
      : clamp(bounceX * 0.92, -1.25, 1.25);
  const contactZ = ball?.is_wicket && ball?.wicket_type === "bowled" ? 9.95 : 8.85;
  const contactY =
    telemetry.delivery_type === "Bouncer"
      ? 1.48
      : telemetry.delivery_type === "Yorker" || (ball?.is_wicket && ball?.wicket_type === "bowled")
      ? 0.32
      : telemetry.delivery_type === "Full Toss"
      ? 0.92
      : 0.72;

  if (clamped <= 0.5) {
    const u = clamped / 0.5;
    const x = lerp(releaseX, bounceX, u);
    const z = lerp(releaseZ, bounceZ, u);
    const arcBoost =
      telemetry.delivery_type === "Slower One"
        ? 1.2
        : telemetry.delivery_type === "Bouncer"
        ? 0.85
        : 0.52;
    const y = lerp(releaseY, bounceY, u * u) + Math.sin(u * Math.PI) * arcBoost;
    return [x, Math.max(0.11, y), z];
  }

  if (clamped <= 0.64) {
    const u = (clamped - 0.5) / 0.14;
    const x = lerp(bounceX, contactX, u);
    const z = lerp(bounceZ, contactZ, u);
    const y = lerp(bounceY, contactY, Math.sin(u * Math.PI * 0.5));
    return [x, Math.max(0.12, y), z];
  }

  const u = (clamped - 0.64) / 0.36;
  const targetX = clamp(telemetry.target_x, -16, 16);
  const targetZ = clamp(telemetry.target_z, -16, 15);
  const batRuns = Number(ball?.runs_off_bat || 0);
  const isWicket = Boolean(ball?.is_wicket);

  const x = lerp(contactX, targetX, u);
  const z = lerp(contactZ, targetZ, u);

  let y;
  if (batRuns === 6) {
    y = lerp(contactY, 4.4, u) + Math.sin(u * Math.PI) * 8.6;
  } else if (isWicket && ball?.wicket_type === "caught") {
    y = lerp(contactY, 1.2, u) + Math.sin(u * Math.PI) * 6.4;
  } else if (isWicket && ball?.wicket_type === "bowled") {
    y = lerp(contactY, 0.24, u) + Math.sin(u * Math.PI) * 0.85;
  } else if (isWicket && ball?.wicket_type === "lbw") {
    y = lerp(contactY, 0.28, u) + Math.sin(u * Math.PI) * 0.35;
  } else if (batRuns === 4 || telemetry.is_boundary) {
    y =
      lerp(contactY, 0.14, Math.min(1, u * 1.4)) +
      Math.abs(Math.sin(u * Math.PI * 2.5)) * 0.34 * (1 - u);
  } else if (batRuns > 0) {
    y =
      lerp(contactY, 0.15, Math.min(1, u * 1.3)) +
      Math.sin(u * Math.PI) * 0.85 * (1 - u * 0.5);
  } else {
    y = lerp(contactY, 0.22, u) + Math.sin(u * Math.PI) * 0.22;
  }

  return [x, Math.max(0.11, y), z];
}

/**
 * Build a tapered 3D ribbon BufferGeometry along a CatmullRomCurve3:
 * thick near the ball head, tapering gracefully to a fine tip along the wake.
 */
function buildTaperedTrailGeometry(points, segments = 68, radialSegments = 6, maxRadius = 0.068) {
  const vectors = points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const curve = new THREE.CatmullRomCurve3(vectors);
  const frames = curve.computeFrenetFrames(segments, false);
  const ringStride = radialSegments + 1;

  const positions = new Float32Array((segments + 1) * ringStride * 3);
  const indices = [];

  const pt = new THREE.Vector3();
  const vertex = new THREE.Vector3();

  for (let i = 0; i <= segments; i += 1) {
    const u = i / segments;
    curve.getPointAt(u, pt);
    // Taper radius: thin at bowler release, thicker as it builds momentum, crisp at head
    const radius = Math.max(0.014, maxRadius * (0.28 + 0.72 * Math.sin(u * Math.PI * 0.82)));
    const N = frames.normals[i];
    const B = frames.binormals[i];

    for (let j = 0; j <= radialSegments; j += 1) {
      const v = (j / radialSegments) * Math.PI * 2;
      const sin = Math.sin(v);
      const cos = -Math.cos(v);

      vertex.x = pt.x + radius * (cos * N.x + sin * B.x);
      vertex.y = pt.y + radius * (cos * N.y + sin * B.y);
      vertex.z = pt.z + radius * (cos * N.z + sin * B.z);

      const offset = (i * ringStride + j) * 3;
      positions[offset] = vertex.x;
      positions[offset + 1] = vertex.y;
      positions[offset + 2] = vertex.z;
    }
  }

  for (let i = 1; i <= segments; i += 1) {
    for (let j = 1; j <= radialSegments; j += 1) {
      const a = ringStride * (i - 1) + (j - 1);
      const b = ringStride * i + (j - 1);
      const c = ringStride * i + j;
      const d = ringStride * (i - 1) + j;
      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.setDrawRange(0, 0);
  return geo;
}

/**
 * Create programmatic THREE.AnimationClips for articulated character state machine:
 * idle, bowl_runup, bowl_release, bat_swing, keeper_catch.
 */
function createCharacterClips() {
  const idle = new THREE.AnimationClip("idle", 1.8, [
    new THREE.NumberKeyframeTrack("torso.position[y]", [0, 0.9, 1.8], [1.08, 1.12, 1.08]),
    new THREE.NumberKeyframeTrack("leftArm.rotation[x]", [0, 0.9, 1.8], [0.1, 0.18, 0.1]),
    new THREE.NumberKeyframeTrack("rightArm.rotation[x]", [0, 0.9, 1.8], [0.1, 0.18, 0.1]),
    new THREE.NumberKeyframeTrack("torso.rotation[y]", [0, 1.8], [0, 0]),
  ]);

  const bowlRunup = new THREE.AnimationClip("bowl_runup", 0.55, [
    new THREE.NumberKeyframeTrack("leftLeg.rotation[x]", [0, 0.14, 0.28, 0.42, 0.55], [0.5, -0.55, 0.55, -0.5, 0.4]),
    new THREE.NumberKeyframeTrack("rightLeg.rotation[x]", [0, 0.14, 0.28, 0.42, 0.55], [-0.5, 0.55, -0.55, 0.5, -0.4]),
    new THREE.NumberKeyframeTrack("leftArm.rotation[x]", [0, 0.28, 0.55], [-0.6, 0.65, -0.5]),
    new THREE.NumberKeyframeTrack("rightArm.rotation[x]", [0, 0.28, 0.55], [0.6, -0.65, 0.5]),
    new THREE.NumberKeyframeTrack("torso.position[y]", [0, 0.14, 0.28, 0.42, 0.55], [1.08, 1.18, 1.08, 1.18, 1.08]),
  ]);

  const bowlRelease = new THREE.AnimationClip("bowl_release", 0.6, [
    new THREE.NumberKeyframeTrack("rightArm.rotation[x]", [0, 0.22, 0.42, 0.6], [-2.75, -0.25, 0.95, 0.35]),
    new THREE.NumberKeyframeTrack("leftArm.rotation[x]", [0, 0.25, 0.6], [-1.35, 0.65, 0.2]),
    new THREE.NumberKeyframeTrack("torso.rotation[x]", [0, 0.25, 0.6], [-0.15, 0.28, 0.08]),
    new THREE.NumberKeyframeTrack("torso.position[y]", [0, 0.18, 0.42, 0.6], [1.08, 1.32, 1.05, 1.08]),
    new THREE.NumberKeyframeTrack("leftLeg.rotation[x]", [0, 0.25, 0.6], [-0.4, 0.55, 0.15]),
    new THREE.NumberKeyframeTrack("rightLeg.rotation[x]", [0, 0.25, 0.6], [0.45, -0.45, -0.1]),
  ]);

  const batSwing = new THREE.AnimationClip("bat_swing", 0.65, [
    new THREE.NumberKeyframeTrack("torso.rotation[y]", [0, 0.2, 0.4, 0.65], [0.35, -0.78, -0.45, 0.15]),
    new THREE.NumberKeyframeTrack("rightArm.rotation[x]", [0, 0.18, 0.36, 0.65], [0.5, -1.85, -1.2, 0.35]),
    new THREE.NumberKeyframeTrack("leftArm.rotation[x]", [0, 0.18, 0.36, 0.65], [0.4, -1.65, -1.05, 0.3]),
    new THREE.NumberKeyframeTrack("leftLeg.rotation[x]", [0, 0.25, 0.65], [0.1, -0.35, 0.05]),
    new THREE.NumberKeyframeTrack("torso.position[y]", [0, 0.25, 0.65], [1.08, 1.02, 1.08]),
  ]);

  const keeperCatch = new THREE.AnimationClip("keeper_catch", 0.7, [
    new THREE.NumberKeyframeTrack("torso.position[y]", [0, 0.25, 0.5, 0.7], [0.92, 0.78, 1.06, 0.94]),
    new THREE.NumberKeyframeTrack("torso.rotation[x]", [0, 0.25, 0.7], [0.35, 0.52, 0.3]),
    new THREE.NumberKeyframeTrack("leftArm.rotation[x]", [0, 0.28, 0.5, 0.7], [-0.5, -1.35, -0.85, -0.45]),
    new THREE.NumberKeyframeTrack("rightArm.rotation[x]", [0, 0.28, 0.5, 0.7], [-0.5, -1.35, -0.85, -0.45]),
    new THREE.NumberKeyframeTrack("leftLeg.rotation[x]", [0, 0.25, 0.7], [-0.45, -0.72, -0.4]),
    new THREE.NumberKeyframeTrack("rightLeg.rotation[x]", [0, 0.25, 0.7], [-0.45, -0.72, -0.4]),
  ]);

  return {
    idle,
    bowl_runup: bowlRunup,
    bowl_release: bowlRelease,
    bat_swing: batSwing,
    keeper_catch: keeperCatch,
  };
}

function detectWebGLSupport() {
  if (typeof window === "undefined") return false;
  try {
    const canvas = document.createElement("canvas");
    const gl =
      canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext("webgl", { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext("experimental-webgl");
    return Boolean(gl);
  } catch {
    return false;
  }
}

class PitchCanvasErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch() {
    if (this.props.onError) {
      this.props.onError();
    }
  }

  render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

/**
 * Articulated Multi-Part Cricket Character driven by THREE.AnimationMixer state machine.
 */
function ArticulatedPlayer({
  position,
  rotation = [0, 0, 0],
  jerseyColor = "#f59e0b",
  trouserColor = "#1f2937",
  accentColor = "#fde047",
  hasBat = false,
  hasPads = false,
  hasGloves = false,
  hasHelmet = false,
  animState = "idle",
  isPlaying = true,
  playbackSpeed = 1,
}) {
  const rootRef = useRef(null);
  const mixerRef = useRef(null);
  const actionsRef = useRef({});
  const currentStateRef = useRef("");

  const clips = useMemo(() => createCharacterClips(), []);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const mixer = new THREE.AnimationMixer(root);
    const actions = {};
    Object.entries(clips).forEach(([name, clip]) => {
      const action = mixer.clipAction(clip);
      if (name === "idle" || name === "bowl_runup") {
        action.setLoop(THREE.LoopRepeat, Infinity);
      } else {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }
      actions[name] = action;
    });
    mixerRef.current = mixer;
    actionsRef.current = actions;
    actions.idle.play();
    currentStateRef.current = "idle";

    return () => {
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
      mixerRef.current = null;
      actionsRef.current = {};
    };
  }, [clips]);

  useEffect(() => {
    const actions = actionsRef.current;
    const nextAction = actions[animState] || actions.idle;
    const prevAction = actions[currentStateRef.current];
    if (!nextAction) return;

    if (currentStateRef.current !== animState) {
      nextAction.reset();
      if (prevAction && prevAction !== nextAction) {
        nextAction.crossFadeFrom(prevAction, 0.14, true);
      }
      nextAction.play();
      currentStateRef.current = animState;
    }
  }, [animState]);

  useFrame((_, delta) => {
    if (!mixerRef.current) return;
    const dt = isPlaying ? Math.min(delta, 0.05) * playbackSpeed : 0;
    mixerRef.current.update(dt);
  });

  return (
    <group ref={rootRef} position={position} rotation={rotation}>
      {/* Articulated Legs (Hip pivots) */}
      <group name="leftLeg" position={[-0.12, 0.78, 0]}>
        <mesh position={[0, -0.2, 0]} castShadow>
          <cylinderGeometry args={[0.075, 0.068, 0.42, 10]} />
          <meshStandardMaterial color={trouserColor} roughness={0.8} />
        </mesh>
        <mesh position={[0, -0.58, 0]} castShadow>
          <cylinderGeometry args={[0.066, 0.058, 0.38, 10]} />
          <meshStandardMaterial color={hasPads ? "#faf8f5" : trouserColor} roughness={0.65} />
        </mesh>
        {hasPads && (
          <mesh position={[0, -0.5, 0.065]} castShadow>
            <boxGeometry args={[0.15, 0.5, 0.06]} />
            <meshStandardMaterial color="#faf8f5" roughness={0.55} />
          </mesh>
        )}
        {/* Shoe */}
        <mesh position={[0, -0.76, 0.05]}>
          <boxGeometry args={[0.11, 0.08, 0.22]} />
          <meshStandardMaterial color="#e2e8f0" roughness={0.7} />
        </mesh>
      </group>

      <group name="rightLeg" position={[0.12, 0.78, 0]}>
        <mesh position={[0, -0.2, 0]} castShadow>
          <cylinderGeometry args={[0.075, 0.068, 0.42, 10]} />
          <meshStandardMaterial color={trouserColor} roughness={0.8} />
        </mesh>
        <mesh position={[0, -0.58, 0]} castShadow>
          <cylinderGeometry args={[0.066, 0.058, 0.38, 10]} />
          <meshStandardMaterial color={hasPads ? "#faf8f5" : trouserColor} roughness={0.65} />
        </mesh>
        {hasPads && (
          <mesh position={[0, -0.5, 0.065]} castShadow>
            <boxGeometry args={[0.15, 0.5, 0.06]} />
            <meshStandardMaterial color="#faf8f5" roughness={0.55} />
          </mesh>
        )}
        <mesh position={[0, -0.76, 0.05]}>
          <boxGeometry args={[0.11, 0.08, 0.22]} />
          <meshStandardMaterial color="#e2e8f0" roughness={0.7} />
        </mesh>
      </group>

      {/* Articulated Torso + Head + Arms */}
      <group name="torso" position={[0, 1.08, 0]}>
        {/* Chest & Jersey */}
        <mesh castShadow>
          <boxGeometry args={[0.42, 0.58, 0.24]} />
          <meshStandardMaterial color={jerseyColor} roughness={0.72} />
        </mesh>
        {/* Jersey accent stripe */}
        <mesh position={[0, 0.05, 0.125]}>
          <planeGeometry args={[0.38, 0.12]} />
          <meshBasicMaterial color={accentColor} />
        </mesh>

        {/* Neck & Head */}
        <mesh position={[0, 0.35, 0]}>
          <cylinderGeometry args={[0.065, 0.07, 0.12, 8]} />
          <meshStandardMaterial color="#c68642" roughness={0.7} />
        </mesh>
        <mesh position={[0, 0.52, 0]} castShadow>
          <sphereGeometry args={[0.155, 14, 14]} />
          <meshStandardMaterial color="#c68642" roughness={0.68} />
        </mesh>

        {/* Cap or Helmet + Grill */}
        {hasHelmet ? (
          <group position={[0, 0.57, 0]}>
            <mesh>
              <sphereGeometry args={[0.172, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.62]} />
              <meshStandardMaterial color="#1e3a8a" roughness={0.35} metalness={0.3} />
            </mesh>
            <mesh position={[0, -0.05, 0.145]}>
              <boxGeometry args={[0.18, 0.09, 0.04]} />
              <meshStandardMaterial color="#cbd5e1" metalness={0.75} roughness={0.3} />
            </mesh>
          </group>
        ) : (
          <group position={[0, 0.63, 0.02]}>
            <mesh>
              <cylinderGeometry args={[0.16, 0.165, 0.08, 12]} />
              <meshStandardMaterial color={accentColor} roughness={0.65} />
            </mesh>
            <mesh position={[0, -0.03, 0.14]}>
              <boxGeometry args={[0.18, 0.025, 0.12]} />
              <meshStandardMaterial color={accentColor} roughness={0.65} />
            </mesh>
          </group>
        )}

        {/* Left Arm (Shoulder pivot) */}
        <group name="leftArm" position={[-0.27, 0.22, 0]}>
          <mesh position={[0, -0.15, 0]} castShadow>
            <cylinderGeometry args={[0.058, 0.052, 0.3, 8]} />
            <meshStandardMaterial color={jerseyColor} roughness={0.75} />
          </mesh>
          <mesh position={[0, -0.4, 0.04]} rotation={[0.25, 0, 0]}>
            <cylinderGeometry args={[0.05, 0.044, 0.28, 8]} />
            <meshStandardMaterial color="#c68642" roughness={0.7} />
          </mesh>
          <mesh position={[0, -0.54, 0.08]}>
            <sphereGeometry args={[hasGloves ? 0.078 : 0.052, 8, 8]} />
            <meshStandardMaterial color={hasGloves ? "#faf8f5" : "#c68642"} roughness={0.6} />
          </mesh>
        </group>

        {/* Right Arm (Shoulder pivot + optional Willow Bat) */}
        <group name="rightArm" position={[0.27, 0.22, 0]}>
          <mesh position={[0, -0.15, 0]} castShadow>
            <cylinderGeometry args={[0.058, 0.052, 0.3, 8]} />
            <meshStandardMaterial color={jerseyColor} roughness={0.75} />
          </mesh>
          <mesh position={[0, -0.4, 0.04]} rotation={[0.25, 0, 0]}>
            <cylinderGeometry args={[0.05, 0.044, 0.28, 8]} />
            <meshStandardMaterial color="#c68642" roughness={0.7} />
          </mesh>
          <mesh position={[0, -0.54, 0.08]}>
            <sphereGeometry args={[hasGloves ? 0.078 : 0.052, 8, 8]} />
            <meshStandardMaterial color={hasGloves ? "#faf8f5" : "#c68642"} roughness={0.6} />
          </mesh>

          {hasBat && (
            <group position={[-0.14, -0.56, 0.14]} rotation={[0.32, 0, 0.18]}>
              {/* Bat rubber grip handle */}
              <mesh position={[0, -0.1, 0]}>
                <cylinderGeometry args={[0.024, 0.024, 0.28, 8]} />
                <meshStandardMaterial color="#171717" roughness={0.9} />
              </mesh>
              {/* Willow bat blade */}
              <mesh position={[0, -0.52, 0]} castShadow>
                <boxGeometry args={[0.145, 0.64, 0.052]} />
                <meshStandardMaterial color="#e6c28b" roughness={0.55} />
              </mesh>
              {/* Gully sticker stripe on bat */}
              <mesh position={[0, -0.48, 0.028]}>
                <planeGeometry args={[0.12, 0.24]} />
                <meshBasicMaterial color="#ef4444" />
              </mesh>
            </group>
          )}
        </group>
      </group>
    </group>
  );
}

/**
 * Coordinates the Bowler, Batter, and Wicketkeeper AnimationMixer state machines
 * from delivery progressRef without causing excessive React re-renders.
 */
function ArticulatedPlayersRig({ ball, progressRef, isPlaying, playbackSpeed }) {
  const [phase, setPhase] = useState("idle");
  const phaseRef = useRef("idle");

  useFrame(() => {
    const p = progressRef.current;
    let next = "idle";
    if (ball) {
      if (p > 0 && p < 0.09) next = "runup";
      else if (p >= 0.09 && p < 0.36) next = "release";
      else if (p >= 0.5 && p < 0.84) next = "impact";
      else if (p >= 0.84 && p < 0.99) next = "follow";
    }
    if (next !== phaseRef.current) {
      phaseRef.current = next;
      setPhase(next);
    }
  });

  const releaseSide = Number(ball?.seq || 1) % 2 === 0 ? 1 : -1;
  const bowlerAnim =
    phase === "runup"
      ? "bowl_runup"
      : phase === "release"
      ? "bowl_release"
      : "idle";
  const batterAnim = phase === "impact" ? "bat_swing" : "idle";
  const keeperAnim =
    phase === "impact" || phase === "follow" ? "keeper_catch" : "idle";

  return (
    <group>
      {/* Articulated Bowler */}
      <ArticulatedPlayer
        position={[releaseSide * 0.52, 0, -9.85]}
        rotation={[0, 0, 0]}
        jerseyColor="#f59e0b"
        trouserColor="#1e293b"
        accentColor="#fde047"
        animState={bowlerAnim}
        isPlaying={isPlaying}
        playbackSpeed={playbackSpeed}
      />

      {/* Articulated Batter (with helmet, pads, gloves & willow bat) */}
      <ArticulatedPlayer
        position={[0.56, 0, 8.85]}
        rotation={[0, Math.PI, 0]}
        jerseyColor="#16a34a"
        trouserColor="#f1f5f9"
        accentColor="#fde047"
        hasBat
        hasPads
        hasGloves
        hasHelmet
        animState={batterAnim}
        isPlaying={isPlaying}
        playbackSpeed={playbackSpeed}
      />

      {/* Articulated Wicketkeeper behind batter stumps */}
      <ArticulatedPlayer
        position={[-0.08, 0, 12.6]}
        rotation={[0, Math.PI, 0]}
        jerseyColor="#d97706"
        trouserColor="#1e293b"
        accentColor="#fef08a"
        hasPads
        hasGloves
        animState={keeperAnim}
        isPlaying={isPlaying}
        playbackSpeed={playbackSpeed}
      />
    </group>
  );
}

/**
 * Upgraded Streetlamp with soft dual-layer volumetric light cones + warm rim PointLight.
 */
function StreetLamp({ position, facingX = 1 }) {
  return (
    <group position={position}>
      <mesh position={[0, 4.4, 0]}>
        <cylinderGeometry args={[0.09, 0.14, 8.8, 8]} />
        <meshStandardMaterial color="#3f3a34" metalness={0.62} roughness={0.48} />
      </mesh>
      <mesh position={[facingX * 0.9, 8.65, 0]} rotation={[0, 0, facingX * -0.15]}>
        <boxGeometry args={[1.9, 0.1, 0.1]} />
        <meshStandardMaterial color="#524a42" metalness={0.6} roughness={0.45} />
      </mesh>
      <mesh position={[facingX * 1.75, 8.5, 0]}>
        <boxGeometry args={[0.72, 0.24, 0.42]} />
        <meshStandardMaterial color="#27221e" />
      </mesh>
      {/* Glowing sodium lamp bulb */}
      <mesh position={[facingX * 1.75, 8.36, 0]}>
        <sphereGeometry args={[0.2, 12, 12]} />
        <meshBasicMaterial color="#fef08a" />
      </mesh>
      {/* Warm rim illumination */}
      <pointLight
        position={[facingX * 1.75, 7.9, 0]}
        color="#fbbf24"
        intensity={4.2}
        distance={22}
        decay={1.6}
      />
      {/* Inner concentrated volumetric beam */}
      <mesh position={[facingX * 1.75, 4.2, 0]}>
        <coneGeometry args={[2.6, 8.4, 20, 1, true]} />
        <meshBasicMaterial
          color="#fde68a"
          transparent
          opacity={0.05}
          depthWrite={false}
          side={THREE.DoubleSide}
          blending={THREE.AdditiveBlending}
        />
      </mesh>
      {/* Outer soft atmospheric volumetric cone */}
      <mesh position={[facingX * 1.75, 4.15, 0]}>
        <coneGeometry args={[5.4, 8.6, 22, 1, true]} />
        <meshBasicMaterial
          color="#f59e0b"
          transparent
          opacity={0.032}
          depthWrite={false}
          side={THREE.DoubleSide}
          blending={THREE.AdditiveBlending}
        />
      </mesh>
    </group>
  );
}

/**
 * Subtle floating twilight dust motes drifting under the mohalla streetlamps.
 */
function FloatingDustParticles() {
  const pointsRef = useRef(null);
  const count = 110;

  const { geometry, speeds } = useMemo(() => {
    const pos = new Float32Array(count * 3);
    const spd = new Float32Array(count);
    for (let i = 0; i < count; i += 1) {
      pos[i * 3] = (seededUnit(i * 1.7 + 3) - 0.5) * 20;
      pos[i * 3 + 1] = 0.6 + seededUnit(i * 2.9 + 11) * 7.2;
      pos[i * 3 + 2] = (seededUnit(i * 4.3 + 23) - 0.5) * 26;
      spd[i] = 0.14 + seededUnit(i * 6.1) * 0.24;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    return { geometry: geo, speeds: spd };
  }, []);

  useEffect(() => {
    return () => {
      geometry.dispose();
    };
  }, [geometry]);

  useFrame(({ clock }, delta) => {
    if (!pointsRef.current) return;
    const attr = geometry.getAttribute("position");
    const arr = attr.array;
    const t = clock.getElapsedTime();
    const dt = Math.min(delta, 0.05);
    for (let i = 0; i < count; i += 1) {
      const idx = i * 3;
      arr[idx] += Math.sin(t * 0.45 + i) * 0.004;
      arr[idx + 1] += speeds[i] * dt * 0.35;
      if (arr[idx + 1] > 8.2) {
        arr[idx + 1] = 0.5;
      }
    }
    attr.needsUpdate = true;
  });

  return (
    <points ref={pointsRef} geometry={geometry}>
      <pointsMaterial
        color="#fde68a"
        size={0.095}
        transparent
        opacity={0.42}
        depthWrite={false}
        blending={THREE.AdditiveBlending}
      />
    </points>
  );
}

/**
 * Flanking Indian colony apartment buildings with balconies, warm lit windows & props.
 */
function MohallaBuildings() {
  const leftBuildings = [
    { z: -12, w: 6.2, h: 7.4, d: 8.5, color: "#7c4727", trim: "#d6b588" },
    { z: -2.2, w: 6.5, h: 9.2, d: 9.6, color: "#2d5552", trim: "#c99c61" },
    { z: 8.4, w: 6.0, h: 6.8, d: 9.8, color: "#8a402c", trim: "#e7cfa8" },
  ];
  const rightBuildings = [
    { z: -11.5, w: 6.2, h: 8.2, d: 9.0, color: "#8c572a", trim: "#e5c899" },
    { z: -1.4, w: 6.4, h: 6.6, d: 9.2, color: "#6b3828", trim: "#d6b588" },
    { z: 8.8, w: 6.0, h: 8.8, d: 9.4, color: "#34515c", trim: "#e0c497" },
  ];

  const renderBlock = (b, side, idx) => {
    const xPos = side * (11.8 + b.w / 2);
    const faceX = side * 11.78;
    return (
      <group key={`${side}-${idx}`}>
        <mesh position={[xPos, b.h / 2, b.z]} castShadow receiveShadow>
          <boxGeometry args={[b.w, b.h, b.d]} />
          <meshStandardMaterial color={b.color} roughness={0.92} />
        </mesh>
        <mesh position={[xPos, b.h + 0.25, b.z]}>
          <boxGeometry args={[b.w + 0.18, 0.5, b.d + 0.18]} />
          <meshStandardMaterial color={b.trim} roughness={0.85} />
        </mesh>
        <mesh position={[faceX - side * 0.55, b.h * 0.52, b.z]}>
          <boxGeometry args={[1.15, 0.2, b.d * 0.52]} />
          <meshStandardMaterial color={b.trim} roughness={0.88} />
        </mesh>
        <mesh position={[faceX - side * 1.05, b.h * 0.52 + 0.48, b.z]}>
          <boxGeometry args={[0.1, 0.85, b.d * 0.52]} />
          <meshStandardMaterial color="#3b2f28" roughness={0.8} />
        </mesh>
        {[-2.2, 2.2].map((dz, wIdx) => (
          <mesh
            key={wIdx}
            position={[faceX - side * 0.04, b.h * 0.32 + (wIdx % 2) * 2.1, b.z + dz]}
            rotation={[0, side > 0 ? -Math.PI / 2 : Math.PI / 2, 0]}
          >
            <planeGeometry args={[1.25, 1.35]} />
            <meshBasicMaterial
              color={(idx + wIdx) % 2 === 0 ? "#fde68a" : "#fb923c"}
              transparent
              opacity={(idx + wIdx) % 3 === 0 ? 0.78 : 0.32}
            />
          </mesh>
        ))}
      </group>
    );
  };

  return (
    <group>
      {[-1, 1].map((side) => (
        <group key={`wall-${side}`}>
          <mesh position={[side * 10.6, 0.85, 0]} receiveShadow>
            <boxGeometry args={[0.38, 1.7, 32]} />
            <meshStandardMaterial color="#594a3c" roughness={0.95} />
          </mesh>
          <mesh position={[side * 10.6, 1.76, 0]}>
            <boxGeometry args={[0.48, 0.14, 32]} />
            <meshStandardMaterial color="#9a7b5c" roughness={0.9} />
          </mesh>
        </group>
      ))}

      <mesh position={[0, 1.4, 15.8]} receiveShadow>
        <boxGeometry args={[21.5, 2.8, 0.5]} />
        <meshStandardMaterial color="#6e4b36" roughness={0.95} />
      </mesh>
      <mesh position={[0, 2.3, 15.52]}>
        <planeGeometry args={[18, 0.35]} />
        <meshBasicMaterial color="#fbbf24" transparent opacity={0.55} />
      </mesh>

      {leftBuildings.map((b, i) => renderBlock(b, -1, i))}
      {rightBuildings.map((b, i) => renderBlock(b, 1, i))}

      {/* Parked Bajaj-style Colony Scooter */}
      <group position={[7.4, 0, 2.8]} rotation={[0, -0.55, 0]}>
        <mesh position={[0, 0.42, 0]}>
          <boxGeometry args={[0.55, 0.42, 1.45]} />
          <meshStandardMaterial color="#2563eb" roughness={0.45} metalness={0.3} />
        </mesh>
        <mesh position={[0, 0.76, -0.55]}>
          <boxGeometry args={[0.45, 0.55, 0.24]} />
          <meshStandardMaterial color="#1d4ed8" roughness={0.45} />
        </mesh>
        <mesh position={[0, 1.02, -0.55]}>
          <boxGeometry args={[0.85, 0.08, 0.12]} />
          <meshStandardMaterial color="#cbd5e1" metalness={0.7} />
        </mesh>
        {[-0.48, 0.48].map((wz) => (
          <mesh key={wz} position={[0, 0.2, wz]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.2, 0.2, 0.14, 12]} />
            <meshStandardMaterial color="#171717" roughness={0.9} />
          </mesh>
        ))}
      </group>

      {/* Corner Chai Tapri Stall */}
      <group position={[-8.6, 0, 12.2]}>
        <mesh position={[0, 1.05, 0]}>
          <boxGeometry args={[2.6, 2.1, 2.1]} />
          <meshStandardMaterial color="#4a311e" roughness={0.9} />
        </mesh>
        <mesh position={[0.4, 2.3, 0]} rotation={[0, 0, -0.22]}>
          <boxGeometry args={[3.4, 0.12, 2.5]} />
          <meshStandardMaterial color="#dc2626" roughness={0.7} />
        </mesh>
        <mesh position={[1.32, 1.35, 0]} rotation={[0, Math.PI / 2, 0]}>
          <planeGeometry args={[1.8, 0.9]} />
          <meshBasicMaterial color="#fde047" transparent opacity={0.7} />
        </mesh>
      </group>

      {/* Festive warm string lights */}
      {[-6.5, 1.5, 9.2].map((zLine, lineIdx) => (
        <group key={zLine}>
          {Array.from({ length: 9 }).map((_, i) => {
            const u = i / 8;
            const lx = lerp(-9.5, 9.5, u);
            const sag = Math.sin(u * Math.PI) * 1.1;
            const bulbColor =
              (i + lineIdx) % 3 === 0
                ? "#fde047"
                : (i + lineIdx) % 3 === 1
                ? "#fb923c"
                : "#4ade80";
            return (
              <mesh key={i} position={[lx, 6.9 - sag, zLine]}>
                <sphereGeometry args={[0.1, 8, 8]} />
                <meshBasicMaterial color={bulbColor} />
              </mesh>
            );
          })}
        </group>
      ))}
    </group>
  );
}

const STUMP_UPRIGHT_COLOR = new THREE.Color("#f5deb3");
const STUMP_HIT_COLOR = new THREE.Color("#ff6b6b");
const BAIL_UPRIGHT_COLOR = new THREE.Color("#fde047");
const BAIL_HIT_COLOR = new THREE.Color("#fde047");
const EMISSIVE_IDLE_COLOR = new THREE.Color("#f59e0b");
const EMISSIVE_HIT_COLOR = new THREE.Color("#ef4444");

function StumpSet({ zPosition, isBatterEnd, isWicket, progressRef }) {
  const stumpRefs = useRef([null, null, null]);
  const bail1Ref = useRef(null);
  const bail2Ref = useRef(null);
  const brick1Ref = useRef(null);
  const brick2Ref = useRef(null);
  const ringRef = useRef(null);

  useFrame(() => {
    const p = progressRef ? progressRef.current : 0;
    const scatter =
      isBatterEnd && isWicket && p >= 0.58
        ? clamp((p - 0.58) / 0.32, 0, 1)
        : 0;
    const hitFlash = scatter > 0 && scatter < 0.72;

    const stumpConfigs = [
      {
        x: -0.115 + scatter * -0.22,
        y: 0.39 - scatter * 0.04,
        z: zPosition + scatter * 0.42,
        rotX: scatter * 0.72,
        rotZ: scatter * 0.48,
      },
      {
        x: 0 + scatter * 0.06,
        y: 0.39 - scatter * 0.08,
        z: zPosition + scatter * 0.85,
        rotX: scatter * 1.24,
        rotZ: scatter * -0.24,
      },
      {
        x: 0.115 + scatter * 0.25,
        y: 0.39 - scatter * 0.02,
        z: zPosition + scatter * 0.34,
        rotX: scatter * 0.38,
        rotZ: scatter * -0.52,
      },
    ];

    for (let i = 0; i < 3; i += 1) {
      const mesh = stumpRefs.current[i];
      if (!mesh) continue;
      const cfg = stumpConfigs[i];
      mesh.position.set(cfg.x, cfg.y, cfg.z);
      mesh.rotation.set(cfg.rotX, 0, cfg.rotZ);
      const mat = mesh.material;
      if (mat) {
        mat.color.copy(hitFlash ? STUMP_HIT_COLOR : STUMP_UPRIGHT_COLOR);
        mat.emissive.copy(hitFlash ? EMISSIVE_HIT_COLOR : EMISSIVE_IDLE_COLOR);
        mat.emissiveIntensity = hitFlash ? 1.5 : 0.12;
      }
    }

    if (bail1Ref.current) {
      bail1Ref.current.position.set(
        -0.06 - scatter * 0.72,
        0.8 + Math.sin(scatter * Math.PI) * 1.25 - scatter * 0.55,
        zPosition + scatter * 1.22
      );
      bail1Ref.current.rotation.set(
        scatter * 4.5,
        scatter * 2.1,
        Math.PI / 2 + scatter * 3.8
      );
      const mat = bail1Ref.current.material;
      if (mat) {
        mat.color.copy(hitFlash ? BAIL_HIT_COLOR : BAIL_UPRIGHT_COLOR);
        mat.emissive.copy(hitFlash ? EMISSIVE_HIT_COLOR : EMISSIVE_IDLE_COLOR);
        mat.emissiveIntensity = hitFlash ? 1.8 : 0.3;
      }
    }

    if (bail2Ref.current) {
      bail2Ref.current.position.set(
        0.06 + scatter * 0.8,
        0.8 + Math.sin(scatter * Math.PI) * 1.5 - scatter * 0.52,
        zPosition + scatter * 0.98
      );
      bail2Ref.current.rotation.set(
        scatter * -3.8,
        scatter * 3.4,
        Math.PI / 2 - scatter * 3.1
      );
      const mat = bail2Ref.current.material;
      if (mat) {
        mat.color.copy(hitFlash ? BAIL_HIT_COLOR : BAIL_UPRIGHT_COLOR);
        mat.emissive.copy(hitFlash ? EMISSIVE_HIT_COLOR : EMISSIVE_IDLE_COLOR);
        mat.emissiveIntensity = hitFlash ? 1.8 : 0.3;
      }
    }

    if (brick1Ref.current) {
      brick1Ref.current.position.set(
        -0.28 - scatter * 0.32,
        0.08 + Math.sin(scatter * Math.PI) * 0.18,
        zPosition + 0.14 + scatter * 0.25
      );
      brick1Ref.current.rotation.set(scatter * 0.4, scatter * 0.9, scatter * 0.6);
    }
    if (brick2Ref.current) {
      brick2Ref.current.position.set(
        0.28 + scatter * 0.36,
        0.08 + Math.sin(scatter * Math.PI) * 0.22,
        zPosition + 0.14 + scatter * 0.35
      );
      brick2Ref.current.rotation.set(scatter * -0.5, scatter * -1.1, scatter * -0.5);
    }

    if (ringRef.current) {
      ringRef.current.visible = hitFlash;
      if (hitFlash) {
        const s = 1 + scatter * 2.4;
        ringRef.current.scale.set(s, s, 1);
        ringRef.current.material.opacity = 0.78 * (1 - scatter);
      }
    }
  });

  return (
    <group>
      {[-0.115, 0, 0.115].map((x, idx) => (
        <mesh
          key={idx}
          ref={(el) => {
            stumpRefs.current[idx] = el;
          }}
          position={[x, 0.39, zPosition]}
          castShadow
        >
          <cylinderGeometry args={[0.022, 0.024, 0.78, 10]} />
          <meshStandardMaterial
            color="#f5deb3"
            emissive="#f59e0b"
            emissiveIntensity={0.12}
            roughness={0.5}
          />
        </mesh>
      ))}
      <mesh
        ref={bail1Ref}
        position={[-0.06, 0.8, zPosition]}
        rotation={[0, 0, Math.PI / 2]}
      >
        <cylinderGeometry args={[0.014, 0.014, 0.115, 8]} />
        <meshStandardMaterial
          color="#fde047"
          emissive="#f59e0b"
          emissiveIntensity={0.3}
        />
      </mesh>
      <mesh
        ref={bail2Ref}
        position={[0.06, 0.8, zPosition]}
        rotation={[0, 0, Math.PI / 2]}
      >
        <cylinderGeometry args={[0.014, 0.014, 0.115, 8]} />
        <meshStandardMaterial
          color="#fde047"
          emissive="#f59e0b"
          emissiveIntensity={0.3}
        />
      </mesh>
      {isBatterEnd && (
        <>
          <mesh ref={brick1Ref} position={[-0.28, 0.08, zPosition + 0.14]} castShadow>
            <boxGeometry args={[0.24, 0.12, 0.14]} />
            <meshStandardMaterial color="#b45309" roughness={0.95} />
          </mesh>
          <mesh ref={brick2Ref} position={[0.28, 0.08, zPosition + 0.14]} castShadow>
            <boxGeometry args={[0.24, 0.12, 0.14]} />
            <meshStandardMaterial color="#9a3412" roughness={0.95} />
          </mesh>
        </>
      )}
      <mesh
        ref={ringRef}
        visible={false}
        position={[0, 0.45, zPosition + 0.1]}
        rotation={[-Math.PI / 2, 0, 0]}
      >
        <ringGeometry args={[0.2, 0.34, 28]} />
        <meshBasicMaterial
          color="#ef4444"
          transparent
          opacity={0.78}
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  );
}

function GullyStreetAndChalkCreases() {
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.05, 0]} receiveShadow>
        <planeGeometry args={[120, 120]} />
        <meshStandardMaterial color="#e5dccb" roughness={0.96} />
      </mesh>

      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.01, 0]} receiveShadow>
        <planeGeometry args={[21.4, 34]} />
        <meshStandardMaterial color="#cfc5b2" roughness={0.95} />
      </mesh>

      {[-9.6, 9.6].map((x) => (
        <mesh key={x} rotation={[-Math.PI / 2, 0, 0]} position={[x, 0.005, 0]}>
          <planeGeometry args={[1.6, 32]} />
          <meshStandardMaterial color="#c4b59c" roughness={0.98} />
        </mesh>
      ))}

      <mesh position={[0, 0.025, 0]} receiveShadow>
        <boxGeometry args={[3.4, 0.05, 22.6]} />
        <meshStandardMaterial color="#c8ae85" roughness={0.95} />
      </mesh>
      <mesh position={[0, 0.052, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[1.8, 19.6]} />
        <meshStandardMaterial color="#d4bc96" roughness={0.96} />
      </mesh>

      {[-1, 1].map((dir) => {
        const bowlingZ = dir * 10.0;
        const poppingZ = dir * 8.78;
        return (
          <group key={dir}>
            <mesh position={[0, 0.058, bowlingZ]} rotation={[-Math.PI / 2, 0, 0]}>
              <planeGeometry args={[2.7, 0.08]} />
              <meshBasicMaterial color="#faf8f5" transparent opacity={0.86} />
            </mesh>
            <mesh position={[0, 0.058, poppingZ]} rotation={[-Math.PI / 2, 0, 0]}>
              <planeGeometry args={[3.25, 0.09]} />
              <meshBasicMaterial color="#faf8f5" transparent opacity={0.92} />
            </mesh>
            {[-1.34, 1.34].map((x) => (
              <mesh
                key={`ret-${x}`}
                position={[x, 0.058, dir * 9.55]}
                rotation={[-Math.PI / 2, 0, 0]}
              >
                <planeGeometry args={[0.07, 2.2]} />
                <meshBasicMaterial color="#faf8f5" transparent opacity={0.78} />
              </mesh>
            ))}
            {[-0.89, 0.89].map((x) => (
              <mesh
                key={`wide-${x}`}
                position={[x, 0.058, dir * 9.39]}
                rotation={[-Math.PI / 2, 0, 0]}
              >
                <planeGeometry args={[0.05, 1.24]} />
                <meshBasicMaterial color="#fde047" transparent opacity={0.75} />
              </mesh>
            ))}
          </group>
        );
      })}
    </group>
  );
}

/**
 * Tapered glowing ball trail + double-wave pitch bounce ripple ring (zero per-frame allocations).
 */
function DeliveryTrajectory({ ball, telemetry, progressRef }) {
  const outcomeColor = getOutcomeColor(ball);
  const pulseRingRef = useRef(null);
  const rippleOuterRef = useRef(null);
  const rippleInnerRef = useRef(null);
  const ballGroupRef = useRef(null);
  const landingRingRef = useRef(null);

  const fullPath = useMemo(() => {
    if (!ball || !telemetry) return [];
    const pts = [];
    const steps = 64;
    for (let i = 0; i <= steps; i += 1) {
      pts.push(sampleBallPosition(ball, telemetry, i / steps));
    }
    return pts;
  }, [ball, telemetry]);

  const taperedTrailGeo = useMemo(() => {
    if (!fullPath || fullPath.length < 2) return null;
    return buildTaperedTrailGeometry(fullPath, 68, 6, 0.068);
  }, [fullPath]);

  useEffect(() => {
    return () => {
      if (taperedTrailGeo) {
        taperedTrailGeo.dispose();
      }
    };
  }, [taperedTrailGeo]);

  useFrame(({ clock }) => {
    if (!ball || !telemetry) return;
    const p = progressRef.current;

    if (taperedTrailGeo && taperedTrailGeo.index) {
      const total = taperedTrailGeo.index.count;
      const rawCount = Math.floor(clamp(p, 0, 1) * total);
      const count = rawCount - (rawCount % 3);
      taperedTrailGeo.setDrawRange(0, count);
    }

    if (ballGroupRef.current) {
      const [x, y, z] = sampleBallPosition(ball, telemetry, p);
      ballGroupRef.current.position.set(x, y, z);
    }

    if (pulseRingRef.current) {
      const s = 1 + Math.sin(clock.getElapsedTime() * 4.5) * 0.14;
      pulseRingRef.current.scale.set(s, s, 1);
    }

    // Dual-wave expanding pitch bounce ripple ring at impact point (p >= 0.49)
    if (rippleOuterRef.current && rippleInnerRef.current) {
      const showRipple = p >= 0.49 && p <= 0.88;
      rippleOuterRef.current.visible = showRipple;
      rippleInnerRef.current.visible = showRipple && p >= 0.54;
      if (showRipple) {
        const u1 = clamp((p - 0.49) / 0.34, 0, 1);
        const s1 = 0.5 + u1 * 3.1;
        rippleOuterRef.current.scale.set(s1, s1, 1);
        rippleOuterRef.current.material.opacity = 0.8 * (1 - u1);

        const u2 = clamp((p - 0.54) / 0.32, 0, 1);
        const s2 = 0.4 + u2 * 2.2;
        rippleInnerRef.current.scale.set(s2, s2, 1);
        rippleInnerRef.current.material.opacity = 0.65 * (1 - u2);
      }
    }

    if (landingRingRef.current) {
      landingRingRef.current.visible = p > 0.72;
    }
  });

  if (!ball || !telemetry) return null;

  const initialPos = sampleBallPosition(ball, telemetry, progressRef.current);

  return (
    <group>
      <Line
        points={fullPath}
        color={outcomeColor}
        lineWidth={1.3}
        transparent
        opacity={0.22}
        dashed
        dashSize={0.35}
        gapSize={0.25}
      />

      {taperedTrailGeo && (
        <mesh geometry={taperedTrailGeo}>
          <meshBasicMaterial
            color={outcomeColor}
            transparent
            opacity={0.9}
            depthWrite={false}
            blending={THREE.AdditiveBlending}
          />
        </mesh>
      )}

      {/* Pitch bounce impact marker + dual ripple ring */}
      <group position={[telemetry.bounce_x, 0.068, telemetry.bounce_z]}>
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[0.16, 24]} />
          <meshBasicMaterial color={outcomeColor} transparent opacity={0.85} />
        </mesh>
        <mesh ref={pulseRingRef} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.22, 0.3, 28]} />
          <meshBasicMaterial color={outcomeColor} transparent opacity={0.55} />
        </mesh>
        <mesh ref={rippleOuterRef} visible={false} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.18, 0.28, 32]} />
          <meshBasicMaterial
            color={outcomeColor}
            transparent
            opacity={0.8}
            depthWrite={false}
            blending={THREE.AdditiveBlending}
          />
        </mesh>
        <mesh ref={rippleInnerRef} visible={false} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.14, 0.24, 32]} />
          <meshBasicMaterial
            color="#faf8f5"
            transparent
            opacity={0.65}
            depthWrite={false}
            blending={THREE.AdditiveBlending}
          />
        </mesh>
      </group>

      <mesh
        ref={landingRingRef}
        visible={false}
        position={[clamp(telemetry.target_x, -16, 16), 0.08, clamp(telemetry.target_z, -16, 15)]}
        rotation={[-Math.PI / 2, 0, 0]}
      >
        <ringGeometry args={[0.28, 0.46, 24]} />
        <meshBasicMaterial color={outcomeColor} transparent opacity={0.78} />
      </mesh>

      {/* Glowing tennis/cricket ball */}
      <group ref={ballGroupRef} position={initialPos}>
        <mesh castShadow>
          <sphereGeometry args={[0.15, 20, 20]} />
          <meshStandardMaterial
            color="#d9f99d"
            emissive={outcomeColor}
            emissiveIntensity={1.3}
            roughness={0.28}
          />
        </mesh>
        <mesh>
          <sphereGeometry args={[0.26, 14, 14]} />
          <meshBasicMaterial
            color={outcomeColor}
            transparent
            opacity={0.28}
            depthWrite={false}
            blending={THREE.AdditiveBlending}
          />
        </mesh>
        <pointLight color={outcomeColor} intensity={3.2} distance={5.5} />
      </group>
    </group>
  );
}

/**
 * Broadcast Camera Rig using THREE.MathUtils.damp for silky preset transitions,
 * dynamic ball-follow tracking during flight, and subtle impact camera shake on boundaries.
 */
function CameraRig({
  presetName,
  controlsRef,
  ball,
  telemetry,
  progressRef,
  isPlaying,
  reducedMotion,
}) {
  const { camera } = useThree();
  const userDraggingRef = useRef(false);
  const presetChangedRef = useRef(true);
  const desiredPosRef = useRef(new THREE.Vector3(...CAMERA_PRESETS.Broadcast.position));
  const desiredTargetRef = useRef(new THREE.Vector3(...CAMERA_PRESETS.Broadcast.target));
  const lastShakeRef = useRef(new THREE.Vector3(0, 0, 0));

  useEffect(() => {
    const preset = CAMERA_PRESETS[presetName] || CAMERA_PRESETS.Broadcast;
    desiredPosRef.current.set(...preset.position);
    desiredTargetRef.current.set(...preset.target);
    userDraggingRef.current = false;
    presetChangedRef.current = true;
  }, [presetName]);

  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) return;
    const onStart = () => {
      userDraggingRef.current = true;
      presetChangedRef.current = false;
    };
    controls.addEventListener("start", onStart);
    return () => {
      controls.removeEventListener("start", onStart);
    };
  }, [controlsRef]);

  useFrame(({ clock }, delta) => {
    const controls = controlsRef.current;
    if (!controls) return;
    const dt = Math.min(delta, 0.05);

    // Undo previous frame's subtle impact shake offset before damping
    if (lastShakeRef.current.lengthSq() > 0) {
      camera.position.sub(lastShakeRef.current);
      lastShakeRef.current.set(0, 0, 0);
    }

    const preset = CAMERA_PRESETS[presetName] || CAMERA_PRESETS.Broadcast;
    const p = progressRef.current;

    // Smoothly damp camera position on preset switch (yields immediately if user orbits)
    if (!userDraggingRef.current) {
      const posLambda = presetChangedRef.current ? 5.2 : 3.2;
      camera.position.x = THREE.MathUtils.damp(camera.position.x, preset.position[0], posLambda, dt);
      camera.position.y = THREE.MathUtils.damp(camera.position.y, preset.position[1], posLambda, dt);
      camera.position.z = THREE.MathUtils.damp(camera.position.z, preset.position[2], posLambda, dt);

      if (camera.position.distanceTo(desiredPosRef.current) < 0.05) {
        presetChangedRef.current = false;
      }

      // Dynamic ball-follow tracking during active flight (except Top-Down tactical view)
      let targetX = preset.target[0];
      let targetY = preset.target[1];
      let targetZ = preset.target[2];

      if (ball && telemetry && isPlaying && p > 0.04 && p < 0.96 && presetName !== "Top-Down") {
        const [bx, by, bz] = sampleBallPosition(ball, telemetry, p);
        const weight = presetName === "Broadcast" ? 0.34 : 0.22;
        targetX = lerp(targetX, clamp(bx, -6.5, 6.5), weight);
        targetY = lerp(targetY, clamp(by, 0.5, 4.2), weight * 0.8);
        targetZ = lerp(targetZ, clamp(bz, -8, 12), weight);
      }

      controls.target.x = THREE.MathUtils.damp(controls.target.x, targetX, 5.5, dt);
      controls.target.y = THREE.MathUtils.damp(controls.target.y, targetY, 5.5, dt);
      controls.target.z = THREE.MathUtils.damp(controls.target.z, targetZ, 5.5, dt);
    }

    // Subtle impact camera shake on boundaries (4/6) and wickets at contact (p: 0.62..0.80)
    if (ball && !reducedMotion && isPlaying && p >= 0.62 && p <= 0.8) {
      const batRuns = Number(ball.runs_off_bat || 0);
      const isBigImpact =
        Boolean(ball.is_wicket) || Boolean(ball.is_boundary) || batRuns >= 4;
      if (isBigImpact) {
        const decay = 1 - (p - 0.62) / 0.18;
        const amp = (ball.is_wicket || batRuns === 6 ? 0.18 : 0.11) * decay;
        const t = clock.getElapsedTime() * 52;
        lastShakeRef.current.set(
          Math.sin(t) * amp,
          Math.cos(t * 1.35) * amp * 0.75,
          0
        );
        camera.position.add(lastShakeRef.current);
      }
    }

    controls.update();
  });

  return null;
}

function AnimationDriver({
  hasBall,
  isPlaying,
  playbackSpeed,
  ballKey,
  progressRef,
  impactFiredRef,
  onImpactReached,
}) {
  useFrame((_, delta) => {
    if (!hasBall || !isPlaying) return;
    if (progressRef.current < 1) {
      const durationSec = 2.05;
      progressRef.current = Math.min(
        1,
        progressRef.current + (Math.min(delta, 0.08) * playbackSpeed) / durationSec
      );
    }
    if (progressRef.current >= 0.62 && impactFiredRef.current !== ballKey) {
      impactFiredRef.current = ballKey;
      onImpactReached(ballKey);
    }
  });

  return null;
}

function Pitch3DScene({
  ball,
  telemetry,
  progressRef,
  impactFiredRef,
  onImpactReached,
  isPlaying,
  playbackSpeed,
  cameraPreset,
  ballKey,
  reducedMotion,
}) {
  const controlsRef = useRef(null);

  return (
    <>
      <color attach="background" args={["#e8e0cf"]} />
      <fog attach="fog" args={["#e8e0cf", 34, 78]} />

      <ambientLight intensity={0.78} color="#fffdf7" />
      <directionalLight
        position={[14, 24, -12]}
        intensity={1.55}
        color="#fff9eb"
        castShadow
      />
      <directionalLight position={[-12, 14, 15]} intensity={0.55} color="#f5e3c3" />
      <hemisphereLight args={["#f7f2e7", "#b8a88d", 0.55]} />

      <GullyStreetAndChalkCreases />
      <MohallaBuildings />
      <FloatingDustParticles />

      <StreetLamp position={[-9.6, 0, -6.5]} facingX={1} />
      <StreetLamp position={[9.6, 0, 5.5]} facingX={-1} />

      <ArticulatedPlayersRig
        ball={ball}
        progressRef={progressRef}
        isPlaying={isPlaying}
        playbackSpeed={playbackSpeed}
      />

      <StumpSet
        zPosition={-10.0}
        isBatterEnd={false}
        isWicket={false}
        progressRef={progressRef}
      />
      <StumpSet
        zPosition={10.0}
        isBatterEnd={true}
        isWicket={Boolean(ball?.is_wicket)}
        progressRef={progressRef}
      />

      <DeliveryTrajectory
        ball={ball}
        telemetry={telemetry}
        progressRef={progressRef}
      />

      <CameraRig
        presetName={cameraPreset}
        controlsRef={controlsRef}
        ball={ball}
        telemetry={telemetry}
        progressRef={progressRef}
        isPlaying={isPlaying}
        reducedMotion={reducedMotion}
      />
      <OrbitControls
        ref={controlsRef}
        enablePan={false}
        enableDamping
        dampingFactor={0.07}
        minDistance={5}
        maxDistance={38}
        maxPolarAngle={Math.PI / 2 - 0.05}
      />
      <AnimationDriver
        hasBall={Boolean(ball && telemetry)}
        isPlaying={isPlaying}
        playbackSpeed={playbackSpeed}
        ballKey={ballKey}
        progressRef={progressRef}
        impactFiredRef={impactFiredRef}
        onImpactReached={onImpactReached}
      />
    </>
  );
}

/**
 * Lightweight 2D Gully Lane SVG view used when WebGL is unavailable,
 * prefers-reduced-motion is enabled, or user toggles "2D Lite Mode".
 */
function Pitch2DLiteView({ ball, telemetry, progress, notice }) {
  const outcomeColor = getOutcomeColor(ball);
  const toSvgX = (wx) => 220 + clamp(wx, -16, 16) * 10.2;
  const toSvgY = (wz) => 155 + clamp(wz, -16, 15) * 8.2;

  const fullPts = useMemo(() => {
    if (!ball || !telemetry) return "";
    const pts = [];
    for (let i = 0; i <= 32; i += 1) {
      const [wx, , wz] = sampleBallPosition(ball, telemetry, i / 32);
      pts.push(`${toSvgX(wx).toFixed(1)},${toSvgY(wz).toFixed(1)}`);
    }
    return pts.join(" ");
  }, [ball, telemetry]);

  const hasDelivery = Boolean(ball && telemetry);
  const [bx, by, bz] = hasDelivery
    ? sampleBallPosition(ball, telemetry, progress)
    : [0, 0, 0];
  const scatter =
    hasDelivery && ball.is_wicket && progress >= 0.58
      ? clamp((progress - 0.58) / 0.32, 0, 1)
      : 0;

  return (
    <div
      className="pitch-2d-fallback"
      role="img"
      aria-label="2D Indian gully cricket lane visualization"
    >
      <svg viewBox="0 0 440 310" className="pitch-2d-svg">
        <rect width="440" height="310" fill="#ede6d6" />
        <rect x="8" y="14" width="68" height="90" rx="4" fill="#c98562" stroke="#faf7f0" strokeWidth="1.5" />
        <rect x="8" y="114" width="68" height="92" rx="4" fill="#3a6650" stroke="#faf7f0" strokeWidth="1.5" />
        <rect x="8" y="216" width="68" height="80" rx="4" fill="#b84a27" stroke="#faf7f0" strokeWidth="1.5" />

        <rect x="364" y="14" width="68" height="95" rx="4" fill="#c49450" stroke="#faf7f0" strokeWidth="1.5" />
        <rect x="364" y="119" width="68" height="85" rx="4" fill="#b87654" stroke="#faf7f0" strokeWidth="1.5" />
        <rect x="364" y="214" width="68" height="82" rx="4" fill="#466957" stroke="#faf7f0" strokeWidth="1.5" />

        <rect x="84" y="10" width="272" height="290" rx="6" fill="#dfd5c3" stroke="#b9ab94" strokeWidth="2" />
        <rect x="192" y="64" width="56" height="182" rx="3" fill="#ccb186" stroke="#a68a5f" strokeWidth="1" />
        <line x1="190" y1="84" x2="250" y2="84" stroke="#ffffff" strokeWidth="2.2" strokeDasharray="4 2" />
        <line x1="190" y1="226" x2="250" y2="226" stroke="#ffffff" strokeWidth="2.2" strokeDasharray="4 2" />

        {[-6, 0, 6].map((dx) => (
          <circle key={`bs-${dx}`} cx={220 + dx} cy={74} r="2.3" fill="#183526" />
        ))}

        {[-6, 0, 6].map((dx, i) => (
          <circle
            key={`ts-${dx}`}
            cx={220 + dx + scatter * (i - 1) * 16}
            cy={237 + scatter * (i === 1 ? 16 : 8)}
            r={scatter > 0 ? 3 : 2.4}
            fill={scatter > 0 ? "#b84a27" : "#183526"}
          />
        ))}

        {hasDelivery ? (
          <>
            <polyline
              points={fullPts}
              fill="none"
              stroke={outcomeColor}
              strokeWidth="2.6"
              strokeDasharray="6 4"
              strokeOpacity="0.95"
            />
            <circle
              cx={toSvgX(telemetry.bounce_x)}
              cy={toSvgY(telemetry.bounce_z)}
              r="7"
              fill={outcomeColor}
              fillOpacity="0.28"
              stroke={outcomeColor}
              strokeWidth="1.8"
            />
            <circle
              cx={toSvgX(bx)}
              cy={toSvgY(bz)}
              r={clamp(5.2 + by * 0.45, 5, 9)}
              fill="#b84a27"
              stroke="#ffffff"
              strokeWidth="2"
            />
          </>
        ) : (
          <text
            x="220"
            y="158"
            textAnchor="middle"
            fill="#183526"
            fontSize="13"
            fontWeight="700"
          >
            Awaiting First Delivery
          </text>
        )}
      </svg>
      {notice && <div className="pitch-2d-notice">{notice}</div>}
    </div>
  );
}

export default function Pitch3DCanvas({
  balls = [],
  activeBall = null,
  activeSeq = null,
  liveSeq = 0,
  followLive = true,
  isPlaying = true,
  playbackSpeed = 1,
  cameraPreset = "Broadcast",
  replayTrigger = 0,
  onSelectSeq,
  onRewind,
  onTogglePlay,
  onChangeSpeed,
  onChangeCameraPreset,
  onJumpToLive,
}) {
  const [liteMode, setLiteMode] = useState(false);
  const [webglAvailable, setWebglAvailable] = useState(true);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [webglError, setWebglError] = useState(false);
  const [liteProgress, setLiteProgress] = useState(0);
  const [eventBanner, setEventBanner] = useState(null);

  const progressRef = useRef(0);
  const impactFiredRef = useRef("");
  const firedConfettiRef = useRef("");
  const prevIsPlayingRef = useRef(isPlaying);
  const activeBallRef = useRef(activeBall);
  const bannerTimerRef = useRef(null);

  activeBallRef.current = activeBall;

  const ballKey = activeBall ? `${activeBall.seq}:${replayTrigger}` : "empty";
  const telemetry = useMemo(() => resolveBallTelemetry(activeBall), [activeBall]);
  const outcomeColor = getOutcomeColor(activeBall);
  const chip = activeBall ? formatBallChip(activeBall) : null;

  useEffect(() => {
    const hasGl = detectWebGLSupport();
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    setWebglAvailable(hasGl);
    setReducedMotion(Boolean(prefersReduced));
    if (!hasGl || prefersReduced) {
      setLiteMode(true);
    }
    return () => {
      if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    };
  }, []);

  const triggerCelebrationForBall = useCallback(
    (ballObj, key) => {
      if (!ballObj || firedConfettiRef.current === key) return;
      const banner = getBroadcastBanner(ballObj);
      if (banner) {
        setEventBanner({ ...banner, key });
        if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
        bannerTimerRef.current = setTimeout(
          () => setEventBanner(null),
          banner.variant === "dot" ? 1350 : 2100
        );
      }

      if (reducedMotion) return;
      const batRuns = Number(ballObj.runs_off_bat || 0);
      const isBoundary = Boolean(ballObj.is_boundary || batRuns >= 4);
      const isWicket = Boolean(ballObj.is_wicket);
      if (!isWicket && !isBoundary) return;

      firedConfettiRef.current = key;
      if (isWicket) {
        confetti({
          particleCount: 95,
          spread: 76,
          startVelocity: 40,
          origin: { x: 0.35, y: 0.45 },
          colors: ["#B84A27", "#C48318", "#183526", "#FAF7F0"],
        });
      } else if (batRuns === 6) {
        confetti({
          particleCount: 72,
          angle: 60,
          spread: 64,
          origin: { x: 0.14, y: 0.56 },
          colors: ["#C48318", "#B84A27", "#183526", "#F2ECE1"],
        });
        confetti({
          particleCount: 72,
          angle: 120,
          spread: 64,
          origin: { x: 0.56, y: 0.56 },
          colors: ["#C48318", "#B84A27", "#183526", "#F2ECE1"],
        });
      } else {
        confetti({
          particleCount: 65,
          spread: 68,
          startVelocity: 34,
          origin: { x: 0.35, y: 0.52 },
          colors: ["#C48318", "#183526", "#B84A27"],
        });
      }
    },
    [reducedMotion]
  );

  const handleImpactReached = useCallback(
    (key) => {
      triggerCelebrationForBall(activeBallRef.current, key);
    },
    [triggerCelebrationForBall]
  );

  useEffect(() => {
    setEventBanner(null);
    if (!activeBall) {
      progressRef.current = 0;
      impactFiredRef.current = "";
      setLiteProgress(0);
      return;
    }
    const nextProgress = reducedMotion ? 1 : 0;
    progressRef.current = nextProgress;
    impactFiredRef.current = "";
    setLiteProgress(nextProgress);
  }, [ballKey, activeBall, reducedMotion]);

  useEffect(() => {
    const wasPlaying = prevIsPlayingRef.current;
    prevIsPlayingRef.current = isPlaying;
    if (!wasPlaying && isPlaying && activeBall && !reducedMotion) {
      if (progressRef.current >= 0.99) {
        progressRef.current = 0;
        impactFiredRef.current = "";
        firedConfettiRef.current = "";
        setLiteProgress(0);
      }
    }
  }, [isPlaying, activeBall, reducedMotion]);

  useEffect(() => {
    if (!liteMode || !isPlaying || !activeBall || reducedMotion) return;
    let rafId = null;
    let lastTime = performance.now();

    const step = (now) => {
      const dt = Math.min((now - lastTime) / 1000, 0.08);
      lastTime = now;
      if (progressRef.current < 1) {
        const next = Math.min(1, progressRef.current + (dt * playbackSpeed) / 1.85);
        progressRef.current = next;
        setLiteProgress(next);
        if (next >= 0.62 && impactFiredRef.current !== ballKey) {
          impactFiredRef.current = ballKey;
          triggerCelebrationForBall(activeBallRef.current, ballKey);
        }
        rafId = requestAnimationFrame(step);
      }
    };

    rafId = requestAnimationFrame(step);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [liteMode, isPlaying, activeBall, playbackSpeed, ballKey, reducedMotion, triggerCelebrationForBall]);

  const maxSeq = balls.length > 0 ? Number(balls[balls.length - 1].seq) : 0;
  const activeIndex = useMemo(() => {
    if (balls.length === 0 || !activeBall) return 0;
    const found = balls.findIndex((b) => Number(b.seq) === Number(activeBall.seq));
    return found >= 0 ? found : balls.length - 1;
  }, [balls, activeBall]);

  const currentScrubSeq = activeBall ? Number(activeBall.seq) : 0;
  const unreadLiveCount =
    !followLive && liveSeq > currentScrubSeq ? liveSeq - currentScrubSeq : 0;
  const showJumpToLive = Boolean(activeBall) && (!followLive || !isPlaying);

  const overLabel = activeBall
    ? `${Math.max(0, Number(activeBall.over) - 1)}.${activeBall.ball_in_over}`
    : "0.0";

  const liteFallbackNotice = !webglAvailable
    ? "WebGL unavailable — running 2D Gully Mode"
    : webglError
    ? "3D context reset — running 2D Gully Mode"
    : reducedMotion
    ? "Reduced motion enabled — 2D Gully Mode"
    : null;

  return (
    <section
      className="pitch-stage-card"
      aria-label="Interactive 3D Mohalla Gully Pitch and Replay Deck"
    >
      {/* 3D / 2D Mohalla Lane Viewport */}
      <div className="pitch-viewport">
        {/* Clean Top Corner Status (No overlapping bottom labels inside canvas) */}
        <div className="pitch-hud-top">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "0.45rem",
              flexWrap: "wrap",
              minWidth: 0,
            }}
          >
            {!activeBall ? (
              <span className="badge badge-slate">Awaiting First Delivery</span>
            ) : (
              <>
                <span className={`badge ${followLive ? "badge-live" : "badge-amber"}`}>
                  <span className="pulse-dot" />
                  {followLive ? "3D Live" : `Replay #${currentScrubSeq}`}
                </span>
                <span
                  className="pitch-outcome-pill"
                  style={{ borderColor: outcomeColor, color: outcomeColor }}
                >
                  {chip && <strong>{chip.label}</strong>}
                  <span>{getDeliveryLabel(activeBall)}</span>
                </span>
              </>
            )}
          </div>

          <button
            type="button"
            className="btn btn-sm btn-ghost pitch-hud-toggle"
            onClick={() => {
              if (!webglAvailable && liteMode) return;
              setWebglError(false);
              setLiteMode((prev) => !prev);
            }}
            disabled={!webglAvailable && liteMode}
            title={
              !webglAvailable
                ? "WebGL is not supported by this browser/device"
                : "Switch between interactive 3D mohalla lane and 2D Lite SVG pitch"
            }
          >
            {liteMode ? "3D View" : "2D Lite Mode"}
          </button>
        </div>

        {/* Spring-Eased Broadcast Event Banner (SIX / FOUR / WICKET / DOT) */}
        {eventBanner && (
          <div
            key={eventBanner.key}
            className={`broadcast-event-banner banner-${eventBanner.variant}`}
            role="status"
            aria-live="assertive"
          >
            <span className="banner-tag">{eventBanner.tag}</span>
            <div className="banner-copy">
              <span className="banner-title">{eventBanner.title}</span>
              <span className="banner-sub">{eventBanner.subtitle}</span>
            </div>
          </div>
        )}

        {liteMode || webglError || !webglAvailable ? (
          <Pitch2DLiteView
            ball={activeBall}
            telemetry={telemetry}
            progress={liteProgress}
            notice={liteFallbackNotice}
          />
        ) : (
          <PitchCanvasErrorBoundary
            onError={() => setWebglError(true)}
            fallback={
              <Pitch2DLiteView
                ball={activeBall}
                telemetry={telemetry}
                progress={liteProgress}
                notice="WebGL context lost — switched to 2D Gully Mode"
              />
            }
          >
            <Canvas
              shadows={{ type: THREE.PCFShadowMap }}
              dpr={[1, 2]}
              camera={{
                position: CAMERA_PRESETS.Broadcast.position,
                fov: 45,
                near: 0.1,
                far: 150,
              }}
              onCreated={({ gl }) => {
                gl.domElement.addEventListener("webglcontextlost", (e) => {
                  e.preventDefault();
                  setWebglError(true);
                });
              }}
            >
              <Pitch3DScene
                ball={activeBall}
                telemetry={telemetry}
                progressRef={progressRef}
                impactFiredRef={impactFiredRef}
                onImpactReached={handleImpactReached}
                isPlaying={isPlaying}
                playbackSpeed={playbackSpeed}
                cameraPreset={cameraPreset}
                ballKey={ballKey}
                reducedMotion={reducedMotion}
              />
            </Canvas>
          </PitchCanvasErrorBoundary>
        )}
      </div>

      {/* Dedicated Non-Overlapping Control & Readout Strip Below the Canvas */}
      <div className="ps-replay-deck" aria-label="Replay, camera, and speed readout controls">
        {/* Matchup & Speed/Delivery Readout Row */}
        <div className="ps-readout-bar">
          <div className="matchup-readout">
            {activeBall ? (
              <>
                <span className="matchup-over">Ov {overLabel}</span>
                <span className="matchup-sep">•</span>
                <span>
                  {activeBall.bowler} to <strong>{activeBall.batter}</strong>
                </span>
              </>
            ) : (
              <span>Awaiting First Delivery</span>
            )}
          </div>

          <div className="speed-gun-box" aria-live="polite">
            <span className="speed-gun-label">Speed Gun</span>
            <span className="speed-gun-val">
              {telemetry ? (
                <>
                  <RollingNumber value={telemetry.speed_kmh.toFixed(1)} /> km/h
                  <span className="speed-gun-sep">•</span>
                  <span className="speed-gun-type">{telemetry.delivery_type}</span>
                </>
              ) : (
                <>
                  -- km/h
                  <span className="speed-gun-sep">•</span>
                  <span className="speed-gun-type">Ready</span>
                </>
              )}
            </span>
          </div>
        </div>

        {/* Camera Presets Row */}
        <div className="ps-deck-row">
          <div className="ps-camera-group" role="group" aria-label="3D camera presets">
            {PRESET_NAMES.map((preset) => (
              <button
                key={preset}
                type="button"
                className={`ps-pill-btn ${cameraPreset === preset ? "active" : ""}`}
                onClick={() => onChangeCameraPreset?.(preset)}
                disabled={liteMode}
                aria-pressed={cameraPreset === preset}
              >
                {preset}
              </button>
            ))}
          </div>

          <span className="seq-scrubber-meta">
            Delivery {currentScrubSeq} of {maxSeq}
          </span>
        </div>

        {/* Playback Transport & Sequence Scrubber Row */}
        <div className="ps-deck-row ps-transport-row">
          <div className="ps-transport-btns">
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={onRewind}
              disabled={balls.length === 0}
              aria-label="Rewind to previous delivery"
              title="Rewind one ball"
            >
              Rewind
            </button>
            <button
              type="button"
              className={`btn btn-sm ${isPlaying ? "" : "btn-amber"}`}
              onClick={onTogglePlay}
              disabled={!activeBall}
              aria-label={
                isPlaying ? "Pause delivery animation" : "Play delivery animation"
              }
            >
              {isPlaying ? "Pause" : "Play"}
            </button>

            <div className="ps-speed-toggle" role="group" aria-label="Replay speed">
              {[0.25, 1].map((spd) => (
                <button
                  key={spd}
                  type="button"
                  className={`ps-pill-btn ${playbackSpeed === spd ? "active" : ""}`}
                  onClick={() => onChangeSpeed?.(spd)}
                  aria-pressed={playbackSpeed === spd}
                >
                  {spd}x
                </button>
              ))}
            </div>
          </div>

          <div className="seq-scrubber-wrap">
            <label htmlFor="seq-scrubber-slider" className="skip-link">
              Scrub delivery sequence timeline
            </label>
            <input
              id="seq-scrubber-slider"
              type="range"
              className="seq-scrubber"
              min={0}
              max={Math.max(0, balls.length - 1)}
              step={1}
              value={activeIndex}
              disabled={balls.length <= 1}
              onChange={(e) => {
                const target = balls[Number(e.target.value)];
                if (target) {
                  onSelectSeq?.(Number(target.seq));
                }
              }}
              aria-label="Scrub delivery sequence timeline"
            />
          </div>

          {showJumpToLive && (
            <button
              type="button"
              className="btn btn-sm jump-live-btn"
              onClick={onJumpToLive}
            >
              <span className="pulse-dot" />
              Jump to Live
              {unreadLiveCount > 0 ? ` (+${unreadLiveCount})` : ""}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
