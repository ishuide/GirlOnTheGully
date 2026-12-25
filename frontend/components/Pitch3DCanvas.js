"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { Line, OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import confetti from "canvas-confetti";
import { formatBallChip } from "../lib/scoreboard";

const CAMERA_PRESETS = {
  Broadcast: {
    position: [4.6, 8.4, -19.2],
    target: [0, 0.8, 3.2],
  },
  Bowler: {
    position: [0.45, 2.35, -13.4],
    target: [0, 0.9, 8.5],
  },
  Keeper: {
    position: [0.35, 2.05, 14.8],
    target: [0, 0.9, -2.0],
  },
  "Top-Down": {
    position: [0.01, 28.5, 0.4],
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
      const angle = (seededUnit(seq * 11.1) - 0.5) * Math.PI * 1.5;
      targetX = Number((21 * Math.sin(angle)).toFixed(2));
      targetZ = Number((8.8 - 21 * Math.cos(angle)).toFixed(2));
    } else if (runsOffBat === 4) {
      const angle = (seededUnit(seq * 9.7) - 0.5) * Math.PI * 1.6;
      targetX = Number((17 * Math.sin(angle)).toFixed(2));
      targetZ = Number((8.8 - 17 * Math.cos(angle)).toFixed(2));
    } else if (isWicket && ball.wicket_type === "caught") {
      targetX = (seq % 2 === 0 ? 1 : -1) * 8.2;
      targetZ = -1.5;
    } else if (runsOffBat > 0) {
      targetX = (seq % 2 === 0 ? 1 : -1) * (5 + seededUnit(seq) * 4);
      targetZ = 1.5 + seededUnit(seq * 2.3) * 6;
    } else {
      targetX = bounceX;
      targetZ = extraType === "wide" ? 13.4 : 11.6;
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
  if (!ball) return "#c7b68a";
  if (ball.is_wicket) return "#ef4444";
  const batRuns = Number(ball.runs_off_bat || 0);
  if (batRuns === 6) return "#F3E5AB";
  if (batRuns === 4 || ball.is_boundary) return "#9D7215";
  if (ball.extra_type === "wide" || ball.extra_type === "no_ball") return "#8B640E";
  if (Number(ball.runs || 0) > 0) return "#4ade80";
  return "#c7b68a";
}

function getDeliveryLabel(ball) {
  if (!ball) return "Awaiting First Delivery";
  if (ball.is_wicket) return `WICKET! ${(ball.wicket_type || "OUT").toUpperCase()}`;
  const batRuns = Number(ball.runs_off_bat || 0);
  if (ball.extra_type === "no_ball" && batRuns >= 4) return `NO BALL & ${batRuns}!`;
  if (ball.extra_type === "no_ball") return "NO BALL • FREE HIT";
  if (ball.extra_type === "wide") return "WIDE BALL";
  if (batRuns === 6) return "MAXIMUM • SIX!";
  if (batRuns === 4) return "BOUNDARY • FOUR!";
  if (Number(ball.runs || 0) === 0) return "DOT BALL";
  return `${ball.runs} RUN${Number(ball.runs) === 1 ? "" : "S"}`;
}

/**
 * Compute exact 3D ball position [x, y, z] for animation progress t in [0, 1].
 * Pitch runs along Z from bowler end (-10.0) to batter end (+10.0).
 */
function sampleBallPosition(ball, telemetry, t) {
  const clamped = clamp(t, 0, 1);
  const seq = Number(ball?.seq || 1);
  const releaseX = seq % 2 === 0 ? 0.55 : -0.55;
  const releaseY = 2.08;
  const releaseZ = -9.6;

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

  // Segment 1: Bowler release -> Pitch bounce (0..0.50)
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

  // Segment 2: Pitch bounce -> Batter / stump impact (0.50..0.64)
  if (clamped <= 0.64) {
    const u = (clamped - 0.5) / 0.14;
    const x = lerp(bounceX, contactX, u);
    const z = lerp(bounceZ, contactZ, u);
    const y = lerp(bounceY, contactY, Math.sin(u * Math.PI * 0.5));
    return [x, Math.max(0.12, y), z];
  }

  // Segment 3: Contact -> Outcome destination (0.64..1.0)
  const u = (clamped - 0.64) / 0.36;
  const targetX = telemetry.target_x;
  const targetZ = telemetry.target_z;
  const batRuns = Number(ball?.runs_off_bat || 0);
  const isWicket = Boolean(ball?.is_wicket);

  const x = lerp(contactX, targetX, u);
  const z = lerp(contactZ, targetZ, u);

  let y;
  if (batRuns === 6) {
    y = lerp(contactY, 1.35, u) + Math.sin(u * Math.PI) * 9.2;
  } else if (isWicket && ball?.wicket_type === "caught") {
    y = lerp(contactY, 1.2, u) + Math.sin(u * Math.PI) * 6.8;
  } else if (isWicket && ball?.wicket_type === "bowled") {
    y = lerp(contactY, 0.24, u) + Math.sin(u * Math.PI) * 0.85;
  } else if (isWicket && ball?.wicket_type === "lbw") {
    y = lerp(contactY, 0.28, u) + Math.sin(u * Math.PI) * 0.35;
  } else if (batRuns === 4 || telemetry.is_boundary) {
    y =
      lerp(contactY, 0.14, Math.min(1, u * 1.4)) +
      Math.abs(Math.sin(u * Math.PI * 2.5)) * 0.32 * (1 - u);
  } else if (batRuns > 0) {
    y =
      lerp(contactY, 0.15, Math.min(1, u * 1.3)) +
      Math.sin(u * Math.PI) * 0.9 * (1 - u * 0.5);
  } else {
    y = lerp(contactY, 0.22, u) + Math.sin(u * Math.PI) * 0.22;
  }

  return [x, Math.max(0.11, y), z];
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

function FloodlightTower({ position }) {
  const [px, , pz] = position;
  const angleY = Math.atan2(-px, -pz);

  return (
    <group position={[px, 0, pz]} rotation={[0, angleY, 0]}>
      {/* Vertical mast */}
      <mesh position={[0, 8.5, 0]}>
        <cylinderGeometry args={[0.16, 0.34, 17, 8]} />
        <meshStandardMaterial color="#8B640E" metalness={0.65} roughness={0.38} />
      </mesh>
      {/* Head frame */}
      <mesh position={[0, 17.2, 0.35]} rotation={[0.42, 0, 0]}>
        <boxGeometry args={[3.8, 1.55, 0.4]} />
        <meshStandardMaterial color="#171717" metalness={0.5} roughness={0.5} />
      </mesh>
      {/* Glowing floodlight lamp bank */}
      <mesh position={[0, 17.2, 0.58]} rotation={[0.42, 0, 0]}>
        <planeGeometry args={[3.4, 1.2]} />
        <meshBasicMaterial color="#F3E5AB" side={THREE.DoubleSide} />
      </mesh>
      {/* Subtle volumetric light beam toward pitch center */}
      <mesh position={[0, 9.6, 8.2]} rotation={[-0.78, 0, 0]}>
        <coneGeometry args={[7.4, 22, 20, 1, true]} />
        <meshBasicMaterial
          color="#F3E5AB"
          transparent
          opacity={0.048}
          depthWrite={false}
          side={THREE.DoubleSide}
          blending={THREE.AdditiveBlending}
        />
      </mesh>
    </group>
  );
}

const STUMP_UPRIGHT_COLOR = new THREE.Color("#F8F7F2");
const STUMP_HIT_COLOR = new THREE.Color("#ff6b6b");
const BAIL_UPRIGHT_COLOR = new THREE.Color("#F3E5AB");
const BAIL_HIT_COLOR = new THREE.Color("#F3E5AB");
const EMISSIVE_IDLE_COLOR = new THREE.Color("#9D7215");
const EMISSIVE_HIT_COLOR = new THREE.Color("#ef4444");

/**
 * Stumps & bails animated directly via refs inside useFrame (zero React re-renders per frame).
 */
function StumpSet({ zPosition, isBatterEnd, isWicket, progressRef }) {
  const stumpRefs = useRef([null, null, null]);
  const bail1Ref = useRef(null);
  const bail2Ref = useRef(null);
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
        x: -0.115 + scatter * -0.18,
        y: 0.39 - scatter * 0.04,
        z: zPosition + scatter * 0.36,
        rotX: scatter * 0.62,
        rotZ: scatter * 0.42,
      },
      {
        x: 0 + scatter * 0.06,
        y: 0.39 - scatter * 0.08,
        z: zPosition + scatter * 0.72,
        rotX: scatter * 1.18,
        rotZ: scatter * -0.22,
      },
      {
        x: 0.115 + scatter * 0.22,
        y: 0.39 - scatter * 0.02,
        z: zPosition + scatter * 0.28,
        rotX: scatter * 0.34,
        rotZ: scatter * -0.46,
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
        mat.emissiveIntensity = hitFlash ? 1.5 : 0.16;
      }
    }

    if (bail1Ref.current) {
      bail1Ref.current.position.set(
        -0.06 - scatter * 0.68,
        0.8 + Math.sin(scatter * Math.PI) * 1.15 - scatter * 0.55,
        zPosition + scatter * 1.15
      );
      bail1Ref.current.rotation.set(
        scatter * 4.2,
        scatter * 2.1,
        Math.PI / 2 + scatter * 3.5
      );
      const mat = bail1Ref.current.material;
      if (mat) {
        mat.color.copy(hitFlash ? BAIL_HIT_COLOR : BAIL_UPRIGHT_COLOR);
        mat.emissive.copy(hitFlash ? EMISSIVE_HIT_COLOR : EMISSIVE_IDLE_COLOR);
        mat.emissiveIntensity = hitFlash ? 1.8 : 0.35;
      }
    }

    if (bail2Ref.current) {
      bail2Ref.current.position.set(
        0.06 + scatter * 0.76,
        0.8 + Math.sin(scatter * Math.PI) * 1.45 - scatter * 0.52,
        zPosition + scatter * 0.92
      );
      bail2Ref.current.rotation.set(
        scatter * -3.6,
        scatter * 3.2,
        Math.PI / 2 - scatter * 2.8
      );
      const mat = bail2Ref.current.material;
      if (mat) {
        mat.color.copy(hitFlash ? BAIL_HIT_COLOR : BAIL_UPRIGHT_COLOR);
        mat.emissive.copy(hitFlash ? EMISSIVE_HIT_COLOR : EMISSIVE_IDLE_COLOR);
        mat.emissiveIntensity = hitFlash ? 1.8 : 0.35;
      }
    }

    if (ringRef.current) {
      ringRef.current.visible = hitFlash;
      if (hitFlash) {
        const s = 1 + scatter * 2.2;
        ringRef.current.scale.set(s, s, 1);
        ringRef.current.material.opacity = 0.75 * (1 - scatter);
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
            color="#F8F7F2"
            emissive="#9D7215"
            emissiveIntensity={0.16}
            roughness={0.3}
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
          color="#F3E5AB"
          emissive="#9D7215"
          emissiveIntensity={0.35}
        />
      </mesh>
      <mesh
        ref={bail2Ref}
        position={[0.06, 0.8, zPosition]}
        rotation={[0, 0, Math.PI / 2]}
      >
        <cylinderGeometry args={[0.014, 0.014, 0.115, 8]} />
        <meshStandardMaterial
          color="#F3E5AB"
          emissive="#9D7215"
          emissiveIntensity={0.35}
        />
      </mesh>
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
          opacity={0.75}
          side={THREE.DoubleSide}
        />
      </mesh>
    </group>
  );
}

function PitchGroundAndCreases() {
  return (
    <group>
      {/* Night-match stadium surround */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.04, 0]} receiveShadow>
        <planeGeometry args={[120, 120]} />
        <meshStandardMaterial color="#171717" roughness={0.95} />
      </mesh>

      {/* Main turf (Patch of Land #1E470C) */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.01, 0]} receiveShadow>
        <circleGeometry args={[26.5, 64]} />
        <meshStandardMaterial color="#1E470C" roughness={0.9} />
      </mesh>

      {/* Subtle mowed outfield concentric rings (Bright Nori #275912 & deep turf) */}
      {[5.5, 10.5, 15.5, 21].map((r, idx) => (
        <mesh
          key={r}
          rotation={[-Math.PI / 2, 0, 0]}
          position={[0, -0.004, 0]}
          receiveShadow
        >
          <ringGeometry args={[r - 1.35, r, 64]} />
          <meshStandardMaterial
            color={idx % 2 === 0 ? "#275912" : "#183909"}
            roughness={0.92}
          />
        </mesh>
      ))}

      {/* 30-yard inner circle thin line */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.005, 0]}>
        <ringGeometry args={[11.4, 11.48, 64]} />
        <meshBasicMaterial color="#e2e8f0" transparent opacity={0.28} />
      </mesh>

      {/* Boundary rope ring */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.08, 0]}>
        <torusGeometry args={[18.5, 0.11, 10, 96]} />
        <meshStandardMaterial
          color="#9D7215"
          emissive="#9D7215"
          emissiveIntensity={0.5}
          roughness={0.35}
        />
      </mesh>

      {/* Night stadium bowl rim */}
      <mesh position={[0, 1.35, 0]}>
        <cylinderGeometry args={[27.2, 26.8, 2.7, 64, 1, true]} />
        <meshStandardMaterial
          color="#1f241c"
          side={THREE.BackSide}
          roughness={0.9}
        />
      </mesh>
      {/* Glowing stadium LED ribbon around perimeter */}
      <mesh rotation={[Math.PI / 2, 0, 0]} position={[0, 0.9, 0]}>
        <torusGeometry args={[26.75, 0.06, 8, 96]} />
        <meshBasicMaterial color="#F3E5AB" transparent opacity={0.58} />
      </mesh>

      {/* Clay batting pitch strip */}
      <mesh position={[0, 0.03, 0]} receiveShadow>
        <boxGeometry args={[3.2, 0.06, 22.8]} />
        <meshStandardMaterial color="#b59268" roughness={0.95} />
      </mesh>
      {/* Worn center strip detail */}
      <mesh position={[0, 0.062, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[1.6, 19.8]} />
        <meshStandardMaterial color="#c4a278" roughness={0.96} />
      </mesh>

      {/* Creases at bowler end (-10) and batter end (+10) */}
      {[-1, 1].map((dir) => {
        const bowlingZ = dir * 10.0;
        const poppingZ = dir * 8.78;
        return (
          <group key={dir}>
            {/* Bowling crease */}
            <mesh position={[0, 0.066, bowlingZ]} rotation={[-Math.PI / 2, 0, 0]}>
              <planeGeometry args={[2.64, 0.06]} />
              <meshBasicMaterial color="#f8fafc" transparent opacity={0.92} />
            </mesh>
            {/* Popping crease */}
            <mesh position={[0, 0.066, poppingZ]} rotation={[-Math.PI / 2, 0, 0]}>
              <planeGeometry args={[3.16, 0.06]} />
              <meshBasicMaterial color="#f8fafc" transparent opacity={0.95} />
            </mesh>
            {/* Return creases & wide guidelines */}
            {[-1.32, 1.32].map((x) => (
              <mesh
                key={`ret-${x}`}
                position={[x, 0.066, dir * 9.55]}
                rotation={[-Math.PI / 2, 0, 0]}
              >
                <planeGeometry args={[0.06, 2.2]} />
                <meshBasicMaterial color="#f8fafc" transparent opacity={0.85} />
              </mesh>
            ))}
            {[-0.89, 0.89].map((x) => (
              <mesh
                key={`wide-${x}`}
                position={[x, 0.066, dir * 9.39]}
                rotation={[-Math.PI / 2, 0, 0]}
              >
                <planeGeometry args={[0.04, 1.24]} />
                <meshBasicMaterial color="#fde68a" transparent opacity={0.65} />
              </mesh>
            ))}
          </group>
        );
      })}
    </group>
  );
}

