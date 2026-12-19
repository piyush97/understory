import type { Diagram, DiagramEdge, DiagramNode } from "./explanation";

const NODE_W = 168;
const MIN_NODE_H = 88;
const GAP_Y = 30;
const PAD_X = 32;
const BASE_PAD_Y = 36;
const GUTTER_STEP = 28;

type Box = { x: number; y: number; w: number; h: number };
type NodePos = { x: number; y: number; w: number; h: number; rank: number; row: number };

export function renderDiagramSvg(diagram: Diagram): string {
  const suffix = shortHash(`${diagram.title}:${diagram.description}`);
  const titleId = `dg-title-${suffix}`;
  const descId = `dg-desc-${suffix}`;
  const markerId = `dg-arrow-${suffix}`;
  const label = escapeXml(diagram.title);
  const description = escapeXml(diagram.description);

  if (diagram.kind === "sequence") {
    return renderSequence(diagram, { titleId, descId, markerId, label, description });
  }

  const ranks = assignRanks(diagram);
  const byRank = new Map<number, DiagramNode[]>();
  for (const node of diagram.nodes) {
    const rank = ranks.get(node.id) ?? 0;
    const bucket = byRank.get(rank) ?? [];
    bucket.push(node);
    byRank.set(rank, bucket);
  }

  // Compute uniform node height from the tallest wrapped label + detail across all nodes.
  const wrappedNodes = new Map<string, { labelLines: string[]; detailLines: string[] }>();
  let maxLabelLines = 1;
  let maxDetailLines = 0;
  for (const node of diagram.nodes) {
    const labelLines = wrapText(node.label, 18).slice(0, 2);
    const detailLines = node.detail ? wrapText(node.detail, 22).slice(0, 2) : [];
    wrappedNodes.set(node.id, { labelLines, detailLines });
    if (labelLines.length > maxLabelLines) maxLabelLines = labelLines.length;
    if (detailLines.length > maxDetailLines) maxDetailLines = detailLines.length;
  }
  const nodeH = Math.max(
    MIN_NODE_H,
    22 + maxLabelLines * 16 + (maxDetailLines > 0 ? 10 + maxDetailLines * 14 : 0) + 22,
  );

  const rankCount = Math.max(...byRank.keys(), 0) + 1;
  const maxRows = Math.max(...[...byRank.values()].map((nodes) => nodes.length), 1);

  // Dynamic horizontal gap per rank transition based on longest edge label crossing it.
  const gapWidths: number[] = [];
  for (let r = 0; r < Math.max(0, rankCount - 1); r += 1) {
    let maxChars = 0;
    for (const edge of diagram.edges) {
      const fromRank = ranks.get(edge.from);
      const toRank = ranks.get(edge.to);
      if (fromRank === r && toRank === r + 1 && edge.label) {
        const lines = wrapText(edge.label, 18).slice(0, 2);
        for (const line of lines) {
          if (line.length > maxChars) maxChars = line.length;
        }
      }
    }
    gapWidths.push(maxChars > 0 ? Math.max(108, Math.min(176, Math.ceil(maxChars * 6.8 + 40))) : 76);
  }

  const rankX: number[] = [PAD_X];
  for (let r = 0; r < gapWidths.length; r += 1) {
    rankX.push((rankX[r] ?? PAD_X) + NODE_W + (gapWidths[r] ?? 76));
  }

  // Pre-count top/bottom bypass lanes needed by skip-rank and backward edges so we can expand PAD_Y.
  let topLanes = 0;
  let bottomLanes = 0;
  for (const edge of diagram.edges) {
    const fromRank = ranks.get(edge.from);
    const toRank = ranks.get(edge.to);
    if (fromRank === undefined || toRank === undefined) continue;
    if (toRank - fromRank > 1) {
      topLanes += 1;
    } else if (toRank < fromRank) {
      bottomLanes += 1;
    }
  }

  const topGutterH = topLanes > 0 ? topLanes * GUTTER_STEP + 16 : 0;
  const bottomGutterH = bottomLanes > 0 ? bottomLanes * GUTTER_STEP + 16 : 0;
  const padTop = BASE_PAD_Y + topGutterH;
  const padBottom = BASE_PAD_Y + bottomGutterH;

  const columnHeight = maxRows * nodeH + (maxRows - 1) * GAP_Y;
  const width = (rankX[rankCount - 1] ?? PAD_X) + NODE_W + PAD_X;
  const height = padTop + columnHeight + padBottom;

  const positions = new Map<string, NodePos>();
  const placedBoxes: Box[] = [];

  for (const [rank, nodes] of [...byRank.entries()].sort((a, b) => a[0] - b[0])) {
    const thisHeight = nodes.length * nodeH + (nodes.length - 1) * GAP_Y;
    const offset = (columnHeight - thisHeight) / 2;
    const x = rankX[rank] ?? PAD_X;
    nodes.forEach((node, index) => {
      const y = padTop + offset + index * (nodeH + GAP_Y);
      positions.set(node.id, { x, y, w: NODE_W, h: nodeH, rank, row: index });
      placedBoxes.push({ x: x - 4, y: y - 4, w: NODE_W + 8, h: nodeH + 8 });
    });
  }

  const gridTop = padTop;
  const gridBottom = padTop + columnHeight;
  const laneByGap = new Map<number, number>();
  let topLaneIdx = 0;
  let bottomLaneIdx = 0;
  let sameRankCount = 0;

  const edges = diagram.edges
    .map((edge, index) => {
      const from = positions.get(edge.from);
      const to = positions.get(edge.to);
      if (!from || !to) return "";
      if (to.rank - from.rank > 1) {
        topLaneIdx += 1;
        return renderGutterEdge(edge, from, to, gridTop - topLaneIdx * GUTTER_STEP, "top", placedBoxes, markerId, index);
      }
      if (to.rank < from.rank) {
        bottomLaneIdx += 1;
        return renderGutterEdge(edge, from, to, gridBottom + bottomLaneIdx * GUTTER_STEP, "bottom", placedBoxes, markerId, index);
      }
      if (from.rank === to.rank) {
        sameRankCount += 1;
        return renderSameRankEdge(edge, from, to, sameRankCount, placedBoxes, markerId, index);
      }
      const gapWidth = gapWidths[from.rank] ?? 76;
      return renderAdjacentEdge(edge, from, to, gapWidth, laneByGap, placedBoxes, markerId, index);
    })
    .join("");

  const nodes = diagram.nodes
    .map((node) => {
      const pos = positions.get(node.id);
      const wrapped = wrappedNodes.get(node.id);
      if (!pos || !wrapped) return "";
      return renderNode(node, pos, wrapped);
    })
    .join("");

  return `<svg class="diagram-svg" viewBox="0 0 ${round(width)} ${round(height)}" role="group" aria-labelledby="${titleId}" aria-describedby="${descId}" xmlns="http://www.w3.org/2000/svg">
  <title id="${titleId}">${label}</title>
  <desc id="${descId}">${description}</desc>
  <defs>
    <marker id="${markerId}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 0 L 8 4 L 0 8 z" class="dg-arrowhead"></path>
    </marker>
  </defs>
  <g class="dg-edges">${edges}</g>
  <g class="dg-nodes">${nodes}</g>
</svg>`;
}

