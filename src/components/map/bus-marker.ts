import L from "leaflet";
import { textOn } from "@/lib/lines";

/**
 * Bus marker shared by every map: a solid disc in the line's colour with a white rim and a
 * simple front-view bus glyph. While the bus is moving with a known heading the disc grows
 * a point in its direction of travel (a teardrop); when parked it's a plain disc.
 * The glyph stays upright; only the shape rotates.
 */

const SIZE = 36;
const C = SIZE / 2;
const R = 11;
// Teardrop: circle (C, C) radius R with its tip 16 px above the centre, tangent lines joining smoothly.
const TIP = C - 16;
const TX = R * Math.sqrt(1 - (R / 16) ** 2);
const TY = C - (R * R) / 16;
const TEARDROP = `M${C} ${TIP} L${(C + TX).toFixed(2)} ${TY.toFixed(2)} A${R} ${R} 0 1 1 ${(C - TX).toFixed(2)} ${TY.toFixed(2)} Z`;

/** Front-view bus in a 16×16 box: body, windscreen, headlights, wheels. */
function glyph(body: string, cutout: string) {
  return `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
    <rect x="3" y="1.5" width="10" height="11" rx="2.2" fill="${body}"/>
    <rect x="4.5" y="3.3" width="7" height="4.3" rx="0.9" fill="${cutout}"/>
    <circle cx="5.7" cy="10.1" r="0.95" fill="${cutout}"/>
    <circle cx="10.3" cy="10.1" r="0.95" fill="${cutout}"/>
    <rect x="4" y="12" width="2.2" height="2.6" rx="0.8" fill="${body}"/>
    <rect x="9.8" y="12" width="2.2" height="2.6" rx="0.8" fill="${body}"/>
  </svg>`;
}

export function busIcon(color: string) {
  const ink = textOn(color);
  return L.divIcon({
    className: "tt-bus-marker",
    iconSize: [SIZE, SIZE],
    iconAnchor: [C, C],
    html: `
      <div class="tt-bus-icon relative" style="width:${SIZE}px;height:${SIZE}px" data-bus>
        <div data-ring class="absolute rounded-full" style="inset:${C - R - 1.5}px"></div>
        <svg data-heading class="tt-bus absolute inset-0" viewBox="0 0 ${SIZE} ${SIZE}" width="${SIZE}" height="${SIZE}">
          <path data-tip d="${TEARDROP}" fill="${color}" stroke="#fff" stroke-width="2.5" stroke-linejoin="round" style="display:none"/>
          <circle data-round cx="${C}" cy="${C}" r="${R}" fill="${color}" stroke="#fff" stroke-width="2.5"/>
        </svg>
        <div class="absolute inset-0 flex items-center justify-center">${glyph(ink, color)}</div>
      </div>`,
  });
}

/** Point the marker along `headingDeg` while moving; plain disc when parked or heading unknown. */
export function setBusHeading(marker: L.Marker, headingDeg: number | null) {
  const el = marker.getElement();
  if (!el) return;
  const svg = el.querySelector<SVGElement>("[data-heading]");
  const tip = el.querySelector<SVGElement>("[data-tip]");
  const round = el.querySelector<SVGElement>("[data-round]");
  if (!svg || !tip || !round) return;
  const moving = headingDeg !== null && Number.isFinite(headingDeg);
  tip.style.display = moving ? "" : "none";
  round.style.display = moving ? "none" : "";
  svg.style.transform = moving ? `rotate(${headingDeg}deg)` : "";
}

/** Highlight ring around the disc (e.g. the next bus to the selected stop, or a flagged bus). */
export function setBusRing(marker: L.Marker, ring: "next" | "alert" | null) {
  const el = marker.getElement()?.querySelector<HTMLElement>("[data-ring]");
  if (!el) return;
  el.style.boxShadow =
    ring === "alert" ? "0 0 0 3px rgb(245 158 11 / 0.9)" : ring === "next" ? "0 0 0 3px rgb(229 114 0 / 0.55)" : "none";
}
