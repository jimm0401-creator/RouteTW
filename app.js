const map = new maplibregl.Map({
  container: "map",
  style: {
    version: 8,
    sources: {
      osm: {
        type: "raster",
        tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
        tileSize: 256,
        attribution: "&copy; OpenStreetMap contributors",
        maxzoom: 19
      }
    },
    layers: [
      {
        id: "osm",
        type: "raster",
        source: "osm"
      }
    ]
  },
  center: [120.982024, 23.973875],
  zoom: 7,
  minZoom: 6,
  maxZoom: 18,
  dragRotate: false,
  pitchWithRotate: false
});

map.addControl(
  new maplibregl.NavigationControl({
    visualizePitch: false,
    showCompass: false
  }),
  "top-right"
);

const searchForm = document.querySelector("#destination-search");
const searchInput = document.querySelector("#destination-query");
const searchStatus = document.querySelector("#search-status");
const locationButton = document.querySelector("#current-location");
let activeSearchController = null;
let lastSearchStartedAt = 0;
let currentLocationMarker = null;
let locationWatchId = null;
let startPoint = null;
let endPoint = null;
let routeMarkers = { start: null, end: null };
let selectingEndpoint = null;
let routeRequestController = null;
const routeSourceId = "routetw-route";
const routeLayerId = "routetw-route-line";

const startPointLabel = document.querySelector("#start-point-label");
const endPointLabel = document.querySelector("#end-point-label");
const selectStartButton = document.querySelector("#select-start");
const selectEndButton = document.querySelector("#select-end");
const planRouteButton = document.querySelector("#plan-route");
const routeSummary = document.querySelector("#route-summary");
const routeDistance = document.querySelector("#route-distance");
const routeDuration = document.querySelector("#route-duration");

function setSearchStatus(message, state = "info") {
  searchStatus.textContent = message;
  searchStatus.dataset.state = state;
  searchStatus.hidden = !message;
}

function waitForSearchSlot(milliseconds, signal) {
  if (milliseconds <= 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);

    function abort() {
      clearTimeout(timer);
      reject(new DOMException("Search cancelled", "AbortError"));
    }

    signal.addEventListener("abort", abort, { once: true });
  });
}

function formatDistance(meters) {
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} 公里`;
  return `${Math.round(meters)} 公尺`;
}

function formatDuration(seconds) {
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${Math.max(1, minutes)} 分鐘`;
  return minutes === 0 ? `${hours} 小時` : `${hours} 小時 ${minutes} 分`;
}

function clearRouteDisplay() {
  const source = map.getSource(routeSourceId);
  if (source) {
    source.setData({
      type: "FeatureCollection",
      features: []
    });
  }
  routeSummary.hidden = true;
}

function setEndpoint(type, point) {
  routeRequestController?.abort();
  routeRequestController = null;
  selectingEndpoint = null;
  selectStartButton.classList.remove("is-active");
  selectEndButton.classList.remove("is-active");
  map.getCanvas().classList.remove("route-map-select");
  clearRouteDisplay();

  const endpoint = {
    coordinates: point.coordinates,
    label: point.label
  };
  const isStart = type === "start";
  if (isStart) {
    startPoint = endpoint;
    startPointLabel.textContent = endpoint.label;
  } else {
    endPoint = endpoint;
    endPointLabel.textContent = endpoint.label;
  }

  routeMarkers[type]?.remove();
  const markerElement = document.createElement("div");
  markerElement.className = `route-point-marker route-point-marker-${type}`;
  markerElement.textContent = isStart ? "A" : "B";
  routeMarkers[type] = new maplibregl.Marker({ element: markerElement, anchor: "center" })
    .setLngLat(endpoint.coordinates)
    .addTo(map);
  planRouteButton.disabled = !startPoint || !endPoint;
}

function renderRoute(data) {
  const routeFeature = {
    type: "Feature",
    properties: {},
    geometry: data.geometry
  };
  const source = map.getSource(routeSourceId);

  if (source) {
    source.setData(routeFeature);
  } else {
    map.addSource(routeSourceId, {
      type: "geojson",
      data: routeFeature
    });
    map.addLayer({
      id: routeLayerId,
      type: "line",
      source: routeSourceId,
      layout: {
        "line-cap": "round",
        "line-join": "round"
      },
      paint: {
        "line-color": "#2878e8",
        "line-width": 6,
        "line-opacity": 0.9
      }
    });
  }

  routeSummary.hidden = false;
  routeDistance.textContent = formatDistance(data.distance);
  routeDuration.textContent = formatDuration(data.duration);
  const coordinates = data.geometry.coordinates;
  const bounds = coordinates.reduce(
    (result, coordinate) => result.extend(coordinate),
    new maplibregl.LngLatBounds(coordinates[0], coordinates[0])
  );
  map.fitBounds(bounds, { padding: { top: 110, right: 70, bottom: 300, left: 70 }, maxZoom: 15 });
}

selectStartButton.addEventListener("click", () => {
  selectingEndpoint = "start";
  selectStartButton.classList.add("is-active");
  selectEndButton.classList.remove("is-active");
  map.getCanvas().classList.add("route-map-select");
  setSearchStatus("請在地圖上點選起點 A。");
});

selectEndButton.addEventListener("click", () => {
  selectingEndpoint = "end";
  selectEndButton.classList.add("is-active");
  selectStartButton.classList.remove("is-active");
  map.getCanvas().classList.add("route-map-select");
  setSearchStatus("請在地圖上點選目的地 B。");
});

map.on("click", (event) => {
  if (!selectingEndpoint) return;
  const type = selectingEndpoint;
  const coordinates = [event.lngLat.lng, event.lngLat.lat];
  setEndpoint(type, {
    coordinates,
    label: `${event.lngLat.lat.toFixed(5)}, ${event.lngLat.lng.toFixed(5)}`
  });
  setSearchStatus(type === "start" ? "起點 A 已設定。" : "目的地 B 已設定。");
});

