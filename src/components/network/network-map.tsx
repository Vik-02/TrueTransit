"use client";

import { useEffect, useRef } from "react";
import L from "leaflet";
import { LocateFixed, Maximize, Minus, Plus } from "lucide-react";
import { toast } from "sonner";
import { attachUserLocation, centreOnUser } from "@/components/map/user-location";
import type { LatLon } from "@/lib/lines";
import type { Network } from "@/lib/network";
import type { NetworkVehicle } from "@/services/lineFeeds";
import { busIcon, setBusHeading } from "@/components/map/bus-marker";

export interface MapLeg {
  path: LatLon[];
  color: string;
  walk?: boolean;
}

export interface MapHighlight {
  /** Lines to emphasise; the rest fade. Null shows every line normally. */
  lineIds: Set<string> | null;
  legs: MapLeg[];
  from: LatLon | null;
  to: LatLon | null;
  /** Fit the view to the legs when they change. */
  fit: boolean;
}

interface Props {
  net: Network;
  vehicles: NetworkVehicle[];
  selectedStationId: string | null;
  onSelectStation: (id: string) => void;
  highlight: MapHighlight;
  /** When set, a tap on the map picks a point instead of panning to stations. */
  picking: "from" | "to" | null;
  onPick: (lat: number, lon: number) => void;
  /** Changes whenever the view should zoom back out to every stop (e.g. a stop was deselected). */
  resetViewKey?: number;
}

const GROUNDS: LatLon = [38.0356, -78.5034];

function endpointIcon(kind: "from" | "to") {
  const color = kind === "from" ? "#059669" : "#e57200";
  return L.divIcon({
    className: "tt-stop-marker",
    iconSize: [26, 34],
    iconAnchor: [13, 32],
    html: `<svg viewBox="0 0 26 34" width="26" height="34"><path d="M13 33s11-11.5 11-20A11 11 0 0 0 2 13c0 8.5 11 20 11 20z" fill="${color}" stroke="#fff" stroke-width="2"/><circle cx="13" cy="13" r="4.2" fill="#fff"/></svg>`,
  });
}

/** Every line on one map, with stations, live buses, and an optional trip highlighted. */
/** Radius (px) around the selected stop that counts as tapping it. */
const SELECTED_TAP_PX = 14;
/** Furthest (px) from a stop's centre that a marker tap is matched to it. */
const STOP_TAP_PX = 12;

