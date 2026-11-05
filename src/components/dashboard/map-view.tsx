"use client";

import { useEffect, useRef } from "react";
import L from "leaflet";
import { Maximize, Minus, Plus } from "lucide-react";
import { route } from "@/lib/route";
import { getController } from "@/lib/sim/store";
import { formatClock } from "@/lib/format";
import type { Snapshot } from "@/lib/sim/controller";

interface Props {
  sim: Snapshot;
  selectedStop: number;
  onSelectStop: (index: number) => void;
}

const ROUTE_LATLNGS = route.path.map(([lat, lon]) => L.latLng(lat, lon));
const ROUTE_BOUNDS = L.latLngBounds(ROUTE_LATLNGS);

function busIcon(n: number) {
  return L.divIcon({
    className: "tt-bus-marker",
    iconSize: [40, 40],
    iconAnchor: [20, 20],
    html: `
      <div class="relative size-10" data-bus>
        <div data-ring class="absolute inset-0 rounded-full"></div>
        <div data-heading class="tt-bus absolute inset-0">
          <svg viewBox="0 0 40 40" class="absolute inset-0"><path d="M20 1.5 L25.5 9 L14.5 9 Z" fill="var(--orange)" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/></svg>
        </div>
        <div data-body class="absolute inset-[7px] flex items-center justify-center rounded-full border-2 border-white bg-[var(--navy)] text-[12px] font-semibold text-white shadow-[0_4px_12px_rgb(15_23_42/0.35)]">${n}</div>
        <div data-flag class="absolute -top-0.5 -right-0.5 hidden size-3.5 rounded-full border-2 border-white bg-amber-500"></div>
      </div>`,
  });
}

