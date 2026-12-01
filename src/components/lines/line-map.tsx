"use client";

import { useEffect, useRef } from "react";
import L from "leaflet";
import { LocateFixed, Maximize, Minus, Plus } from "lucide-react";
import { toast } from "sonner";
import { attachUserLocation, centreOnUser } from "@/components/map/user-location";
import type { TransitLine } from "@/lib/lines";
import { busIcon, setBusHeading } from "@/components/map/bus-marker";
import type { LineVehicle } from "@/services/lineFeeds";

interface Props {
  line: TransitLine;
  /** Null: no stop selected, whole line shown. */
  selectedStopId: string | null;
  /** Called with the tapped stop; tapping the selected stop again is the parent's cue to deselect. */
  onSelectStop: (id: string) => void;
  vehicles: LineVehicle[];
}

function lineBounds(line: TransitLine): L.LatLngBounds {
  const pts: L.LatLngExpression[] = [...line.paths.flat(), ...line.stops.map((s) => [s.lat, s.lon] as [number, number])];
  return L.latLngBounds(pts.length ? pts : [[38.0336, -78.508]]);
}

function stopStyle(selected: boolean): L.CircleMarkerOptions {
  return selected
    ? { radius: 8, color: "#ffffff", weight: 3, fillColor: "#e57200", fillOpacity: 1 }
    : { radius: 5, color: "#232d4b", weight: 2, fillColor: "#ffffff", fillOpacity: 1 };
}

/** Leaflet map of one line: its shape(s), stops and (for UTS lines) live buses. */
export default function LineMap({ line, selectedStopId, onSelectStop, vehicles }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const stopMarkers = useRef(new Map<string, L.CircleMarker>());
  const busMarkers = useRef(new Map<string, L.Marker>());
  const onSelectRef = useRef(onSelectStop);
  useEffect(() => {
    onSelectRef.current = onSelectStop;
  }, [onSelectStop]);

  // Build the map for this line (the parent remounts this component when the line changes).
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const bounds = lineBounds(line);
    const map = L.map(containerRef.current, { zoomControl: false, zoomSnap: 0.25, zoomDelta: 0.5, minZoom: 11, maxZoom: 19 });
    mapRef.current = map;
    const detachUser = attachUserLocation(map);
    map.fitBounds(bounds, { padding: [40, 40] });
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
      className: "tt-basemap",
    }).addTo(map);

    for (const path of line.paths) {
      L.polyline(path, { color: "#ffffff", weight: 9, opacity: 0.95, interactive: false, lineJoin: "round" }).addTo(map);
    }
    for (const path of line.paths) {
      L.polyline(path, { color: line.color, weight: 4.5, opacity: 1, interactive: false, lineJoin: "round" }).addTo(map);
    }

    const stops = stopMarkers.current;
    for (const stop of line.stops) {
      if (stops.has(stop.id)) continue;
      const m = L.circleMarker([stop.lat, stop.lon], { ...stopStyle(false), bubblingMouseEvents: false })
        .bindTooltip(escapeHtml(stop.name), { className: "tt-tooltip", direction: "top", offset: [0, -6] })
        .on("click", () => onSelectRef.current(stop.id))
        .addTo(map);
      stops.set(stop.id, m);
    }

    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(containerRef.current);
    const buses = busMarkers.current;
    return () => {
      detachUser();
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      stops.clear();
      buses.clear();
    };
  }, [line]);

  // Clearing the selection zooms back out to the whole line.
  const hadSelection = useRef(selectedStopId !== null);
  useEffect(() => {
    for (const [id, m] of stopMarkers.current) {
      const sel = id === selectedStopId;
      m.setStyle(stopStyle(sel));
      if (sel) m.bringToFront();
    }
    if (selectedStopId === null && hadSelection.current) mapRef.current?.fitBounds(lineBounds(line), { padding: [40, 40] });
    hadSelection.current = selectedStopId !== null;
  }, [selectedStopId, line]);

  // Live buses: add / move / remove markers to match the latest report.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const markers = busMarkers.current;
    const seen = new Set<string>();
    for (const v of vehicles) {
      seen.add(v.vehicleId);
      let m = markers.get(v.vehicleId);
      if (!m) {
        m = L.marker([v.lat, v.lon], { icon: busIcon(line.color), zIndexOffset: 1000, keyboard: false })
          .bindTooltip("", { className: "tt-tooltip", direction: "top", offset: [0, -16] })
          .addTo(map);
        markers.set(v.vehicleId, m);
      }
      m.setLatLng([v.lat, v.lon]);
      const ageSec = Math.max(0, Math.round((Date.now() - v.timestamp) / 1000));
      const speed = v.speedMps != null ? `${Math.round(v.speedMps * 2.237)} mph` : "";
      m.setTooltipContent(
        `<div class="font-semibold">Bus ${escapeHtml(v.callName)}</div><div class="opacity-80">${[speed, `reported ${ageSec}s ago`].filter(Boolean).join(" · ")}</div>`,
      );
      setBusHeading(m, v.headingDeg != null && (v.speedMps ?? 0) >= 0.5 ? v.headingDeg : null);
    }
    for (const [id, m] of markers) {
      if (!seen.has(id)) {
        m.remove();
        markers.delete(id);
      }
    }
  }, [vehicles, line]);

  const locateMe = () => {
    const map = mapRef.current;
    const error = map ? centreOnUser(map) : null;
    if (error) toast.error(error);
  };
  const zoom = (d: number) => (d > 0 ? mapRef.current?.zoomIn(1) : mapRef.current?.zoomOut(1));
  const fit = () => mapRef.current?.fitBounds(lineBounds(line), { padding: [40, 40] });

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" role="application" aria-label={`${line.name} map`} />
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
        <div className="h-px bg-border" />
        <MapButton label="Show my location" onClick={locateMe}>
          <LocateFixed />
        </MapButton>
      </div>
      <div className="absolute right-3 bottom-6 z-[500] hidden rounded-xl border bg-white/95 px-3 py-2.5 text-[11px] text-muted-foreground shadow-sm backdrop-blur sm:block">
        <div className="mb-1.5 max-w-44 truncate text-[10px] font-semibold tracking-wide text-navy uppercase">{line.name}</div>
        <div className="grid grid-cols-[18px_1fr] items-center gap-x-2 gap-y-1">
          <span className="h-1.5 w-4 rounded-full ring-2 ring-white" style={{ background: line.color }} />
          <span>{line.agency === "uts" ? "Route (TransLoc)" : "Route (CAT GTFS)"}</span>
          <span className="mx-auto size-2.5 rounded-full border-2 border-navy bg-white" />
          <span>Stop</span>
          <span className="mx-auto size-3 rounded-full border-2 border-white bg-orange shadow" />
          <span>Selected stop</span>
          <span className="mx-auto size-3 rounded-full border-2 border-white bg-[#1a73e8] shadow" />
          <span>You</span>
          {line.agency === "uts" && (
            <>
              <span className="mx-auto size-3.5 rounded-full border-2 border-white shadow" style={{ background: line.color }} />
              <span>Bus (live)</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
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