/**
 * Zero-allocation 60fps trajectory renderer using a pre-built TubeGeometry with setDrawRange.
 */
function DeliveryTrajectory({ ball, telemetry, progressRef }) {
  const outcomeColor = getOutcomeColor(ball);
  const pulseRingRef = useRef(null);
  const ballGroupRef = useRef(null);
  const landingRingRef = useRef(null);
  const trailMeshRef = useRef(null);

  const fullPath = useMemo(() => {
    if (!ball || !telemetry) return [];
    const pts = [];
    const steps = 64;
    for (let i = 0; i <= steps; i += 1) {
      pts.push(sampleBallPosition(ball, telemetry, i / steps));
    }
    return pts;
  }, [ball, telemetry]);

  const tubeGeometry = useMemo(() => {
    if (!fullPath || fullPath.length < 2) return null;
    const vectors = fullPath.map(([x, y, z]) => new THREE.Vector3(x, y, z));
    const curve = new THREE.CatmullRomCurve3(vectors);
    const geo = new THREE.TubeGeometry(curve, 72, 0.048, 6, false);
    geo.setDrawRange(0, 0);
    return geo;
  }, [fullPath]);

  useEffect(() => {
    return () => {
      if (tubeGeometry) {
        tubeGeometry.dispose();
      }
    };
  }, [tubeGeometry]);

  useFrame(({ clock }) => {
    if (!ball || !telemetry) return;
    const p = progressRef.current;

    // Update thick glowing trajectory tube draw range (rounded to triangle multiple of 3)
    if (tubeGeometry && tubeGeometry.index) {
      const total = tubeGeometry.index.count;
      const rawCount = Math.floor(clamp(p, 0, 1) * total);
      const count = rawCount - (rawCount % 3);
      tubeGeometry.setDrawRange(0, count);
    }

    // Update cricket ball position smoothly
    if (ballGroupRef.current) {
      const [x, y, z] = sampleBallPosition(ball, telemetry, p);
      ballGroupRef.current.position.set(x, y, z);
    }

    // Pulse pitch bounce marker
    if (pulseRingRef.current) {
      const s = 1 + Math.sin(clock.getElapsedTime() * 4.5) * 0.14;
      pulseRingRef.current.scale.set(s, s, 1);
    }

    // Toggle landing destination ring near end of flight
    if (landingRingRef.current) {
      landingRingRef.current.visible = p > 0.72;
    }
  });

  if (!ball || !telemetry) return null;

  const initialPos = sampleBallPosition(ball, telemetry, progressRef.current);

  return (
    <group>
      {/* Subtle full trajectory preview guide */}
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

      {/* Active thick glowing 3D ribbon trail (zero per-frame allocations) */}
      {tubeGeometry && (
        <mesh ref={trailMeshRef} geometry={tubeGeometry}>
          <meshBasicMaterial
            color={outcomeColor}
            transparent
            opacity={0.92}
            depthWrite={false}
          />
        </mesh>
      )}

      {/* Pitch bounce marker */}
      <group position={[telemetry.bounce_x, 0.075, telemetry.bounce_z]}>
        <mesh rotation={[-Math.PI / 2, 0, 0]}>
          <circleGeometry args={[0.17, 24]} />
          <meshBasicMaterial color={outcomeColor} transparent opacity={0.85} />
        </mesh>
        <mesh ref={pulseRingRef} rotation={[-Math.PI / 2, 0, 0]}>
          <ringGeometry args={[0.24, 0.33, 28]} />
          <meshBasicMaterial color={outcomeColor} transparent opacity={0.55} />
        </mesh>
      </group>

      {/* Landing destination ring once ball reaches flight end */}
      <mesh
        ref={landingRingRef}
        visible={false}
        position={[telemetry.target_x, 0.09, telemetry.target_z]}
        rotation={[-Math.PI / 2, 0, 0]}
      >
        <ringGeometry args={[0.28, 0.45, 24]} />
        <meshBasicMaterial color={outcomeColor} transparent opacity={0.75} />
      </mesh>

      {/* Animated cricket ball + subtle local glow */}
      <group ref={ballGroupRef} position={initialPos}>
        <mesh castShadow>
          <sphereGeometry args={[0.145, 20, 20]} />
          <meshStandardMaterial
            color="#dc2626"
            emissive={outcomeColor}
            emissiveIntensity={1.15}
            roughness={0.25}
          />
        </mesh>
        <mesh>
          <sphereGeometry args={[0.24, 14, 14]} />
          <meshBasicMaterial
            color={outcomeColor}
            transparent
            opacity={0.25}
            depthWrite={false}
          />
        </mesh>
        <pointLight color={outcomeColor} intensity={3.2} distance={5.5} />
      </group>
    </group>
  );
}