planRouteButton.addEventListener("click", async () => {
  if (!startPoint || !endPoint || planRouteButton.disabled) return;
  routeRequestController?.abort();
  const controller = new AbortController();
  routeRequestController = controller;
  const requestedStart = startPoint;
  const requestedEnd = endPoint;
  planRouteButton.disabled = true;
  planRouteButton.setAttribute("aria-busy", "true");
  setSearchStatus("正在使用 OSRM 規劃路線…");

  try {
    const [startLng, startLat] = requestedStart.coordinates;
    const [endLng, endLat] = requestedEnd.coordinates;
    const url = new URL(
      `https://router.project-osrm.org/route/v1/driving/${startLng},${startLat};${endLng},${endLat}`
    );
    url.searchParams.set("overview", "full");
    url.searchParams.set("geometries", "geojson");
    url.searchParams.set("steps", "false");

    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`OSRM returned HTTP ${response.status}`);
    const result = await response.json();
    const route = result.routes?.[0];
    if (result.code !== "Ok" || !route?.geometry?.coordinates?.length) {
      setSearchStatus("找不到這兩個地點之間的可行路線。", "error");
      return;
    }

    if (startPoint !== requestedStart || endPoint !== requestedEnd) return;
    renderRoute(route);
    setSearchStatus("路線規劃完成。");
  } catch (error) {
    if (error.name === "AbortError") return;
    console.error("Route planning failed:", error);
    setSearchStatus("路線服務暫時無法使用，請稍後再試。", "error");
  } finally {
    if (routeRequestController === controller) {
      routeRequestController = null;
      planRouteButton.disabled = !startPoint || !endPoint;
      planRouteButton.removeAttribute("aria-busy");
    }
  }
});

searchForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = searchInput.value.trim();

  if (!query) {
    setSearchStatus("請輸入要搜尋的台灣地點。", "error");
    searchInput.focus();
    return;
  }

  activeSearchController?.abort();
  const controller = new AbortController();
  activeSearchController = controller;
  searchInput.setAttribute("aria-busy", "true");
  setSearchStatus("正在搜尋台灣地點…");

  try {
    const delay = Math.max(0, 1000 - (Date.now() - lastSearchStartedAt));
    await waitForSearchSlot(delay, controller.signal);
    lastSearchStartedAt = Date.now();

    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("q", query);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("countrycodes", "tw");
    url.searchParams.set("limit", "1");
    url.searchParams.set("accept-language", "zh-TW");

    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`Nominatim returned HTTP ${response.status}`);
    }

    const results = await response.json();
    if (!Array.isArray(results) || results.length === 0) {
      setSearchStatus("找不到符合的台灣地點，請調整搜尋關鍵字。", "error");
      return;
    }

    const result = results[0];
    const longitude = Number(result.lon);
    const latitude = Number(result.lat);
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) {
      throw new Error("Nominatim returned invalid coordinates");
    }

    const coordinates = [longitude, latitude];
    map.flyTo({ center: coordinates, zoom: 15, essential: true });
    setEndpoint("end", {
      coordinates,
      label: result.name || result.display_name || query
    });
    setSearchStatus(`已移至：${result.name || result.display_name || query}`);
  } catch (error) {
    if (error.name === "AbortError") return;
    console.error("Destination search failed:", error);
    setSearchStatus("搜尋暫時無法使用，請稍後再試。", "error");
  } finally {
    if (activeSearchController === controller) {
      activeSearchController = null;
      searchInput.removeAttribute("aria-busy");
    }
  }
});

locationButton.addEventListener("click", () => {
  if (!navigator.geolocation) {
    setSearchStatus("此瀏覽器不支援定位功能。", "error");
    return;
  }

  locationButton.classList.add("is-locating");
  locationButton.setAttribute("aria-busy", "true");
  setSearchStatus("正在取得目前位置…");

  if (locationWatchId !== null) {
    navigator.geolocation.clearWatch(locationWatchId);
  }

  locationWatchId = navigator.geolocation.watchPosition(
    (position) => {
      const coordinates = [position.coords.longitude, position.coords.latitude];
      const isFirstLocation = currentLocationMarker === null;

      if (currentLocationMarker === null) {
        const markerElement = document.createElement("div");
        markerElement.className = "current-location-marker";
        currentLocationMarker = new maplibregl.Marker({
          element: markerElement
        })
          .setLngLat(coordinates)
          .addTo(map);
      } else {
        currentLocationMarker.setLngLat(coordinates);
      }

      if (isFirstLocation) {
        map.flyTo({ center: coordinates, zoom: 16, essential: true });
      }

      if (isFirstLocation) {
        setEndpoint("start", {
          coordinates,
          label: "目前位置"
        });
      }
      locationButton.classList.remove("is-locating");
      locationButton.removeAttribute("aria-busy");
      setSearchStatus("目前位置已更新");
    },
    (error) => {
      locationButton.classList.remove("is-locating");
      locationButton.removeAttribute("aria-busy");

      if (error.code === error.PERMISSION_DENIED) {
        setSearchStatus("定位權限遭拒絕，請允許瀏覽器取得位置。", "error");
      } else if (error.code === error.POSITION_UNAVAILABLE) {
        setSearchStatus("目前無法取得位置資訊。", "error");
      } else if (error.code === error.TIMEOUT) {
        setSearchStatus("取得位置逾時，請再試一次。", "error");
      } else {
        setSearchStatus("定位暫時無法使用。", "error");
      }
    },
    {
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 3000
    }
  );
});