function renderNode(
  node: DiagramNode,
  pos: NodePos,
  wrapped: { labelLines: string[]; detailLines: string[] },
): string {
  const { labelLines, detailLines } = wrapped;
  const label = labelLines
    .map(
      (line, index) =>
        `<tspan x="${pos.x + 12}" dy="${index === 0 ? 0 : 16}">${escapeXml(line)}</tspan>`,
    )
    .join("");
  const detail = detailLines
    .map(
      (line, index) =>
        `<tspan x="${pos.x + 12}" dy="${index === 0 ? 0 : 14}">${escapeXml(line)}</tspan>`,
    )
    .join("");
  const cite = node.cite
    ? `<a href="#source-${escapeXml(node.cite)}" class="dg-cite-link" aria-label="Source ${escapeXml(node.cite)}"><text class="dg-cite" x="${pos.x + pos.w - 9}" y="${pos.y + 15}" text-anchor="end">${escapeXml(node.cite)}</text></a>`
    : "";
  const detailY = pos.y + 25 + labelLines.length * 16 + 4;

  return `<g class="dg-node" data-node="${escapeXml(node.id)}" data-rank="${pos.rank}">
  <rect x="${pos.x}" y="${pos.y}" width="${pos.w}" height="${pos.h}" rx="0" class="dg-node-box"></rect>
  <path d="M ${pos.x} ${pos.y + pos.h - 18} H ${pos.x + pos.w}" class="dg-node-rule"></path>
  <text class="dg-node-label" x="${pos.x + 12}" y="${pos.y + 25}">${label}</text>
  ${detail ? `<text class="dg-node-detail" x="${pos.x + 12}" y="${detailY}">${detail}</text>` : ""}
  ${cite}
  <text class="dg-node-id" x="${pos.x + 12}" y="${pos.y + pos.h - 5}">${escapeXml(truncate(node.id.toUpperCase(), 18))}</text>
</g>`;
}