function CameraRig({ presetName, controlsRef }) {
  const { camera } = useThree();
  const isTransitioningRef = useRef(true);
  const desiredPosRef = useRef(new THREE.Vector3(...CAMERA_PRESETS.Broadcast.position));
  const desiredTargetRef = useRef(new THREE.Vector3(...CAMERA_PRESETS.Broadcast.target));

  useEffect(() => {
    const preset = CAMERA_PRESETS[presetName] || CAMERA_PRESETS.Broadcast;
    desiredPosRef.current.set(...preset.position);
    desiredTargetRef.current.set(...preset.target);
    isTransitioningRef.current = true;
  }, [presetName]);

  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) return;
    const cancelLerp = () => {
      isTransitioningRef.current = false;
    };
    controls.addEventListener("start", cancelLerp);
    return () => {
      controls.removeEventListener("start", cancelLerp);
    };
  }, [controlsRef]);

  useFrame((_, delta) => {
    if (!isTransitioningRef.current || !controlsRef.current) return;
    const alpha = 1 - Math.exp(-5.2 * Math.min(delta, 0.05));
    camera.position.lerp(desiredPosRef.current, alpha);
    controlsRef.current.target.lerp(desiredTargetRef.current, alpha);
    controlsRef.current.update();
    if (
      camera.position.distanceTo(desiredPosRef.current) < 0.04 &&
      controlsRef.current.target.distanceTo(desiredTargetRef.current) < 0.04
    ) {
      isTransitioningRef.current = false;
    }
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
}) {
  const controlsRef = useRef(null);

  return (
    <>
      <color attach="background" args={["#171717"]} />
      <fog attach="fog" args={["#171717", 36, 76]} />

      <ambientLight intensity={0.58} color="#F8F7F2" />
      <directionalLight
        position={[14, 24, -12]}
        intensity={1.38}
        color="#F8F7F2"
        castShadow
      />
      <directionalLight position={[-12, 16, 16]} intensity={0.6} color="#F3E5AB" />
      <pointLight position={[0, 10, 0]} intensity={1.8} color="#F8F7F2" distance={34} />

      <PitchGroundAndCreases />

      <FloodlightTower position={[-21, 0, -21]} />
      <FloodlightTower position={[21, 0, -21]} />
      <FloodlightTower position={[-21, 0, 21]} />
      <FloodlightTower position={[21, 0, 21]} />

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

      <CameraRig presetName={cameraPreset} controlsRef={controlsRef} />
      <OrbitControls
        ref={controlsRef}
        enablePan={false}
        enableDamping
        dampingFactor={0.07}
        minDistance={5}
        maxDistance={42}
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
 * Lightweight offline-ready 2D SVG pitch view used when WebGL is unavailable,
 * prefers-reduced-motion is enabled, or user toggles "2D Lite Mode".
 */
function Pitch2DLiteView({ ball, telemetry, progress, notice }) {
  const outcomeColor = getOutcomeColor(ball);
  const toSvgX = (wx) => 220 + clamp(wx, -24, 24) * 7.8;
  const toSvgY = (wz) => 160 + clamp(wz, -22, 22) * 5.8;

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
      aria-label="2D cricket pitch delivery visualization"
    >
      <svg viewBox="0 0 440 310" className="pitch-2d-svg">
        <defs>
          <radialGradient id="turfGlow" cx="50%" cy="50%" r="55%">
            <stop offset="0%" stopColor="#275912" />
            <stop offset="100%" stopColor="#1E470C" />
          </radialGradient>
        </defs>
        <rect width="440" height="310" fill="#171717" />
        <ellipse
          cx="220"
          cy="155"
          rx="194"
          ry="138"
          fill="url(#turfGlow)"
          stroke="#9D7215"
          strokeWidth="2.2"
          strokeOpacity="0.92"
        />
        <ellipse
          cx="220"
          cy="155"
          rx="108"
          ry="76"
          fill="none"
          stroke="#e2e8f0"
          strokeWidth="1"
          strokeDasharray="5 5"
          strokeOpacity="0.35"
        />

        {/* Pitch clay strip */}
        <rect
          x="196"
          y="88"
          width="48"
          height="136"
          rx="4"
          fill="#b59268"
          stroke="#926f48"
          strokeWidth="1"
        />
        {/* Creases */}
        <line x1="196" y1="103" x2="244" y2="103" stroke="#f8fafc" strokeWidth="1.5" />
        <line x1="196" y1="209" x2="244" y2="209" stroke="#f8fafc" strokeWidth="1.5" />

        {/* Bowler end stumps */}
        {[-6, 0, 6].map((dx) => (
          <circle key={`bs-${dx}`} cx={220 + dx} cy={100} r="2.2" fill="#f8fafc" />
        ))}

        {/* Batter end stumps (scatter on wicket) */}
        {[-6, 0, 6].map((dx, i) => (
          <circle
            key={`ts-${dx}`}
            cx={220 + dx + scatter * (i - 1) * 14}
            cy={218 + scatter * (i === 1 ? 14 : 7)}
            r={scatter > 0 ? 2.8 : 2.3}
            fill={scatter > 0 ? "#ef4444" : "#f8fafc"}
          />
        ))}

        {hasDelivery ? (
          <>
            {/* Trajectory */}
            <polyline
              points={fullPts}
              fill="none"
              stroke={outcomeColor}
              strokeWidth="2.4"
              strokeDasharray="6 4"
              strokeOpacity="0.9"
            />
            {/* Bounce marker */}
            <circle
              cx={toSvgX(telemetry.bounce_x)}
              cy={toSvgY(telemetry.bounce_z)}
              r="7"
              fill={outcomeColor}
              fillOpacity="0.32"
              stroke={outcomeColor}
              strokeWidth="1.8"
            />
            {/* Ball position */}
            <circle
              cx={toSvgX(bx)}
              cy={toSvgY(bz)}
              r={clamp(5.2 + by * 0.45, 5, 9)}
              fill="#dc2626"
              stroke={outcomeColor}
              strokeWidth="2.5"
            />
          </>
        ) : (
          <text
            x="220"
            y="160"
            textAnchor="middle"
            fill="#F3E5AB"
            fontSize="13"
            fontWeight="700"
            opacity="0.94"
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

  const progressRef = useRef(0);
  const impactFiredRef = useRef("");
  const firedConfettiRef = useRef("");
  const prevIsPlayingRef = useRef(isPlaying);
  const activeBallRef = useRef(activeBall);

  activeBallRef.current = activeBall;

  const ballKey = activeBall ? `${activeBall.seq}:${replayTrigger}` : "empty";
  const telemetry = useMemo(() => resolveBallTelemetry(activeBall), [activeBall]);
  const outcomeColor = getOutcomeColor(activeBall);
  const chip = activeBall ? formatBallChip(activeBall) : null;

  // Detect WebGL capability & prefers-reduced-motion on mount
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
  }, []);

  // Celebratory popper bursts on Wicket, 4, or 6
  const firePopperForBall = useCallback(
    (ballObj, key) => {
      if (!ballObj || reducedMotion || firedConfettiRef.current === key) return;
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
          colors: ["#ef4444", "#9D7215", "#F3E5AB", "#fca5a5"],
        });
      } else if (batRuns === 6) {
        confetti({
          particleCount: 70,
          angle: 60,
          spread: 62,
          origin: { x: 0.14, y: 0.56 },
          colors: ["#9D7215", "#F3E5AB", "#275912", "#F8F7F2"],
        });
        confetti({
          particleCount: 70,
          angle: 120,
          spread: 62,
          origin: { x: 0.56, y: 0.56 },
          colors: ["#9D7215", "#F3E5AB", "#275912", "#F8F7F2"],
        });
      } else {
        confetti({
          particleCount: 65,
          spread: 68,
          startVelocity: 34,
          origin: { x: 0.35, y: 0.52 },
          colors: ["#9D7215", "#F3E5AB", "#275912"],
        });
      }
    },
    [reducedMotion]
  );

  const handleImpactReached = useCallback(
    (key) => {
      firePopperForBall(activeBallRef.current, key);
    },
    [firePopperForBall]
  );

  // Reset ball trajectory progress whenever active delivery or replay trigger changes
  useEffect(() => {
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

  // Smooth pause & mid-flight resume: replay from 0 only if already finished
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

  // Animate 2D Lite mode progress when playing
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
          firePopperForBall(activeBallRef.current, ballKey);
        }
        rafId = requestAnimationFrame(step);
      }
    };

    rafId = requestAnimationFrame(step);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [liteMode, isPlaying, activeBall, playbackSpeed, ballKey, reducedMotion, firePopperForBall]);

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
    ? "WebGL unavailable — running 2D Lite Mode"
    : webglError
    ? "3D context reset — running 2D Lite Mode"
    : reducedMotion
    ? "Reduced motion enabled — 2D Lite Mode"
    : null;

  return (
    <section
      className="pitch-stage-card"
      aria-label="Interactive 3D Match Pitch and Replay Deck"
    >
      {/* 3D / 2D Viewport */}
      <div className="pitch-viewport">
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
              <span className="badge badge-slate">
                Awaiting First Delivery
              </span>
            ) : (
              <>
                <span className={`badge ${followLive ? "badge-live" : "badge-amber"}`}>
                  <span className="pulse-dot" />
                  {followLive ? "3D LIVE FEED" : `REPLAY • seq #${currentScrubSeq}`}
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
                : "Switch between interactive 3D stadium and 2D Lite SVG pitch"
            }
          >
            {liteMode ? "3D Broadcast" : "2D Lite Mode"}
          </button>
        </div>

        <div className="pitch-hud-bottom">
          {activeBall ? (
            <>
              <span className="mono" style={{ color: "var(--text-cream)", fontWeight: 700 }}>
                Ov {overLabel}
              </span>
              <span>•</span>
              <span>
                {activeBall.bowler} → <strong>{activeBall.batter}</strong>
              </span>
            </>
          ) : (
            <span>Awaiting First Delivery</span>
          )}
        </div>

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
                notice="WebGL context lost — switched to 2D Lite Mode"
              />
            }
          >
            <Canvas
              shadows
              dpr={[1, 2]}
              camera={{
                position: CAMERA_PRESETS.Broadcast.position,
                fov: 44,
                near: 0.1,
                far: 160,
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
              />
            </Canvas>
          </PitchCanvasErrorBoundary>
        )}
      </div>

      {/* PlayStation-Style Replay & Camera Deck */}
      <div className="ps-replay-deck" aria-label="PlayStation Replay and Camera Deck">
        {/* Top Row: Camera Presets + Speed Gun */}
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

          <div className="speed-gun-box" aria-live="polite">
            <span className="speed-gun-label">SPEED GUN</span>
            <span className="speed-gun-val mono">
              {telemetry ? (
                <>
                  {telemetry.speed_kmh.toFixed(1)} km/h
                  <span className="speed-gun-sep">•</span>
                  <span className="speed-gun-type">{telemetry.delivery_type}</span>
                </>
              ) : (
                <>
                  -- km/h
                  <span className="speed-gun-sep">•</span>
                  <span className="speed-gun-type">Awaiting First Delivery</span>
                </>
              )}
            </span>
          </div>
        </div>

        {/* Bottom Row: Playback Controls + Seq Scrubber + Jump To Live */}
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
              ⏮ Rewind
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
              {isPlaying ? "⏸ Pause" : "▶ Play"}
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
            <label htmlFor="seq-scrubber-slider" className="seq-scrubber-meta mono">
              seq #{currentScrubSeq} / #{maxSeq}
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
              JUMP TO LIVE
              {unreadLiveCount > 0 ? ` (+${unreadLiveCount})` : ""}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
