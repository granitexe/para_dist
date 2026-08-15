import { useEffect, useMemo, useRef, useState } from "react";
import type { RadarPeer } from "./radar-types";

interface RadarPlotProps {
  readonly peers: readonly RadarPeer[];
  readonly rangeKm: number;
  readonly frozen: boolean;
}

interface PlacedPeer {
  readonly peer: RadarPeer;
  readonly anchorX: number;
  readonly anchorY: number;
  readonly x: number;
  readonly y: number;
  readonly displaced: boolean;
}

const SPIRAL_ANGLE = 2.399_963_229_728_653;

export function RadarPlot({ peers, rangeKm, frozen }: RadarPlotProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    const updateSize = (width: number, height: number) => {
      setSize((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height },
      );
    };
    const initial = container.getBoundingClientRect();
    updateSize(Math.round(initial.width), Math.round(initial.height));
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        updateSize(
          Math.round(entry.contentRect.width),
          Math.round(entry.contentRect.height),
        );
      }
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const geometry = useMemo(() => {
    const width = Math.max(1, size.width);
    const height = Math.max(1, size.height);
    const diameter = Math.max(0, Math.min(width - 16, height - 16));
    const radius = diameter / 2;
    const centerX = width / 2;
    const centerY = height / 2;
    const occupied: Array<{ x: number; y: number; radius: number }> = [];
    const placed: PlacedPeer[] = [];

    for (const peer of [...peers].sort(
      (left, right) => left.identity.ordinal - right.identity.ordinal,
    )) {
      const anchorX = centerX + peer.pilot.radarX * radius;
      const anchorY = centerY + peer.pilot.radarY * radius;
      const badgeRadius = peer.diameterPx / 2 + 2;
      const maximumCenterRadius = Math.max(0, radius - badgeRadius - 2);
      const anchorDistance = Math.hypot(anchorX - centerX, anchorY - centerY);
      const anchorScale =
        anchorDistance > maximumCenterRadius && anchorDistance > 0
          ? maximumCenterRadius / anchorDistance
          : 1;
      let chosenX = centerX + (anchorX - centerX) * anchorScale;
      let chosenY = centerY + (anchorY - centerY) * anchorScale;
      let found = false;

      for (let attempt = 0; attempt < 2_400; attempt += 1) {
        let candidateX = chosenX;
        let candidateY = chosenY;
        if (attempt > 0) {
          const spiralDistance = 2.4 * Math.sqrt(attempt);
          const angle = peer.pilot.bearingRad + attempt * SPIRAL_ANGLE;
          candidateX = anchorX + Math.sin(angle) * spiralDistance;
          candidateY = anchorY - Math.cos(angle) * spiralDistance;
        }
        if (
          Math.hypot(candidateX - centerX, candidateY - centerY) >
          maximumCenterRadius
        ) {
          continue;
        }
        const overlaps = occupied.some(
          (position) =>
            Math.hypot(candidateX - position.x, candidateY - position.y) <
            badgeRadius + position.radius,
        );
        if (!overlaps) {
          chosenX = candidateX;
          chosenY = candidateY;
          found = true;
          break;
        }
      }

      if (!found) {
        const fallbackAngle = peer.identity.ordinal * SPIRAL_ANGLE;
        const fallbackRadius =
          maximumCenterRadius * ((peer.identity.ordinal % 11) / 11);
        chosenX = centerX + Math.sin(fallbackAngle) * fallbackRadius;
        chosenY = centerY - Math.cos(fallbackAngle) * fallbackRadius;
      }
      occupied.push({ x: chosenX, y: chosenY, radius: badgeRadius });
      placed.push({
        peer,
        anchorX,
        anchorY,
        x: chosenX,
        y: chosenY,
        displaced: Math.hypot(chosenX - anchorX, chosenY - anchorY) > 1.5,
      });
    }

    return { width, height, radius, centerX, centerY, placed };
  }, [peers, size]);

  return (
    <div
      className={`radar-plot${frozen ? " radar-plot--frozen" : ""}`}
      ref={containerRef}
      data-testid="radar-plot"
    >
      <svg
        className="radar-svg"
        width={geometry.width}
        height={geometry.height}
        viewBox={`0 0 ${geometry.width} ${geometry.height}`}
        aria-hidden="true"
        focusable="false"
      >
        <circle
          className="radar-disc"
          cx={geometry.centerX}
          cy={geometry.centerY}
          r={geometry.radius}
        />
        {[0.25, 0.5, 0.75, 1].map((fraction) => (
          <circle
            className="radar-ring"
            key={fraction}
            cx={geometry.centerX}
            cy={geometry.centerY}
            r={geometry.radius * fraction}
          />
        ))}
        <line
          className="radar-axis"
          x1={geometry.centerX}
          y1={geometry.centerY - geometry.radius}
          x2={geometry.centerX}
          y2={geometry.centerY + geometry.radius}
        />
        <line
          className="radar-axis"
          x1={geometry.centerX - geometry.radius}
          y1={geometry.centerY}
          x2={geometry.centerX + geometry.radius}
          y2={geometry.centerY}
        />
        <text
          className="radar-cardinal"
          x={geometry.centerX}
          y={geometry.centerY - geometry.radius + 13}
          textAnchor="middle"
        >
          N
        </text>
        <text
          className="radar-cardinal"
          x={geometry.centerX + geometry.radius - 10}
          y={geometry.centerY + 4}
          textAnchor="middle"
        >
          E
        </text>
        <text
          className="radar-cardinal"
          x={geometry.centerX}
          y={geometry.centerY + geometry.radius - 6}
          textAnchor="middle"
        >
          S
        </text>
        <text
          className="radar-cardinal"
          x={geometry.centerX - geometry.radius + 10}
          y={geometry.centerY + 4}
          textAnchor="middle"
        >
          W
        </text>
        <text
          className="radar-radius-label"
          x={geometry.centerX}
          y={geometry.centerY + geometry.radius - 20}
          textAnchor="middle"
        >
          {frozen ? "LAST " : ""}
          {rangeKm} km radius
        </text>

        {geometry.placed.map(({ peer, anchorX, anchorY, x, y, displaced }) => (
          <g key={peer.pilot.uid} data-radar-peer={peer.pilot.uid}>
            <circle className="radar-anchor" cx={anchorX} cy={anchorY} r={2.5} />
            {displaced ? (
              <line
                className="radar-leader"
                x1={anchorX}
                y1={anchorY}
                x2={x}
                y2={y}
              />
            ) : null}
            <circle
              className="radar-marker"
              cx={x}
              cy={y}
              r={peer.diameterPx / 2}
              fill={peer.identity.color}
              data-peer-uid={peer.pilot.uid}
              data-ordinal={peer.identity.ordinal}
              data-diameter={peer.diameterPx}
              data-color={peer.identity.color}
              data-anchor-x={anchorX}
              data-anchor-y={anchorY}
            />
            <text
              className="radar-marker-label"
              x={x}
              y={y + 0.5}
              fill={peer.identity.textColor}
              textAnchor="middle"
              dominantBaseline="middle"
            >
              {peer.identity.ordinal}
            </text>
          </g>
        ))}
        <circle
          className="radar-center-marker"
          cx={geometry.centerX}
          cy={geometry.centerY}
          r={20}
          data-testid="center-marker"
        />
        <circle
          className="radar-center-dot"
          cx={geometry.centerX}
          cy={geometry.centerY}
          r={4}
        />
      </svg>
    </div>
  );
}