function renderAdjacentEdge(
  edge: DiagramEdge,
  from: NodePos,
  to: NodePos,
  gapWidth: number,
  laneByGap: Map<number, number>,
  placedBoxes: Box[],
  markerId: string,
  index: number,
): string {
  const x1 = from.x + from.w;
  const y1 = from.y + from.h / 2;
  const x2 = to.x;
  const y2 = to.y + to.h / 2;

  const lane = (laneByGap.get(from.rank) ?? 0) % 5;
  laneByGap.set(from.rank, lane + 1);
  const trackX = from.x + from.w + gapWidth / 2 + (lane - 2) * 8;
  const path = `M ${x1} ${y1} H ${trackX} V ${y2} H ${x2}`;

  const labelSvg = renderEdgeLabelPill(edge, trackX, (y1 + y2) / 2, placedBoxes);
  return `<g class="dg-edge" data-edge="${index}">
  <path d="${path}" class="dg-edge-line" marker-end="url(#${markerId})"></path>
  ${labelSvg}
</g>`;
}

function renderGutterEdge(
  edge: DiagramEdge,
  from: NodePos,
  to: NodePos,
  gutterY: number,
  side: "top" | "bottom",
  placedBoxes: Box[],
  markerId: string,
  index: number,
): string {
  const startX = from.x + from.w / 2;
  const startY = side === "top" ? from.y : from.y + from.h;
  const endX = to.x + to.w / 2;
  const endY = side === "top" ? to.y : to.y + to.h;
  const path = `M ${startX} ${startY} V ${gutterY} H ${endX} V ${endY}`;
  const midX = (startX + endX) / 2;
  const labelSvg = renderEdgeLabelPill(edge, midX, gutterY, placedBoxes);

  return `<g class="dg-edge" data-edge="${index}">
  <path d="${path}" class="dg-edge-line" marker-end="url(#${markerId})"></path>
  ${labelSvg}
</g>`;
}

function renderSameRankEdge(
  edge: DiagramEdge,
  from: NodePos,
  to: NodePos,
  count: number,
  placedBoxes: Box[],
  markerId: string,
  index: number,
): string {
  const offset = 18 + ((count - 1) % 3) * 14;
  const railX = from.x - offset;
  const y1 = from.y + from.h / 2;
  const y2 = to.y + to.h / 2;
  const path = `M ${from.x} ${y1} H ${railX} V ${y2} H ${to.x}`;
  const labelSvg = renderEdgeLabelPill(edge, railX, (y1 + y2) / 2, placedBoxes);

  return `<g class="dg-edge" data-edge="${index}">
  <path d="${path}" class="dg-edge-line" marker-end="url(#${markerId})"></path>
  ${labelSvg}
</g>`;
}