export default function NetworkMap({ net, vehicles, selectedStationId, onSelectStation, highlight, picking, onPick, resetViewKey = 0 }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const lineLayers = useRef(new Map<string, L.Polyline[]>());
  const stationLayers = useRef(new Map<string, L.CircleMarker>());
  const busMarkers = useRef(new Map<string, L.Marker>());
  const overlay = useRef<L.LayerGroup | null>(null);
  const halo = useRef<L.CircleMarker | null>(null);
  const handlers = useRef({ onSelectStation, onPick, picking, selectedStationId });
  /** Map tap at a container point: start/end pick, or select/deselect the stop there. */
  const tapAt = useRef<(e: L.LeafletMouseEvent, fallback: string | null) => void>(() => {});
  useEffect(() => {
    handlers.current = { onSelectStation, onPick, picking, selectedStationId };
  }, [onSelectStation, onPick, picking, selectedStationId]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, { zoomControl: false, zoomSnap: 0.25, zoomDelta: 0.5, minZoom: 11, maxZoom: 19, preferCanvas: true });
    mapRef.current = map;
    const detachUser = attachUserLocation(map);
    map.setView(GROUNDS, 14.25);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      maxZoom: 19,
      className: "tt-basemap",
    }).addTo(map);

    // CAT under UTS, so the campus lines read first.
    const ordered = [...net.lines].sort((a, b) => (a.agency === b.agency ? 0 : a.agency === "cat" ? -1 : 1));
    for (const line of ordered) {
      const layers: L.Polyline[] = [];
      for (const path of line.paths) {
        layers.push(L.polyline(path, { color: "#ffffff", weight: 6, opacity: 0.9, interactive: false, lineJoin: "round" }).addTo(map));
        layers.push(L.polyline(path, { color: line.color, weight: 3, opacity: 0.9, interactive: false, lineJoin: "round" }).addTo(map));
      }
      lineLayers.current.set(line.id, layers);
    }

    /**
     * Which stop a tap at `p` means. Stops across the street from each other overlap, so the
     * selected stop wins anywhere near it (tapping it again always deselects); otherwise the
     * stop whose centre is closest, not whichever marker happens to be drawn on top.
     */
    const tappedStation = (p: L.Point): string | null => {
      const selId = handlers.current.selectedStationId;
      const sel = selId ? net.stationById.get(selId) : null;
      if (sel && map.latLngToContainerPoint([sel.lat, sel.lon]).distanceTo(p) <= SELECTED_TAP_PX) return sel.id;
      let best: { id: string; d: number } | null = null;
      for (const s of net.stations) {
        const d = map.latLngToContainerPoint([s.lat, s.lon]).distanceTo(p);
        if (d <= STOP_TAP_PX && (!best || d < best.d)) best = { id: s.id, d };
      }
      return best?.id ?? null;
    };

    halo.current = L.circleMarker(GROUNDS, { radius: 15, weight: 0, fillColor: "#e57200", fillOpacity: 0, interactive: false }).addTo(map);
    for (const st of net.stations) {
      const multi = st.lineIds.length > 1;
      const m = L.circleMarker([st.lat, st.lon], {
        radius: multi ? 5.5 : 4.5,
        color: "#232d4b",
        weight: multi ? 2.5 : 1.75,
        fillColor: "#ffffff",
        fillOpacity: 1,
        bubblingMouseEvents: false,
      })
        .bindTooltip(`${escapeHtml(st.name)}<div class="opacity-80">${st.lineIds.length} ${st.lineIds.length === 1 ? "line" : "lines"}</div>`, {
          className: "tt-tooltip",
          direction: "top",
          offset: [0, -6],
        })
        .on("click", (e: L.LeafletMouseEvent) => {
          if (handlers.current.picking) return handlers.current.onPick(st.lat, st.lon);
          tapAt.current(e, st.id);
        })
        .addTo(map);
      stationLayers.current.set(st.id, m);
    }
    overlay.current = L.layerGroup().addTo(map);
    tapAt.current = (e, fallback) => {
      const h = handlers.current;
      if (h.picking) return h.onPick(e.latlng.lat, e.latlng.lng);
      const id = tappedStation(e.containerPoint) ?? fallback;
      if (id) h.onSelectStation(id);
    };
    // Empty map: only a near miss of the selected stop counts (it deselects).
    map.on("click", (e: L.LeafletMouseEvent) => {
      const h = handlers.current;
      if (h.picking) return h.onPick(e.latlng.lat, e.latlng.lng);
      if (h.selectedStationId && tappedStation(e.containerPoint) === h.selectedStationId) h.onSelectStation(h.selectedStationId);
    });

    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(containerRef.current);
    const lines = lineLayers.current;
    const stations = stationLayers.current;
    const buses = busMarkers.current;
    return () => {
      detachUser();
      ro.disconnect();
      map.remove();
      mapRef.current = null;
      lines.clear();
      stations.clear();
      buses.clear();
    };
  }, [net]);

  // Emphasise some lines, draw the trip, mark start / destination.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const emph = highlight.lineIds;
    for (const [id, layers] of lineLayers.current) {
      const on = !emph || emph.has(id);
      layers.forEach((l, k) => {
        const casing = k % 2 === 0;
        l.setStyle({ opacity: on ? 0.9 : casing ? 0.25 : 0.18, weight: casing ? (on && emph ? 8 : 6) : on && emph ? 4.5 : 3 });
        if (on && emph) l.bringToFront();
      });
    }
    for (const [id, m] of stationLayers.current) {
      const st = net.stationById.get(id)!;
      const on = !emph || st.lineIds.some((l) => emph.has(l));
      m.setStyle({ opacity: on ? 1 : 0.3, fillOpacity: on ? 1 : 0.3 });
      if (on) m.bringToFront();
    }
    const g = overlay.current!;
    g.clearLayers();
    for (const leg of highlight.legs) {
      if (leg.walk) {
        L.polyline(leg.path, { color: "#232d4b", weight: 3, opacity: 0.85, dashArray: "2 7", lineCap: "round", interactive: false }).addTo(g);
      } else {
        L.polyline(leg.path, { color: "#232d4b", weight: 11, opacity: 0.9, interactive: false, lineJoin: "round" }).addTo(g);
        L.polyline(leg.path, { color: leg.color, weight: 6.5, opacity: 1, interactive: false, lineJoin: "round" }).addTo(g);
      }
    }
    if (highlight.from) L.marker(highlight.from, { icon: endpointIcon("from"), interactive: false, keyboard: false, zIndexOffset: 2000 }).addTo(g);
    if (highlight.to) L.marker(highlight.to, { icon: endpointIcon("to"), interactive: false, keyboard: false, zIndexOffset: 2000 }).addTo(g);
    if (highlight.fit) {
      const pts = [...highlight.legs.flatMap((l) => l.path), ...(highlight.from ? [highlight.from] : []), ...(highlight.to ? [highlight.to] : [])];
      if (pts.length > 1) map.fitBounds(L.latLngBounds(pts), { padding: [48, 48], maxZoom: 17 });
      else if (pts.length === 1) map.setView(pts[0], Math.max(map.getZoom(), 15));
    }
  }, [highlight, net]);

  useEffect(() => {
    const map = mapRef.current;
    const st = selectedStationId ? net.stationById.get(selectedStationId) : null;
    for (const [id, m] of stationLayers.current) {
      const sel = id === selectedStationId;
      m.setStyle(sel ? { fillColor: "#e57200", color: "#ffffff", weight: 3, radius: 8 } : { fillColor: "#ffffff", color: "#232d4b", radius: net.stationById.get(id)!.lineIds.length > 1 ? 5.5 : 4.5 });
      if (sel) m.bringToFront();
    }
    if (!map || !st) {
      halo.current?.setStyle({ fillOpacity: 0 });
      return;
    }
    halo.current?.setLatLng([st.lat, st.lon]).setStyle({ fillOpacity: 0.18 });
    if (!map.getBounds().pad(-0.1).contains([st.lat, st.lon])) map.panTo([st.lat, st.lon]);
  }, [selectedStationId, net]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const markers = busMarkers.current;
    const seen = new Set<string>();
    for (const v of vehicles) {
      const key = `${v.lineId}:${v.vehicleId}`;
      const line = net.lineById.get(v.lineId);
      if (!line) continue;
      seen.add(key);
      let m = markers.get(key);
      if (!m) {
        m = L.marker([v.lat, v.lon], { icon: busIcon(line.color), zIndexOffset: 1000, keyboard: false })
          .bindTooltip("", { className: "tt-tooltip", direction: "top", offset: [0, -16] })
          // Buses wait at stops, on top of the stop marker: a tap there means the stop.
          .on("click", (e: L.LeafletMouseEvent) => tapAt.current(e, null))
          .addTo(map);
        markers.set(key, m);
      }
      m.setLatLng([v.lat, v.lon]);
      m.setTooltipContent(`<div class="font-semibold">${escapeHtml(line.name)} · Bus ${escapeHtml(v.callName)}</div>${line.variant ? `<div class="opacity-80">${escapeHtml(line.variant)}</div>` : ""}`);
      setBusHeading(m, v.headingDeg != null && (v.speedMps ?? 0) >= 0.5 ? v.headingDeg : null);
      const el = m.getElement();
      if (el) el.style.opacity = !highlight.lineIds || highlight.lineIds.has(v.lineId) ? "1" : "0.35";
    }
    for (const [k, m] of markers) {
      if (!seen.has(k)) {
        m.remove();
        markers.delete(k);
      }
    }
  }, [vehicles, net, highlight.lineIds]);

  useEffect(() => {
    containerRef.current?.classList.toggle("cursor-crosshair", !!picking);
  }, [picking]);

  useEffect(() => {
    if (resetViewKey === 0) return;
    const pts = net.stations.map((s) => [s.lat, s.lon] as LatLon);
    if (pts.length) mapRef.current?.fitBounds(L.latLngBounds(pts), { padding: [32, 32] });
  }, [resetViewKey, net]);

  const locateMe = () => {
    const map = mapRef.current;
    const error = map ? centreOnUser(map) : null;
    if (error) toast.error(error);
  };
  const zoom = (d: number) => (d > 0 ? mapRef.current?.zoomIn(1) : mapRef.current?.zoomOut(1));
  const fitAll = () => {
    const pts = net.stations.map((s) => [s.lat, s.lon] as LatLon);
    if (pts.length) mapRef.current?.fitBounds(L.latLngBounds(pts), { padding: [32, 32] });
  };

  return (
    <div className="relative h-full w-full">
      <div ref={containerRef} className="h-full w-full" role="application" aria-label="Map of every bus line" />
      <div className="absolute top-3 right-3 z-[500] flex flex-col overflow-hidden rounded-xl border bg-white shadow-sm">
        <MapButton label="Zoom in" onClick={() => zoom(1)}>
          <Plus />
        </MapButton>
        <div className="h-px bg-border" />
        <MapButton label="Zoom out" onClick={() => zoom(-1)}>
          <Minus />
        </MapButton>
        <div className="h-px bg-border" />
        <MapButton label="Show every line" onClick={fitAll}>
          <Maximize />
        </MapButton>
        <div className="h-px bg-border" />
        <MapButton label="Show my location" onClick={locateMe}>
          <LocateFixed />
        </MapButton>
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
