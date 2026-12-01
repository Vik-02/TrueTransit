import L from "leaflet";

/**
 * The rider's own position as a blue dot (with a pale accuracy circle) on every map.
 * One browser geolocation watch is shared by all maps; it starts when the first map
 * mounts. The position never leaves the browser.
 */

export interface UserLocation {
  lat: number;
  lon: number;
  accuracyM: number;
  at: number;
}

interface State {
  loc: UserLocation | null;
  error: string | null;
}

let state: State = { loc: null, error: null };
let watchId: number | null = null;
const listeners = new Set<() => void>();

function set(next: Partial<State>) {
  state = { ...state, ...next };
  listeners.forEach((l) => l());
}

export function getUserLocation(): State {
  return state;
}

/** Start watching the device position (asks for permission the first time). Safe to call repeatedly. */
export function startUserLocation() {
  if (watchId !== null || typeof navigator === "undefined") return;
  if (!("geolocation" in navigator)) {
    set({ error: "This browser can't share your location." });
    return;
  }
  watchId = navigator.geolocation.watchPosition(
    (p) => set({ loc: { lat: p.coords.latitude, lon: p.coords.longitude, accuracyM: p.coords.accuracy, at: p.timestamp }, error: null }),
    (e) => {
      if (e.code === e.PERMISSION_DENIED) {
        // Stop so a later tap on "Show my location" can ask again.
        if (watchId !== null) navigator.geolocation.clearWatch(watchId);
        watchId = null;
        set({ loc: null, error: "Location permission is turned off for this site." });
      } else if (!state.loc) {
        set({ error: "Couldn't get your location." });
      }
    },
    { enableHighAccuracy: true, maximumAge: 10_000, timeout: 30_000 },
  );
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const dotIcon = L.divIcon({
  className: "tt-stop-marker",
  iconSize: [22, 22],
  iconAnchor: [11, 11],
  html: `
    <div class="relative size-[22px]" role="img" aria-label="Your location">
      <span class="tt-pulse absolute inset-0 rounded-full bg-[#1a73e8]/40"></span>
      <span class="absolute inset-[4px] rounded-full border-[2.5px] border-white bg-[#1a73e8] shadow-[0_1px_4px_rgb(15_23_42/0.4)]"></span>
    </div>`,
});

/** Draw the blue dot on `map` and keep it updated. Returns a cleanup function. */
export function attachUserLocation(map: L.Map): () => void {
  let accuracy: L.Circle | null = null;
  let dot: L.Marker | null = null;
  const draw = () => {
    const { loc } = state;
    if (!loc) {
      accuracy?.remove();
      dot?.remove();
      accuracy = dot = null;
      return;
    }
    const at: L.LatLngExpression = [loc.lat, loc.lon];
    if (!dot) {
      accuracy = L.circle(at, { radius: loc.accuracyM, color: "#1a73e8", weight: 1, opacity: 0.35, fillColor: "#1a73e8", fillOpacity: 0.1, interactive: false }).addTo(map);
      dot = L.marker(at, { icon: dotIcon, zIndexOffset: 900, keyboard: false })
        .bindTooltip("You are here", { className: "tt-tooltip", direction: "top", offset: [0, -10] })
        .addTo(map);
    } else {
      dot.setLatLng(at);
      accuracy!.setLatLng(at).setRadius(loc.accuracyM);
    }
  };
  draw();
  const unsubscribe = subscribe(draw);
  startUserLocation();
  return () => {
    unsubscribe();
    accuracy?.remove();
    dot?.remove();
  };
}

/**
 * "Show my location" button action: centre the map on the dot, or ask for the position
 * if it isn't known yet (then centre once it arrives). Returns an error message to show, if any.
 */
export function centreOnUser(map: L.Map): string | null {
  const { loc, error } = state;
  if (loc) {
    map.setView([loc.lat, loc.lon], Math.max(map.getZoom(), 16));
    return null;
  }
  if (watchId === null) startUserLocation();
  const off = subscribe(() => {
    if (!state.loc) return;
    off();
    map.setView([state.loc.lat, state.loc.lon], Math.max(map.getZoom(), 16));
  });
  setTimeout(off, 30_000);
  return error;
}