function renderEdgeLabelPill(
  edge: DiagramEdge,
  centerX: number,
  centerY: number,
  placedBoxes: Box[],
): string {
  const lines = edge.label ? wrapText(edge.label, 18).slice(0, 2) : [];
  if (lines.length === 0 && !edge.cite) return "";

  const textWidth = Math.max(
    ...lines.map((l) => l.length * 6.4),
    edge.cite ? edge.cite.length * 6.5 : 0,
    24,
  );
  const pillW = Math.ceil(textWidth + 14);
  const pillH = lines.length * 13 + (edge.cite ? 13 : 0) + 8;

  // Nudge vertically if this pill collides with any node or previously placed pill.
  const offsets = [0, -22, 22, -44, 44, -66, 66];
  let chosenY = centerY;
  for (const dy of offsets) {
    const candidate: Box = {
      x: centerX - pillW / 2,
      y: centerY + dy - pillH / 2,
      w: pillW,
      h: pillH,
    };
    if (!placedBoxes.some((box) => boxesOverlap(candidate, box))) {
      chosenY = centerY + dy;
      placedBoxes.push(candidate);
      break;
    }
  }

  const pillX = round(centerX - pillW / 2);
  const pillY = round(chosenY - pillH / 2);
  const firstLineY = pillY + 14;

  const textSpans = lines
    .map(
      (line, idx) =>
        `<tspan x="${round(centerX)}" dy="${idx === 0 ? 0 : 13}">${escapeXml(line)}</tspan>`,
    )
    .join("");
  const labelEl =
    lines.length > 0
      ? `<text class="dg-edge-label" x="${round(centerX)}" y="${round(firstLineY)}" text-anchor="middle">${textSpans}</text>`
      : "";
  const citeY = lines.length > 0 ? firstLineY + lines.length * 13 : pillY + 14;
  const citeEl = edge.cite
    ? `<a href="#source-${escapeXml(edge.cite)}" class="dg-cite-link" aria-label="Source ${escapeXml(edge.cite)}"><text class="dg-edge-cite" x="${round(centerX)}" y="${round(citeY)}" text-anchor="middle">${escapeXml(edge.cite)}</text></a>`
    : "";

  return `<rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="2" class="dg-edge-pill"></rect>${labelEl}${citeEl}`;
}