/** Small chevrons along the route showing direction of travel (the Gold Line runs as a one-way loop). */
function directionMarkers(): L.Marker[] {
  const out: L.Marker[] = [];
  for (let s = 180; s < route.length; s += 420) {
    const p = route.pointAt(s);
    out.push(
      L.marker([p.lat, p.lon], {
        interactive: false,
        keyboard: false,
        icon: L.divIcon({
          className: "tt-stop-marker",
          iconSize: [14, 14],
          iconAnchor: [7, 7],
          html: `<svg viewBox="0 0 14 14" style="transform: rotate(${p.heading}deg)"><path d="M3.5 9 L7 4.5 L10.5 9" fill="none" stroke="#7a5a00" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
        }),
      }),
    );
  }
  return out;
}

export default function MapView({ sim, selectedStop, onSelectStop }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const stopLayers = useRef<L.CircleMarker[]>([]);
  const selectedHalo = useRef<L.CircleMarker | null>(null);
  const busMarkers = useRef(new Map<string, L.Marker>());
  const onSelectRef = useRef(onSelectStop);
  useEffect(() => {
    onSelectRef.current = onSelectStop;
  }, [onSelectStop]);

  // Create the map once.
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      zoomControl: false,
      zoomSnap: 0.25,
      zoomDelta: 0.5,
      attributionControl: true,
      preferCanvas: false,
      minZoom: 13,
      maxZoom: 19,
      maxBounds: ROUTE_BOUNDS.pad(1.2),
    });
    mapRef.current = map;
    map.fitBounds(ROUTE_BOUNDS, { padding: [36, 36] });

    // Standard OpenStreetMap tiles (no key). Softened via CSS (.tt-basemap) so the route reads first.
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
      className: "tt-basemap",
    }).addTo(map);

    L.polyline(ROUTE_LATLNGS, { color: "#ffffff", weight: 10, opacity: 0.95, interactive: false, lineJoin: "round" }).addTo(map);
    L.polyline(ROUTE_LATLNGS, { color: "#d4a017", weight: 5, opacity: 1, interactive: false, lineJoin: "round" }).addTo(map);
    directionMarkers().forEach((m) => m.addTo(map));

    selectedHalo.current = L.circleMarker([0, 0], {
      radius: 16,
      color: "#e57200",
      weight: 0,
      fillColor: "#e57200",
      fillOpacity: 0.18,
      interactive: false,
    }).addTo(map);

    stopLayers.current = route.stops.map((stop) => {
      const label =
        stop.name +
        (route.isLayover(stop.index) ? "<div class=\"opacity-80\">Typical driver break point</div>" : "") +
        (stop.approximate ? "<div class=\"opacity-80\">Approximate location</div>" : "");
      const m = L.circleMarker([stop.lat, stop.lon], { ...stopStyle(stop.index, false), fillOpacity: 1, bubblingMouseEvents: false })
        .bindTooltip(label, { className: "tt-tooltip", direction: "top", offset: [0, -6] })
        .on("click", () => onSelectRef.current(stop.index))
        .addTo(map);
      return m;
    });

    const markers = busMarkers.current;

    // Animate markers every frame. The set of buses can change (live feed vs. simulation),
    // so markers are added and removed to match the controller's current positions.
    let raf = 0;
    let lastIds = "";
    const frame = () => {
      const positions = getController().renderPositions();
      const ids = positions.map((p) => p.id).join("|");
      if (ids !== lastIds) {
        lastIds = ids;
        for (const [id, m] of markers) {
          m.remove();
          markers.delete(id);
        }
        positions.forEach((p, i) => {
          const marker = L.marker([p.lat, p.lon], { icon: busIcon(i + 1), zIndexOffset: 1000, keyboard: false })
            .bindTooltip("", { className: "tt-tooltip", direction: "top", offset: [0, -18] })
            .addTo(map);
          markers.set(p.id, marker);
        });
      }
      for (const p of positions) {
        const m = markers.get(p.id);
        if (!m) continue;
        m.setLatLng([p.lat, p.lon]);
        const heading = m.getElement()?.querySelector<HTMLElement>("[data-heading]");
        if (heading) heading.style.transform = `rotate(${p.heading}deg)`;
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(containerRef.current);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      markers.clear();
    };
  }, []);

  // Selected stop styling.
  useEffect(() => {
    stopLayers.current.forEach((m, i) => {
      const sel = i === selectedStop;
      m.setStyle(stopStyle(i, sel));
      if (sel) m.bringToFront();
    });
    const stop = route.stops[selectedStop];
    selectedHalo.current?.setLatLng([stop.lat, stop.lon]);
  }, [selectedStop]);

  // Bus tooltips + status styling (updates with each snapshot, ~4 Hz).
  const nextForStop = sim.predictionsByStop[selectedStop]?.[0]?.vehicleId;
  useEffect(() => {
    const flagged = new Set(
      sim.activeStationary.filter((e) => e.category === "possible-extended-stop").map((e) => e.vehicleId),
    );
    const onBreak = new Map(
      sim.activeStationary.filter((e) => e.category === "scheduled-layover").map((e) => [e.vehicleId, e.expectedDepartT]),
    );
    for (const v of sim.vehicles) {
      const m = busMarkers.current.get(v.id);
      if (!m) continue;
      const breakDepart = onBreak.get(v.id);
      const status = flagged.has(v.id)
        ? "Possible extended stop"
        : breakDepart != null
          ? `On driver break · leaves ~${formatClock(breakDepart)}`
          : v.mode === "dwelling"
          ? `At ${route.stops[v.atStop ?? 0].name}`
          : `${Math.round(v.speedMps * 2.237)} mph`;
      m.setTooltipContent(
        `<div class="font-semibold">${v.label} · ${v.id}</div><div class="opacity-80">${status}</div><div class="opacity-80">Next: ${route.stops[v.nextStop].name}</div>`,
      );
      const el = m.getElement();
      if (!el) continue;
      el.querySelector<HTMLElement>("[data-flag]")?.classList.toggle("hidden", !flagged.has(v.id));
      const ring = el.querySelector<HTMLElement>("[data-ring]");
      if (ring) ring.style.boxShadow = v.id === nextForStop ? "0 0 0 3px rgb(229 114 0 / 0.55)" : "none";
      const body = el.querySelector<HTMLElement>("[data-body]");
      if (body) body.setAttribute("aria-label", `${v.label}, ${status}`);
    }
  }, [sim.vehicles, sim.activeStationary, nextForStop]);

  const zoom = (d: number) => (d > 0 ? mapRef.current?.zoomIn(1) : mapRef.current?.zoomOut(1));
  const fit = () => mapRef.current?.fitBounds(ROUTE_BOUNDS, { padding: [36, 36] });

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" role="application" aria-label="Gold Line map" />

      <div className="absolute top-3 right-3 z-[500] flex flex-col overflow-hidden rounded-xl border bg-white shadow-sm">
        <MapButton label="Zoom in" onClick={() => zoom(1)}>
          <Plus />
        </MapButton>
        <div className="h-px bg-border" />
        <MapButton label="Zoom out" onClick={() => zoom(-1)}>
          <Minus />
        </MapButton>
        <div className="h-px bg-border" />
        <MapButton label="Fit to route" onClick={fit}>
          <Maximize />
        </MapButton>
      </div>

      <div className="absolute right-3 bottom-6 z-[500] hidden rounded-xl border bg-white/95 px-3 py-2.5 text-[11px] text-muted-foreground shadow-sm backdrop-blur sm:block">
        <div className="mb-1.5 text-[10px] font-semibold tracking-wide text-navy uppercase">Gold Line</div>
        <div className="grid grid-cols-[18px_1fr] items-center gap-x-2 gap-y-1">
          <span className="h-1.5 w-4 rounded-full bg-gold-line ring-2 ring-white" />
          <span>Route (UVA GTFS)</span>
          <span className="mx-auto size-2.5 rounded-full border-2 border-navy bg-white" />
          <span>Stop</span>
          <span className="mx-auto size-3 rounded-full border-2 border-white bg-orange shadow" />
          <span>Selected stop</span>
          <span className="mx-auto size-3 rounded-full border-2 border-white bg-navy shadow" />
          <span>Driver break point</span>
          <span className="mx-auto flex size-4 items-center justify-center rounded-full bg-navy text-[8px] font-semibold text-white">1</span>
          <span>{sim.mode === "live" ? "Shuttle (live)" : "Shuttle (simulated)"}</span>
          <span className="mx-auto size-2.5 rounded-full bg-amber-500" />
          <span>Possible extended stop</span>
        </div>
      </div>
    </div>
  );
}

function stopStyle(index: number, selected: boolean): L.CircleMarkerOptions {
  if (selected) return { radius: 8, color: "#ffffff", weight: 3, fillColor: "#e57200" };
  if (route.isLayover(index)) return { radius: 6.5, color: "#ffffff", weight: 2, fillColor: "#232d4b" };
  return { radius: 5.5, color: "#232d4b", weight: 2, fillColor: "#ffffff" };
}

function MapButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex size-9 items-center justify-center text-navy transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none [&_svg]:size-4"
    >
      {children}
    </button>
  );
}