function boxesOverlap(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function renderSequence(
  diagram: Diagram,
  ids: { titleId: string; descId: string; markerId: string; label: string; description: string },
): string {
  const width = Math.max(760, PAD_X * 2 + diagram.nodes.length * 176);
  const step = 56;
  const actorHeight = 46;
  const actorY = 28;
  const height = actorY + actorHeight + 36 + diagram.edges.length * step + 32;
  const actors = new Map<string, { x: number; y: number }>();
  const actorWidth = 136;

  diagram.nodes.forEach((node, index) => {
    const slot = (width - PAD_X * 2) / diagram.nodes.length;
    actors.set(node.id, {
      x: PAD_X + index * slot + slot / 2,
      y: actorY,
    });
  });

  const actorSvg = diagram.nodes
    .map((node) => {
      const actor = actors.get(node.id);
      if (!actor) return "";
      const lines = wrapText(node.label, 16).slice(0, 2);
      const startY = lines.length === 1 ? actor.y + 27 : actor.y + 20;
      const tspans = lines
        .map(
          (line, idx) =>
            `<tspan x="${round(actor.x)}" dy="${idx === 0 ? 0 : 15}">${escapeXml(line)}</tspan>`,
        )
        .join("");
      return `<g class="dg-actor">
  <rect x="${round(actor.x - actorWidth / 2)}" y="${actor.y}" width="${actorWidth}" height="${actorHeight}" rx="0" class="dg-node-box"></rect>
  <text class="dg-actor-label" x="${round(actor.x)}" y="${startY}" text-anchor="middle">${tspans}</text>
  <line x1="${round(actor.x)}" y1="${actor.y + actorHeight}" x2="${round(actor.x)}" y2="${height - 18}" class="dg-life-line"></line>
</g>`;
    })
    .join("");

  const messages = diagram.edges
    .map((edge, index) => {
      const from = actors.get(edge.from);
      const to = actors.get(edge.to);
      if (!from || !to) return "";
      const y = actorY + actorHeight + 34 + index * step;
      const direction = to.x >= from.x ? 1 : -1;
      const x1 = from.x + direction * 4;
      const x2 = to.x - direction * 4;
      const labelX = (x1 + x2) / 2;
      const labelText = edge.label ?? "";
      const pillW = Math.max(36, Math.ceil(labelText.length * 6.4 + 14));
      const pillH = labelText ? 18 : 0;
      const pill = labelText
        ? `<rect x="${round(labelX - pillW / 2)}" y="${round(y - 21)}" width="${pillW}" height="${pillH}" rx="2" class="dg-edge-pill"></rect>`
        : "";
      return `<g class="dg-message">
  <line x1="${round(x1)}" y1="${y}" x2="${round(x2)}" y2="${y}" class="dg-edge-line" marker-end="url(#${ids.markerId})"></line>
  ${pill}
  ${labelText ? `<text class="dg-message-label" x="${round(labelX)}" y="${y - 8}" text-anchor="middle">${escapeXml(labelText)}</text>` : ""}
  ${edge.cite ? `<a href="#source-${escapeXml(edge.cite)}" class="dg-cite-link" aria-label="Source ${escapeXml(edge.cite)}"><text class="dg-edge-cite" x="${round(labelX)}" y="${y + 15}" text-anchor="middle">${escapeXml(edge.cite)}</text></a>` : ""}
</g>`;
    })
    .join("");

  return `<svg class="diagram-svg" viewBox="0 0 ${round(width)} ${round(height)}" role="group" aria-labelledby="${ids.titleId}" aria-describedby="${ids.descId}" xmlns="http://www.w3.org/2000/svg">
  <title id="${ids.titleId}">${ids.label}</title>
  <desc id="${ids.descId}">${ids.description}</desc>
  <defs>
    <marker id="${ids.markerId}" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 0 L 8 4 L 0 8 z" class="dg-arrowhead"></path>
    </marker>
  </defs>
  <g class="dg-actors">${actorSvg}</g>
  <g class="dg-messages">${messages}</g>
</svg>`;
}

/** Longest-path layering for a DAG. Cycles fall back to the node's current rank. */
function assignRanks(diagram: Diagram): Map<string, number> {
  const rank = new Map<string, number>();
  const indegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();

  for (const node of diagram.nodes) {
    rank.set(node.id, 0);
    indegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }

  for (const edge of diagram.edges) {
    if (!rank.has(edge.from) || !rank.has(edge.to)) continue;
    outgoing.get(edge.from)?.push(edge.to);
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
  }

  const queue = [...indegree.entries()].filter(([, value]) => value === 0).map(([id]) => id);
  const visited = new Set<string>();

  while (queue.length > 0) {
    const id = queue.shift();
    if (!id) break;
    visited.add(id);
    for (const next of outgoing.get(id) ?? []) {
      rank.set(next, Math.max(rank.get(next) ?? 0, (rank.get(id) ?? 0) + 1));
      const remaining = (indegree.get(next) ?? 1) - 1;
      indegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }

  // A cycle is not expected in editorial diagrams. If one slips through, put the
  // remaining nodes in a final column so the drawing stays finite.
  if (visited.size !== diagram.nodes.length) {
    const fallback = Math.max(...rank.values(), 0) + 1;
    for (const node of diagram.nodes) {
      if (!visited.has(node.id)) rank.set(node.id, fallback);
    }
  }

  return rank;
}

function wrapText(text: string, maxChars: number): string[] {
  const words = text.trim().split(/\s+/);
  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word.length > maxChars ? `${word.slice(0, maxChars - 1)}…` : word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function shortHash(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
