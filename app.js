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
  maxZoom: 20,
  maxBounds: [[106, 18], [126, 28]],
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
map.on("load", loadSpeedCameraData);

const searchForm = document.querySelector("#destination-search");
const searchInput = document.querySelector("#destination-query");
const searchStatus = document.querySelector("#search-status");
const searchResults = document.querySelector("#search-results");
const searchResultsHeading = document.querySelector("#search-results-heading");
const searchResultsList = document.querySelector("#search-results-list");
const searchDialog = document.querySelector("#search-dialog");
const settingsDialog = document.querySelector("#settings-dialog");
const historyDialog = document.querySelector("#history-dialog");
const gpsDialog = document.querySelector("#gps-dialog");
const gpsDialogMessage = document.querySelector("#gps-dialog-message");
const appStatus = document.querySelector("#app-status");
const routeOptionsList = document.querySelector("#route-options-list");
const searchLauncher = document.querySelector("#open-search");
const historyList = document.querySelector("#history-list");
const cameraAlert = document.querySelector("#camera-alert");
let activeSearchController = null;
let lastNominatimRequestStartedAt = 0;
let currentLocationMarker = null;
let locationWatchId = null;
let currentCoordinates = null;
let currentSpeedKph = null;
let gpsPositionValid = false;
let lastGpsPositionAt = 0;
let gpsStaleTimer = null;
let currentAccuracyMeters = null;
let previousGpsCoordinates = null;
let currentHeadingDegrees = null;
let currentGpsHeadingDegrees = null;
let startPoint = null;
let endPoint = null;
let routeMarkers = { start: null, end: null };
let selectingEndpoint = null;
let routeRequestController = null;
let endpointValidationController = null;
let plannedRoute = null;
let isNavigating = false;
let navigationProgressMeters = 0;
let routeOptions = [];
let routeReplanController = null;
let routeDeviationFixCount = 0;
let routeReplanPending = false;
let lastGuidanceDistances = new Map();
let lastCameraDistanceById = new Map();
let activeCameraAlert = null;
let cameraAlertClosestDistance = Infinity;
let recentDestinations = [];
let speechRemindersEnabled = true;
let speedCameraFeatures = [];
const routeSourceId = "routetw-route";
const routeLayerId = "routetw-route-line";
const navigationBar = document.querySelector(".navigation-bar");
const routePanel = document.querySelector(".route-panel");
const searchStatusElement = document.querySelector("#app-status");
const searchResultsElement = document.querySelector("#search-results");

const startPointLabel = document.querySelector("#start-point-label");
const endPointLabel = document.querySelector("#end-point-label");
const selectEndButton = document.querySelector("#select-end");
const planRouteButton = document.querySelector("#plan-route");
const routeSummary = document.querySelector("#route-summary");
const navigationGuidance = document.querySelector("#navigation-guidance");
const guidanceArrow = document.querySelector("#guidance-arrow");
const guidanceDistance = document.querySelector("#guidance-distance");
const guidanceName = document.querySelector("#guidance-name");
const guidanceRemainingDistance = document.querySelector("#guidance-remaining-distance");
const guidanceRemainingTime = document.querySelector("#guidance-remaining-time");
const cameraAlertTitle = document.querySelector("#camera-alert-title");
const cameraAlertDistance = document.querySelector("#camera-alert-distance");
const cameraAlertSpeedLimit = document.querySelector("#camera-alert-speed-limit");
const cameraAlertCurrentSpeed = document.querySelector("#camera-alert-current-speed");
const cameraAlertCertainty = document.querySelector("#camera-alert-certainty");
const cameraDataStatus = document.querySelector("#camera-data-status");
const speedCameraSourceId = "routetw-speed-cameras";
const speedCameraClusterLayerId = "routetw-speed-camera-clusters";
const speedCameraClusterCountLayerId = "routetw-speed-camera-cluster-count";
const speedCameraPointLayerId = "routetw-speed-camera-points";
const speedCameraLabelLayerId = "routetw-speed-camera-labels";
const intervalCameraPointLayerId = "routetw-interval-camera-points";
const intervalCameraLabelLayerId = "routetw-interval-camera-labels";

function setSearchStatus(message, state = "info") {
  const status = searchDialog.open ? searchStatus : appStatus;
  const otherStatus = status === searchStatus ? appStatus : searchStatus;
  status.textContent = message;
  status.dataset.state = state;
  status.hidden = !message;
  otherStatus.hidden = true;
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

let nominatimRequestQueue = Promise.resolve();

function waitForNominatimSlot(signal) {
  const requestSlot = nominatimRequestQueue.then(async () => {
    const delay = Math.max(0, 1000 - (Date.now() - lastNominatimRequestStartedAt));
    await waitForSearchSlot(delay, signal);
    lastNominatimRequestStartedAt = Date.now();
  });
  nominatimRequestQueue = requestSlot.catch(() => {});
  return requestSlot;
}

async function isTaiwanCoordinate(coordinates, signal) {
  await waitForNominatimSlot(signal);
  const url = new URL("https://nominatim.openstreetmap.org/reverse");
  url.searchParams.set("lat", String(coordinates[1]));
  url.searchParams.set("lon", String(coordinates[0]));
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("zoom", "3");

  const response = await fetch(url, {
    headers: { Accept: "application/json", "Accept-Language": "zh-TW" },
    signal
  });
  if (!response.ok) {
    throw new Error(`Nominatim reverse lookup returned HTTP ${response.status}`);
  }
  const result = await response.json();
  return result.address?.country_code?.toLowerCase() === "tw";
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

async function loadSpeedCameraData() {
  try {
    const response = await fetch("./data/speed-cameras.geojson");
    if (!response.ok) {
      throw new Error(`Speed camera data returned HTTP ${response.status}`);
    }

    const data = await response.json();
    if (
      data.type !== "FeatureCollection" ||
      !Array.isArray(data.features) ||
      data.features.length === 0 ||
      data.metadata?.source !== "內政部警政署「測速執法設置點」" ||
      data.metadata?.sourceDatasetId !== 7320 ||
      data.metadata?.featureCount !== data.features.length ||
      data.metadata?.license !== "政府資料開放授權條款第1版"
    ) {
      throw new Error("Speed camera dataset has an unexpected format or source.");
    }
    for (const feature of data.features) {
      const coordinates = feature.geometry?.coordinates;
      if (
        feature.geometry?.type !== "Point" ||
        !Array.isArray(coordinates) ||
        coordinates.length < 2 ||
        !coordinates.slice(0, 2).every(Number.isFinite) ||
        coordinates[0] < 117 ||
        coordinates[0] > 123 ||
        coordinates[1] < 20 ||
        coordinates[1] > 27
      ) {
        throw new Error("Speed camera dataset contains an invalid Taiwan coordinate.");
      }
    }

    map.addSource(speedCameraSourceId, {
      type: "geojson",
      data,
      cluster: true,
      clusterMaxZoom: 12,
      clusterRadius: 48
    });
    speedCameraFeatures = data.features;
    map.addLayer({
      id: speedCameraClusterLayerId,
      type: "circle",
      source: speedCameraSourceId,
      filter: ["has", "point_count"],
      paint: {
        "circle-color": "#e75a43",
        "circle-radius": ["step", ["get", "point_count"], 17, 25, 21, 100, 25],
        "circle-stroke-color": "#fff",
        "circle-stroke-width": 2
      }
    });
    map.addLayer({
      id: speedCameraClusterCountLayerId,
      type: "symbol",
      source: speedCameraSourceId,
      filter: ["has", "point_count"],
      layout: {
        "text-field": ["get", "point_count_abbreviated"],
        "text-font": ["Open Sans Regular"],
        "text-size": 12
      },
      paint: { "text-color": "#fff" }
    });
    map.addLayer({
      id: speedCameraPointLayerId,
      type: "circle",
      source: speedCameraSourceId,
      filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "cameraType"], "fixed"]],
      paint: {
        "circle-color": "#e75a43",
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 6, 4, 13, 8, 18, 10],
        "circle-stroke-color": "#fff",
        "circle-stroke-width": 2
      }
    });
    map.addLayer({
      id: intervalCameraPointLayerId,
      type: "circle",
      source: speedCameraSourceId,
      filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "cameraType"], "interval"]],
      paint: {
        "circle-color": "#7957c8",
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 6, 5, 13, 9, 18, 11],
        "circle-stroke-color": "#fff",
        "circle-stroke-width": 2
      }
    });
    map.addLayer({
      id: intervalCameraLabelLayerId,
      type: "symbol",
      source: speedCameraSourceId,
      filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "cameraType"], "interval"]],
      minzoom: 11,
      layout: {
        "text-field": "區",
        "text-font": ["Open Sans Regular"],
        "text-size": 10
      },
      paint: {
        "text-color": "#fff",
        "text-halo-color": "#7957c8",
        "text-halo-width": 3
      }
    });
    map.addLayer({
      id: speedCameraLabelLayerId,
      type: "symbol",
      source: speedCameraSourceId,
      filter: ["all", ["!", ["has", "point_count"]], ["==", ["get", "cameraType"], "fixed"]],
      minzoom: 11,
      layout: {
        "text-field": "測",
        "text-font": ["Open Sans Regular"],
        "text-size": 10
      },
      paint: {
        "text-color": "#fff",
        "text-halo-color": "#e75a43",
        "text-halo-width": 3
      }
    });
    cameraDataStatus.textContent =
      `固定 ${data.metadata.fixedCount.toLocaleString("zh-TW")} 處・區間資料點 ${data.metadata.intervalCount.toLocaleString("zh-TW")} 筆`;

    map.on("click", speedCameraClusterLayerId, (event) => {
      const features = map.queryRenderedFeatures(event.point, {
        layers: [speedCameraClusterLayerId]
      });
      const clusterId = features[0]?.properties?.cluster_id;
      if (clusterId === undefined) return;
      map.getSource(speedCameraSourceId).getClusterExpansionZoom(clusterId, (error, zoom) => {
        if (error) {
          console.error("Could not expand speed camera cluster:", error);
          return;
        }
        map.easeTo({ center: features[0].geometry.coordinates, zoom });
      });
    });
    map.on("click", [speedCameraPointLayerId, intervalCameraPointLayerId], (event) => {
      const feature = event.features?.[0];
      if (!feature) return;

      const properties = feature.properties || {};
      const content = document.createElement("div");
      content.className = "speed-camera-popup";
      const heading = document.createElement("strong");
      const isInterval = properties.cameraType === "interval";
      heading.textContent = isInterval ? "區間測速資料點" : "固定式測速照相";
      content.append(heading);

      for (const [label, value] of [
        ["地點", [properties.city, properties.region, properties.address].filter(Boolean).join(" ") || "資料未提供"],
        ["拍攝方向", properties.direction || "資料未提供"],
        ["速限", Number.isFinite(properties.speedLimitKph)
          ? `${properties.speedLimitKph} 公里/小時`
          : "資料未提供"]
      ]) {
        const detail = document.createElement("p");
        const name = document.createElement("span");
        name.textContent = `${label}：`;
        const text = document.createElement("span");
        text.textContent = value;
        detail.append(name, text);
        content.append(detail);
      }
      if (isInterval) {
        const notice = document.createElement("p");
        notice.className = "camera-data-warning";
        notice.textContent = "官方資料提供此點位，但未提供完整區間端點；地圖不推測區間範圍。";
        content.append(notice);
      }

      new maplibregl.Popup({ closeButton: true, maxWidth: "300px" })
        .setLngLat(feature.geometry.coordinates)
        .setDOMContent(content)
        .addTo(map);
    });
    map.on("mouseenter", speedCameraClusterLayerId, () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", speedCameraClusterLayerId, () => {
      map.getCanvas().style.cursor = "";
    });
    map.on("mouseenter", speedCameraPointLayerId, () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", speedCameraPointLayerId, () => {
      map.getCanvas().style.cursor = "";
    });
    map.on("mouseenter", intervalCameraPointLayerId, () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", intervalCameraPointLayerId, () => {
      map.getCanvas().style.cursor = "";
    });
  } catch (error) {
    console.error("Could not load official speed camera data:", error);
    cameraDataStatus.textContent = "資料載入失敗，請稍後重新整理";
  }
}

function clearRouteDisplay() {
  const source = map.getSource(routeSourceId);
  if (source) {
    source.setData({
      type: "FeatureCollection",
      features: []
    });
  }
  plannedRoute = null;
  routeOptions = [];
  isNavigating = false;
  navigationProgressMeters = 0;
  routeDeviationFixCount = 0;
  routeReplanPending = false;
  routeSummary.hidden = true;
  routeOptionsList.replaceChildren();
  navigationGuidance.hidden = true;
  navigationBar.hidden = false;
  searchLauncher.hidden = false;
  routePanel.hidden = false;
  searchStatusElement.hidden = true;
  searchResultsElement.hidden = true;
  if (plannedRoute) {
    map.getSource(routeSourceId)?.setData({
      type: "Feature",
      properties: {},
      geometry: plannedRoute.data.geometry
    });
  }
  planRouteButton.textContent = "規劃路線";
  planRouteButton.disabled = !gpsPositionValid;
}

function setEndpoint(type, point) {
  endpointValidationController?.abort();
  endpointValidationController = null;
  routeRequestController?.abort();
  routeRequestController = null;
  selectingEndpoint = null;
  selectEndButton.classList.remove("is-active");
  map.getCanvas().classList.remove("route-map-select");
  searchResults.hidden = true;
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
  planRouteButton.disabled = !gpsPositionValid || !endPoint;
}

function normalizeSearchText(value) {
  return value
    .normalize("NFKC")
    .toLocaleLowerCase("zh-TW")
    .replace(/[\s,，、]/g, "");
}

function isExactSearchMatch(result, query) {
  const normalizedQuery = normalizeSearchText(query);
  const addressValues = Object.values(result.address || {});
  return [result.name, result.display_name, ...addressValues]
    .filter(Boolean)
    .some((value) => normalizeSearchText(String(value)) === normalizedQuery);
}

function rememberDestination(label, coordinates) {
  recentDestinations = [
    { label, coordinates, savedAt: Date.now() },
    ...recentDestinations.filter((item) => item.label !== label)
  ].slice(0, 8);
  try {
    localStorage.setItem("routetw-recent-destinations", JSON.stringify(recentDestinations));
  } catch (error) {
    console.error("Could not save recent destinations:", error);
  }
}

function renderRecentDestinations() {
  historyList.replaceChildren();
  if (recentDestinations.length === 0) {
    const empty = document.createElement("p");
    empty.className = "history-empty";
    empty.textContent = "尚無最近行程";
    historyList.append(empty);
    return;
  }

  recentDestinations.forEach((destination) => {
    const item = document.createElement("button");
    item.className = "history-item";
    item.type = "button";
    item.textContent = destination.label;
    item.addEventListener("click", async () => {
      historyDialog.close();
      endpointValidationController?.abort();
      const controller = new AbortController();
      endpointValidationController = controller;
      setSearchStatus("正在確認最近目的地是否位於台澎金馬…");
      try {
        if (!await isTaiwanCoordinate(destination.coordinates, controller.signal)) {
          setSearchStatus("最近目的地不在台灣、澎湖、金門或馬祖境內，無法規劃路線。", "error");
          return;
        }
        if (endpointValidationController !== controller) return;
        setEndpoint("end", destination);
        map.flyTo({ center: destination.coordinates, zoom: 15, essential: true });
        planRoute();
      } catch (error) {
        if (error.name === "AbortError") return;
        console.error("Recent destination validation failed:", error);
        setSearchStatus("目前無法驗證最近目的地，請稍後再試。", "error");
      } finally {
        if (endpointValidationController === controller) {
          endpointValidationController = null;
        }
      }
    });
    historyList.append(item);
  });
}

try {
  const savedDestinations = JSON.parse(localStorage.getItem("routetw-recent-destinations") || "[]");
  recentDestinations = Array.isArray(savedDestinations)
    ? savedDestinations.filter((item) =>
      typeof item.label === "string" &&
      Array.isArray(item.coordinates) &&
      item.coordinates.length === 2 &&
      item.coordinates.every(Number.isFinite)
    ).slice(0, 8)
    : [];
} catch (error) {
  console.error("Could not load recent destinations:", error);
}

document.querySelector("#open-settings").addEventListener("click", () => settingsDialog.showModal());
document.querySelector("#open-history").addEventListener("click", () => {
  renderRecentDestinations();
  historyDialog.showModal();
});
document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => document.querySelector(`#${button.dataset.closeDialog}`).close());
});
document.querySelector("#voice-reminders-enabled").addEventListener("change", (event) => {
  speechRemindersEnabled = event.currentTarget.checked;
  if (!speechRemindersEnabled && "speechSynthesis" in window) window.speechSynthesis.cancel();
});
document.querySelector("#recenter-map").addEventListener("click", () => {
  if (!gpsPositionValid || !currentCoordinates) {
    setSearchStatus("目前尚未取得有效 GPS 位置。", "error");
    return;
  }
  map.flyTo({
    center: currentCoordinates,
    zoom: isNavigating ? 19.25 : 16,
    bearing: Number.isFinite(currentGpsHeadingDegrees) ? currentGpsHeadingDegrees : map.getBearing(),
    essential: true
  });
});

function displaySearchResults(results, query) {
  const rankedResults = results
    .map((result, index) => {
      const coordinates = [Number(result.lon), Number(result.lat)];
      return {
        result,
        index,
        exact: isExactSearchMatch(result, query),
        distance: currentCoordinates && coordinates.every(Number.isFinite)
          ? distanceBetweenCoordinates(currentCoordinates, coordinates)
          : null
      };
    })
    .sort((left, right) =>
      left.distance !== null && right.distance !== null
        ? left.distance - right.distance || Number(right.exact) - Number(left.exact) || left.index - right.index
        : Number(right.exact) - Number(left.exact) || left.index - right.index
    );
  const exactCount = rankedResults.filter((item) => item.exact).length;
  searchResultsHeading.textContent = currentCoordinates
    ? `由近到遠排列，共 ${results.length} 筆結果${exactCount ? `，${exactCount} 筆完全符合「${query}」` : ""}`
    : `共 ${results.length} 筆結果；取得 GPS 後可依距離排序${exactCount ? `，${exactCount} 筆完全符合「${query}」` : ""}`;
  searchResultsList.replaceChildren();

  rankedResults.forEach(({ result, exact, distance }) => {
    const item = document.createElement("button");
    item.className = "search-result";
    item.type = "button";

    const icon = document.createElement("span");
    icon.className = "search-result-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "⌖";

    const copy = document.createElement("span");
    copy.className = "search-result-copy";

    const name = document.createElement("span");
    name.className = "search-result-name";
    name.append(document.createTextNode(
      result.name || result.display_name?.split(",")[0] || query
    ));
    if (exact) {
      const badge = document.createElement("span");
      badge.className = "exact-match-badge";
      badge.textContent = "完全符合";
      name.append(badge);
    }

    const address = document.createElement("span");
    address.className = "search-result-address";
    address.textContent = result.display_name || "台灣地點";
    if (distance !== null) {
      const distanceLabel = document.createElement("span");
      distanceLabel.className = "search-result-distance";
      distanceLabel.textContent = `距離目前位置 ${formatDistance(distance)}`;
      copy.append(name, address, distanceLabel);
    } else {
      copy.append(name, address);
    }
    item.append(icon, copy);
    item.addEventListener("click", () => {
      const coordinates = [Number(result.lon), Number(result.lat)];
      if (!coordinates.every(Number.isFinite)) {
        setSearchStatus("搜尋結果座標無效，請改選其他地點。", "error");
        return;
      }

      const label = result.name || result.display_name || query;
      searchDialog.close();
      setEndpoint("end", { coordinates, label });
      rememberDestination(label, coordinates);
      map.flyTo({ center: coordinates, zoom: 15, essential: true });
      planRoute();
    });
    searchResultsList.append(item);
  });

  searchResults.hidden = false;
  setSearchStatus("");
}

searchLauncher.addEventListener("click", () => {
  searchDialog.showModal();
  searchInput.focus();
});

document.querySelector("#close-search").addEventListener("click", () => {
  searchDialog.close();
});

searchDialog.addEventListener("close", () => {
  activeSearchController?.abort();
  activeSearchController = null;
  searchInput.removeAttribute("aria-busy");
  searchStatus.hidden = true;
  searchResults.hidden = true;
});

searchForm.addEventListener("click", (event) => {
  if (event.target !== searchInput) searchInput.focus();
});

searchInput.addEventListener("input", () => {
  activeSearchController?.abort();
  activeSearchController = null;
  searchInput.removeAttribute("aria-busy");
  searchResults.hidden = true;
  setSearchStatus("");
});

function renderRoute(data, routeIndex = 0) {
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
  routeOptionsList.querySelectorAll(".route-option").forEach((option, index) => {
    const isSelected = index === routeIndex;
    option.classList.toggle("is-selected", isSelected);
    option.setAttribute("aria-pressed", String(isSelected));
  });
  const maneuvers = [];
  let stepOffset = 0;
  for (const leg of data.legs || []) {
    for (const step of leg.steps || []) {
      if (step.maneuver?.type !== "depart") {
        maneuvers.push({
          offset: stepOffset,
          step
        });
      }
      stepOffset += Number(step.distance) || 0;
    }
  }
  const geometryLengthMeters = data.geometry.coordinates.slice(1).reduce(
    (length, coordinate, index) =>
      length + distanceBetweenCoordinates(data.geometry.coordinates[index], coordinate),
    0
  );
  plannedRoute = { data, maneuvers, geometryLengthMeters };
  navigationProgressMeters = 0;
  isNavigating = false;
  navigationGuidance.hidden = true;
  planRouteButton.textContent = "開始導航";
  planRouteButton.disabled = false;
  const coordinates = data.geometry.coordinates;
  const bounds = coordinates.reduce(
    (result, coordinate) => result.extend(coordinate),
    new maplibregl.LngLatBounds(coordinates[0], coordinates[0])
  );
  map.fitBounds(bounds, { padding: { top: 110, right: 70, bottom: 300, left: 70 }, maxZoom: 15 });
}

function displayRouteOptions(routes) {
  routeOptions = routes;
  routeOptionsList.replaceChildren();

  routes.forEach((route, index) => {
    const option = document.createElement("button");
    option.className = "route-option";
    option.type = "button";
    option.setAttribute("aria-pressed", String(index === 0));
    option.classList.toggle("is-selected", index === 0);

    const label = document.createElement("span");
    label.className = "route-option-label";
    label.textContent = index === 0 ? "最快路線" : `路線 ${index + 1}`;

    const details = document.createElement("span");
    details.className = "route-option-details";
    details.textContent = `${formatDuration(route.duration)}・${formatDistance(route.distance)}`;

    option.append(label, details);
    option.addEventListener("click", () => renderRoute(route, index));
    routeOptionsList.append(option);
  });

  renderRoute(routes[0], 0);
  planRouteButton.textContent = "開始導航";
  planRouteButton.disabled = false;
}

function distanceBetweenCoordinates(first, second) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latitudeDifference = radians(second[1] - first[1]);
  const longitudeDifference = radians(second[0] - first[0]);
  const latitude1 = radians(first[1]);
  const latitude2 = radians(second[1]);
  const haversine =
    Math.sin(latitudeDifference / 2) ** 2 +
    Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(longitudeDifference / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

function bearingBetweenCoordinates(first, second) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const firstLatitude = radians(first[1]);
  const secondLatitude = radians(second[1]);
  const longitudeDifference = radians(second[0] - first[0]);
  const y = Math.sin(longitudeDifference) * Math.cos(secondLatitude);
  const x = Math.cos(firstLatitude) * Math.sin(secondLatitude) -
    Math.sin(firstLatitude) * Math.cos(secondLatitude) * Math.cos(longitudeDifference);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function routeBearingAtProgress(progressMeters) {
  const coordinates = plannedRoute?.data.geometry.coordinates || [];
  let distanceAlongRoute = 0;

  for (let index = 1; index < coordinates.length; index += 1) {
    const start = coordinates[index - 1];
    const end = coordinates[index];
    const segmentDistance = distanceBetweenCoordinates(start, end);
    if (progressMeters <= distanceAlongRoute + segmentDistance) {
      return bearingBetweenCoordinates(start, end);
    }
    distanceAlongRoute += segmentDistance;
  }

  if (coordinates.length > 1) {
    return bearingBetweenCoordinates(coordinates.at(-2), coordinates.at(-1));
  }
  return currentHeadingDegrees;
}

function projectOntoRoute(point, coordinates) {
  let traversedMeters = 0;
  let closestDistance = Infinity;
  let closestProgress = 0;
  let closestCoordinate = coordinates[0];

  for (let index = 1; index < coordinates.length; index += 1) {
    const start = coordinates[index - 1];
    const end = coordinates[index];
    const meanLatitude = (start[1] + end[1] + point[1]) / 3;
    const longitudeScale = 111320 * Math.cos(meanLatitude * Math.PI / 180);
    const latitudeScale = 110540;
    const startX = start[0] * longitudeScale;
    const startY = start[1] * latitudeScale;
    const segmentX = (end[0] - start[0]) * longitudeScale;
    const segmentY = (end[1] - start[1]) * latitudeScale;
    const pointX = point[0] * longitudeScale;
    const pointY = point[1] * latitudeScale;
    const segmentLength = Math.hypot(segmentX, segmentY);
    if (segmentLength === 0) continue;

    const ratio = Math.max(0, Math.min(1,
      ((pointX - startX) * segmentX + (pointY - startY) * segmentY) /
      (segmentLength * segmentLength)
    ));
    const projectedX = startX + ratio * segmentX;
    const projectedY = startY + ratio * segmentY;
    const distance = Math.hypot(pointX - projectedX, pointY - projectedY);
    if (distance < closestDistance) {
      closestDistance = distance;
      closestProgress = traversedMeters + ratio * segmentLength;
      closestCoordinate = [
        start[0] + ratio * (end[0] - start[0]),
        start[1] + ratio * (end[1] - start[1])
      ];
    }
    traversedMeters += segmentLength;
  }

  return {
    progressMeters: closestProgress,
    distanceMeters: closestDistance,
    coordinate: closestCoordinate
  };
}

function trimRouteAtProgress(coordinates, progressMeters) {
  let traversedMeters = 0;
  const remaining = [];

  for (let index = 1; index < coordinates.length; index += 1) {
    const start = coordinates[index - 1];
    const end = coordinates[index];
    const segmentLength = distanceBetweenCoordinates(start, end);
    if (traversedMeters + segmentLength >= progressMeters) {
      const ratio = segmentLength === 0
        ? 1
        : Math.max(0, Math.min(1, (progressMeters - traversedMeters) / segmentLength));
      remaining.push([
        start[0] + ratio * (end[0] - start[0]),
        start[1] + ratio * (end[1] - start[1])
      ], ...coordinates.slice(index + 1));
      break;
    }
    traversedMeters += segmentLength;
  }

  if (remaining.length > 1) return remaining;
  const lastCoordinate = coordinates.at(-1);
  return [lastCoordinate, lastCoordinate];
}

function speakNavigationMessage(message) {
  if (!speechRemindersEnabled || !gpsPositionValid || !("speechSynthesis" in window)) return;
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(message);
  utterance.lang = "zh-TW";
  const taiwanVoice = window.speechSynthesis.getVoices()
    .find((voice) => voice.lang.toLowerCase() === "zh-tw");
  if (taiwanVoice) utterance.voice = taiwanVoice;
  window.speechSynthesis.speak(utterance);
}

function getRoadIdentifiers(value) {
  const normalized = String(value || "")
    .normalize("NFKC")
    .replace(/\s+/g, "")
    .replace(/臺/g, "台");
  const identifiers = new Set();
  for (const match of normalized.matchAll(/國道(?:一|二|三|四|五|六|七|八|十|\d+|[１２３４５６７８９０]+)(?:號)?/g)) {
    identifiers.add(`國道${match[0].replace(/\D/g, "") || match[0].replace(/國道|號/g, "")}`);
  }
  for (const match of normalized.matchAll(/(?:台|縣道|市道)(\d+)([甲乙丙丁])?/g)) {
    identifiers.add(`${match[0].startsWith("台") ? "台" : match[0].startsWith("縣道") ? "縣道" : "市道"}${match[1]}${match[2] || ""}`);
  }
  return identifiers;
}

function isExpressway(value) {
  const text = String(value || "").normalize("NFKC").replace(/\s+/g, "");
  return /國道|高速公路|快速道路|快速公路|快速路/.test(text) ||
    /(?:台|臺)(?:61|62|64|65|66|68|72|74|76|78|82|84|86|88)(?:線|甲|乙)?/.test(text);
}

function closestRouteStep(point, route) {
  let closest = null;
  for (const leg of route.legs || []) {
    for (const step of leg.steps || []) {
      const coordinates = step.geometry?.coordinates;
      if (!Array.isArray(coordinates) || coordinates.length < 2) continue;
      const projection = projectOntoRoute(point, coordinates);
      if (!closest || projection.distanceMeters < closest.distanceMeters) {
        closest = { step, distanceMeters: projection.distanceMeters };
      }
    }
  }
  return closest;
}

function directionAllowsCamera(direction, heading) {
  const text = String(direction || "").normalize("NFKC").replace(/\s+/g, "");
  if (/雙向/.test(text)) return true;
  if (!Number.isFinite(heading)) return null;
  const pairs = [
    [/北向南|北往南|南下|往南|南向/, 180],
    [/南向北|南往北|北上|往北|北向/, 0],
    [/東向西|東往西|往西|西向/, 270],
    [/西向東|西往東|往東|東向/, 90],
    [/東北向西南|東北往西南/, 225],
    [/西南向東北|西南往東北/, 45],
    [/東南向西北|東南往西北/, 315],
    [/西北向東南|西北往東南/, 135]
  ];
  const match = pairs.find(([pattern]) => pattern.test(text));
  if (!match) return null;
  const difference = Math.abs(((heading - match[1] + 540) % 360) - 180);
  return difference <= 55;
}

function canMatchCameraToRoute(camera, route) {
  const coordinates = camera.geometry.coordinates;
  const closest = closestRouteStep(coordinates, route);
  if (!closest || closest.distanceMeters > 30) return { confirmed: false };

  const cameraRoads = getRoadIdentifiers(
    `${camera.properties.city} ${camera.properties.address}`
  );
  const routeRoads = getRoadIdentifiers(`${closest.step.ref || ""} ${closest.step.name || ""}`);
  if (cameraRoads.size === 0 || routeRoads.size === 0) {
    return { confirmed: false, step: closest.step, distanceMeters: closest.distanceMeters };
  }
  const sameRoad = [...cameraRoads].some((road) => routeRoads.has(road));
  const cameraRoadText = `${camera.properties.address || ""} ${camera.properties.direction || ""}`;
  const routeRoadText = `${closest.step.ref || ""} ${closest.step.name || ""}`;
  return {
    confirmed: sameRoad,
    step: closest.step,
    distanceMeters: closest.distanceMeters,
    roadLevelConfirmed: sameRoad &&
      isExpressway(cameraRoadText) &&
      isExpressway(routeRoadText)
  };
}

function turnReminderThresholds(step) {
  if (step.maneuver?.type === "on ramp" || step.maneuver?.type === "off ramp") {
    return [500, 200];
  }
  return isExpressway(`${step.ref || ""} ${step.name || ""}`)
    ? [2000, 1000, 600, 300, 100]
    : [500, 200];
}

function announceUpcomingManeuver(item, distanceMeters) {
  if (!["left", "right"].some((side) => item.step.maneuver?.modifier?.includes(side))) return;
  const thresholds = turnReminderThresholds(item.step);
  const key = `turn:${item.offset}`;
  const previousDistance = lastGuidanceDistances.get(key) ?? Infinity;
  for (const threshold of thresholds) {
    const reminderKey = `${key}:${threshold}`;
    if (previousDistance > threshold && distanceMeters <= threshold && !lastGuidanceDistances.has(reminderKey)) {
      speakNavigationMessage(`${formatDistance(threshold)}後${item.step.maneuver.modifier.includes("left") ? "左轉" : "右轉"}。`);
      lastGuidanceDistances.set(reminderKey, true);
    }
  }
  lastGuidanceDistances.set(key, distanceMeters);
}

function clearCameraAlert() {
  activeCameraAlert = null;
  cameraAlertClosestDistance = Infinity;
  cameraAlert.hidden = true;
}

function updateSpeedCameraAlerts(coordinates) {
  if (!gpsPositionValid || !isNavigating || !plannedRoute || speedCameraFeatures.length === 0) {
    clearCameraAlert();
    return;
  }

  const candidates = speedCameraFeatures
    .map((feature) => ({
      feature,
      distance: distanceBetweenCoordinates(coordinates, feature.geometry.coordinates)
    }))
    .filter(({ distance }) => distance <= 2200)
    .sort((left, right) => left.distance - right.distance);

  let nearestConfirmed = null;
  let nearestUncertain = null;
  for (const candidate of candidates) {
    const match = canMatchCameraToRoute(candidate.feature, plannedRoute.data);
    if (!match.confirmed || !match.roadLevelConfirmed) {
      if (match.step && !nearestUncertain) nearestUncertain = { ...candidate, match };
      continue;
    }
    const directionMatch = directionAllowsCamera(
      candidate.feature.properties.direction,
      currentGpsHeadingDegrees
    );
    if (directionMatch === false) continue;
    if (directionMatch === null) {
      if (!nearestUncertain) nearestUncertain = { ...candidate, match };
      continue;
    }
    nearestConfirmed = { ...candidate, match };
    break;
  }

  if (!nearestConfirmed) {
    if (nearestUncertain && nearestUncertain.distance <= 600) {
      renderCameraAlert(nearestUncertain, true);
      cameraAlert.hidden = false;
    } else {
      clearCameraAlert();
    }
    return;
  }

  const { feature, distance, match } = nearestConfirmed;
  const properties = feature.properties;
  const roadDescription = `${match.step.ref || ""} ${match.step.name || ""}`;
  const isHighway = isExpressway(roadDescription) || isExpressway(properties.address);
  const thresholds = isHighway ? [600, 200] : [500, 200];
  const previousDistance = lastCameraDistanceById.get(feature.id) ?? Infinity;
  let announcedThreshold = null;
  for (const threshold of thresholds) {
    const reminderKey = `${feature.id}:${threshold}`;
    if (previousDistance > threshold && distance <= threshold && !lastGuidanceDistances.has(reminderKey)) {
      announcedThreshold = threshold;
      lastGuidanceDistances.set(reminderKey, true);
      const typeText = properties.cameraType === "interval" ? "區間測速資料點" : "固定式測速照相";
      const limitText = Number.isFinite(properties.speedLimitKph)
        ? `速限 ${properties.speedLimitKph} 公里`
        : "官方未提供速限";
      speakNavigationMessage(`前方${formatDistance(threshold)}有${typeText}，${limitText}。`);
    }
  }
  lastCameraDistanceById.set(feature.id, distance);
  renderCameraAlert({ feature, distance, match, isHighway }, false);

  const alertRange = thresholds[0];
  if (distance > alertRange && activeCameraAlert?.id !== feature.id) {
    clearCameraAlert();
    return;
  }
  if (activeCameraAlert?.id === feature.id) {
    cameraAlertClosestDistance = Math.min(cameraAlertClosestDistance, distance);
    if (distance > cameraAlertClosestDistance + 80) {
      clearCameraAlert();
      return;
    }
  } else {
    activeCameraAlert = feature;
    cameraAlertClosestDistance = distance;
  }
  if (announcedThreshold !== null || distance <= alertRange) cameraAlert.hidden = false;
}

function renderCameraAlert(candidate, uncertain) {
  const { feature, distance, match } = candidate;
  const properties = feature.properties;
  cameraAlertTitle.textContent = properties.cameraType === "interval" ? "區間測速資料點" : "固定式測速照相";
  cameraAlertDistance.textContent = `距離 ${formatDistance(distance)}`;
  cameraAlertSpeedLimit.textContent = Number.isFinite(properties.speedLimitKph)
    ? `速限 ${properties.speedLimitKph} 公里/小時`
    : "速限：官方未提供";
  cameraAlertCurrentSpeed.textContent = Number.isFinite(currentSpeedKph)
    ? `目前速度 ${Math.round(currentSpeedKph)} 公里/小時`
    : "目前速度：GPS 未回報";
  const intervalNotice = properties.cameraType === "interval" ? "官方只提供區間資料點，非區間端點。" : "";
  const roadNotice = match?.roadLevelConfirmed
    ? ""
    : "道路層級未確認";
  const directionNotice = uncertain ? "道路或行駛方向未確認，暫不語音提醒。" : "";
  cameraAlertCertainty.textContent = [roadNotice, directionNotice, intervalNotice].filter(Boolean).join(" ");
  cameraAlert.dataset.state = uncertain ? "uncertain" : "confirmed";
}

function maneuverDescription(step) {
  const maneuver = step.maneuver || {};
  const direction = {
    left: "左轉",
    "slight left": "靠左行駛",
    "sharp left": "大幅左轉",
    right: "右轉",
    "slight right": "靠右行駛",
    "sharp right": "大幅右轉",
    straight: "直行",
    uturn: "迴轉"
  }[maneuver.modifier] || "繼續行駛";
  const road = step.name ? `進入${step.name}` : direction;

  if (maneuver.type === "arrive") return { text: "抵達目的地", arrow: "⚑" };
  if (maneuver.type === "roundabout" || maneuver.type === "rotary") {
    const exit = maneuver.exit ? `第 ${maneuver.exit} 個出口` : "指定出口";
    return { text: `進入圓環，從${exit}離開`, arrow: "↻" };
  }
  if (maneuver.type === "depart") return { text: road, arrow: "↑" };
  if (maneuver.type === "merge") return { text: step.name ? `匯入${step.name}` : "匯入車流", arrow: "↗" };
  if (maneuver.type === "on ramp") return { text: step.name ? `進入${step.name}匝道` : "進入匝道", arrow: "↗" };
  if (maneuver.type === "off ramp") return { text: step.name ? `駛出匝道，進入${step.name}` : "駛出匝道", arrow: "↗" };
  if (maneuver.type === "fork") return { text: `岔路${direction}`, arrow: maneuver.modifier?.includes("left") ? "↖" : "↗" };
  if (maneuver.type === "end of road") return { text: `路底${direction}`, arrow: maneuver.modifier?.includes("left") ? "↰" : "↱" };
  if (maneuver.type === "turn" || maneuver.type === "continue" || maneuver.type === "new name") {
    if (maneuver.modifier === "straight" && step.name) {
      return { text: `沿${step.name}直行`, arrow: "↑" };
    }
    return {
      text: step.name ? `${direction}進入${step.name}` : direction,
      arrow: maneuver.modifier?.includes("left") ? "↰" : maneuver.modifier?.includes("right") ? "↱" : "↑"
    };
  }
  return { text: step.name ? `沿${step.name}繼續行駛` : "繼續沿路線行駛", arrow: "↑" };
}

function updateNavigationGuidance(coordinates) {
  if (!plannedRoute || !isNavigating) return;

  const route = plannedRoute.data;
  const projection = projectOntoRoute(coordinates, route.geometry.coordinates);
  const deviationThreshold = Math.max(45, Math.min(120, currentAccuracyMeters ? currentAccuracyMeters * 1.5 : 45));
  if (projection.distanceMeters > deviationThreshold) {
    routeDeviationFixCount += 1;
    if (routeDeviationFixCount >= 2 && !routeReplanPending && !routeRequestController) {
      routeReplanPending = true;
      setTimeout(() => {
        if (!gpsPositionValid || !isNavigating || !plannedRoute) {
          routeReplanPending = false;
          return;
        }
        const latestProjection = projectOntoRoute(currentCoordinates, plannedRoute.data.geometry.coordinates);
        if (latestProjection.distanceMeters > deviationThreshold) {
          lastGuidanceDistances.clear();
          lastCameraDistanceById.clear();
          planRoute({ automatic: true });
        } else {
          routeReplanPending = false;
          routeDeviationFixCount = 0;
        }
      }, 100);
    }
  } else {
    routeDeviationFixCount = 0;
  }

  navigationProgressMeters = Math.max(navigationProgressMeters, projection.progressMeters);
  const remainingMeters = Math.max(0, plannedRoute.geometryLengthMeters - navigationProgressMeters);
  const remainingSeconds = plannedRoute.geometryLengthMeters > 0
    ? route.duration * remainingMeters / plannedRoute.geometryLengthMeters
    : 0;
  const nextManeuver = plannedRoute.maneuvers.find(
    (item) => item.offset > navigationProgressMeters + 20
  );
  const arrowHeading = Number.isFinite(currentHeadingDegrees)
    ? currentHeadingDegrees
    : routeBearingAtProgress(navigationProgressMeters);
  guidanceArrow.style.transform = `rotate(${arrowHeading}deg)`;

  if (remainingMeters <= 25) {
    guidanceDistance.textContent = "已抵達";
    guidanceName.textContent = "您已到達目的地";
  } else if (nextManeuver) {
    const distanceToManeuver = Math.max(0, nextManeuver.offset - navigationProgressMeters);
    const instruction = maneuverDescription(nextManeuver.step);
    guidanceDistance.textContent = distanceToManeuver < 30
      ? "即將"
      : `${formatDistance(distanceToManeuver)}後`;
    guidanceName.textContent = instruction.text;
  } else {
    guidanceDistance.textContent = "沿路線繼續";
    guidanceName.textContent = "前方沒有其他轉彎";
  }

  guidanceRemainingDistance.textContent = formatDistance(remainingMeters);
  guidanceRemainingTime.textContent = formatDuration(remainingSeconds);
  const source = map.getSource(routeSourceId);
  if (source) {
    source.setData({
      type: "Feature",
      properties: {},
      geometry: {
        type: "LineString",
        coordinates: trimRouteAtProgress(route.geometry.coordinates, navigationProgressMeters)
      }
    });
  }
  if (gpsPositionValid) {
    const cameraBearing = Number.isFinite(currentGpsHeadingDegrees)
      ? currentGpsHeadingDegrees
      : routeBearingAtProgress(navigationProgressMeters);
    map.jumpTo({ center: coordinates, zoom: 19.25, bearing: cameraBearing });
  }
  updateSpeedCameraAlerts(coordinates);
  if (nextManeuver) {
    announceUpcomingManeuver(
      nextManeuver,
      Math.max(0, nextManeuver.offset - navigationProgressMeters)
    );
  }
}

function stopNavigation() {
  isNavigating = false;
  routeReplanPending = false;
  routeDeviationFixCount = 0;
  navigationGuidance.hidden = true;
  planRouteButton.textContent = plannedRoute ? "開始導航" : "規劃路線";
  planRouteButton.hidden = false;
  cameraAlert.hidden = true;
  navigationBar.hidden = false;
  routePanel.hidden = false;
  searchLauncher.hidden = false;
  searchStatusElement.hidden = true;
  searchResultsElement.hidden = true;
}

function startNavigation() {
  if (!plannedRoute) return;
  if (!currentCoordinates || !gpsPositionValid || locationWatchId === null) {
    setSearchStatus("請先取得 GPS 目前位置，再開始導航。", "error");
    return;
  }

  lastGuidanceDistances.clear();
  lastCameraDistanceById.clear();
  routeDeviationFixCount = 0;
  routeReplanPending = false;
  isNavigating = true;
  navigationProgressMeters = 0;
  navigationGuidance.hidden = false;
  planRouteButton.textContent = "開始導航";
  planRouteButton.hidden = true;
  setSearchStatus("導航已開始，請依照畫面上的轉彎指示行駛。");
  navigationBar.hidden = true;
  searchLauncher.hidden = true;
  routePanel.hidden = true;
  searchStatusElement.hidden = true;
  searchResultsElement.hidden = true;
  if (currentCoordinates) {
    map.jumpTo({
      center: currentCoordinates,
      zoom: 19.25,
      bearing: Number.isFinite(currentGpsHeadingDegrees)
        ? currentGpsHeadingDegrees
        : routeBearingAtProgress(0)
    });
  }
  updateNavigationGuidance(currentCoordinates);
}

document.querySelector("#stop-navigation").addEventListener("click", () => {
  stopNavigation();
  setSearchStatus("已結束導航。");
});

selectEndButton.addEventListener("click", () => {
  selectingEndpoint = "end";
  selectEndButton.classList.add("is-active");
  map.getCanvas().classList.add("route-map-select");
  setSearchStatus("請在地圖上點選目的地 B。");
});

map.on("click", async (event) => {
  if (!selectingEndpoint) return;
  const type = selectingEndpoint;
  const coordinates = [event.lngLat.lng, event.lngLat.lat];
  selectingEndpoint = null;
  selectEndButton.classList.remove("is-active");
  map.getCanvas().classList.remove("route-map-select");
  endpointValidationController?.abort();
  const controller = new AbortController();
  endpointValidationController = controller;
  setSearchStatus("正在確認位置是否位於台澎金馬…");

  try {
    if (!await isTaiwanCoordinate(coordinates, controller.signal)) {
      setSearchStatus("起終點必須位於台灣、澎湖、金門或馬祖境內。", "error");
      return;
    }

    if (endpointValidationController !== controller) return;
    setEndpoint(type, {
      coordinates,
      label: `${event.lngLat.lat.toFixed(5)}, ${event.lngLat.lng.toFixed(5)}`
    });
    setSearchStatus(type === "start" ? "起點 A 已設定。" : "目的地 B 已設定。");
  } catch (error) {
    if (error.name === "AbortError") return;
    console.error("Territory validation failed:", error);
    setSearchStatus("目前無法驗證位置範圍，請稍後再試。", "error");
  } finally {
    if (endpointValidationController === controller) {
      endpointValidationController = null;
    }
  }
});

async function planRoute({ automatic = false } = {}) {
  if (!endPoint || planRouteButton.disabled) return;
  if (!currentCoordinates || !gpsPositionValid) {
    setSearchStatus("請先取得 GPS 目前位置，才能規劃路線。", "error");
    return;
  }

  startPoint = {
    coordinates: currentCoordinates,
    label: "GPS 目前位置"
  };
  startPointLabel.textContent = startPoint.label;
  routeRequestController?.abort();
  const controller = new AbortController();
  routeRequestController = controller;
  const requestedStart = startPoint;
  const requestedEnd = endPoint;
  planRouteButton.disabled = true;
  planRouteButton.setAttribute("aria-busy", "true");
  setSearchStatus(automatic ? "正在依目前位置重新規劃路線…" : "正在確認起點範圍並規劃最快陸路…");

  try {
    if (!await isTaiwanCoordinate(requestedStart.coordinates, controller.signal)) {
      setSearchStatus("GPS 起點不在台灣、澎湖、金門或馬祖境內，無法規劃路線。", "error");
      return;
    }
    if (startPoint !== requestedStart || endPoint !== requestedEnd) return;

    const [startLng, startLat] = requestedStart.coordinates;
    const [endLng, endLat] = requestedEnd.coordinates;
    const url = new URL(
      `https://router.project-osrm.org/route/v1/driving/${startLng},${startLat};${endLng},${endLat}`
    );
    url.searchParams.set("overview", "full");
    url.searchParams.set("geometries", "geojson");
    url.searchParams.set("steps", "true");
    url.searchParams.set("alternatives", "3");
    url.searchParams.set("exclude", "ferry");

    let response = await fetch(url, { signal: controller.signal });
    let result = await response.json().catch(() => null);
    if (
      response.status === 400 &&
      result?.code === "InvalidValue" &&
      /exclude|ferry/i.test(result.message || "")
    ) {
      console.warn("OSRM does not support excluding ferries; filtering ferry routes locally.");
      url.searchParams.delete("exclude");
      response = await fetch(url, { signal: controller.signal });
      result = await response.json().catch(() => null);
    }
    if (result?.code === "NoSegment") {
      setSearchStatus("起點或目的地附近沒有可通行的陸路，請改選靠近道路的位置。", "error");
      return;
    }
    if (result?.code === "NoRoute") {
      setSearchStatus("找不到全程位於陸地道路的汽車路線；已排除渡輪。", "error");
      return;
    }
    if (!response.ok) throw new Error(`OSRM returned HTTP ${response.status}`);
    if (!result) throw new Error("OSRM returned an invalid response.");

    const routes = result.routes?.filter((route) =>
      Number.isFinite(route.duration) &&
      Number.isFinite(route.distance) &&
      route.geometry?.coordinates?.length &&
      !route.legs?.some((leg) => leg.steps?.some((step) =>
        step.mode === "ferry" || /ferry/i.test(step.name || "")
      ))
    ).sort((left, right) => left.duration - right.duration)
      .filter((route, index, candidates) => {
        const signature = route.geometry.coordinates
          .map(([longitude, latitude]) => `${longitude.toFixed(5)},${latitude.toFixed(5)}`)
          .join(";");
        return candidates.findIndex((candidate) =>
          candidate.geometry.coordinates
            .map(([longitude, latitude]) => `${longitude.toFixed(5)},${latitude.toFixed(5)}`)
            .join(";") === signature
        ) === index;
      })
      .slice(0, 3) || [];
    if (routes.length === 0) {
      setSearchStatus("找不到全程位於陸地道路的汽車路線；已排除渡輪。", "error");
      return;
    }
    if (result.code !== "Ok") throw new Error(`OSRM returned ${result.code || "an unknown error"}`);

    if (startPoint !== requestedStart || endPoint !== requestedEnd) return;
    displayRouteOptions(routes);
    if (automatic) {
      setSearchStatus("已依目前位置重新規劃並開始導航。");
      startNavigation();
    } else {
      setSearchStatus(`已提供 ${routes.length} 條路線，請選擇後開始導航。`);
    }
  } catch (error) {
    if (error.name === "AbortError") return;
    console.error("Route planning failed:", error);
    const statusMatch = error.message.match(/HTTP (\d{3})/);
    if (error instanceof TypeError) {
      setSearchStatus("無法連線至路線服務，請檢查網路連線後再試。", "error");
    } else if (statusMatch?.[1] === "429") {
      setSearchStatus("路線服務目前忙碌，請稍後再試。", "error");
    } else {
      setSearchStatus("路線服務發生錯誤，請稍後再試。", "error");
    }
  } finally {
    if (routeRequestController === controller) {
      routeRequestController = null;
      planRouteButton.disabled = !gpsPositionValid || !endPoint;
      planRouteButton.removeAttribute("aria-busy");
    }
    if (automatic) routeReplanPending = false;
  }
}

planRouteButton.addEventListener("click", () => {
  if (plannedRoute) {
    startNavigation();
  } else {
    planRoute();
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
  searchResults.hidden = true;
  setSearchStatus("正在搜尋台灣地點…");

  try {
    await waitForNominatimSlot(controller.signal);

    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("q", query);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("countrycodes", "tw");
    url.searchParams.set("limit", "10");
    url.searchParams.set("addressdetails", "1");
    url.searchParams.set("accept-language", "zh-TW");

    const response = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`Nominatim returned HTTP ${response.status}`);
    }

    const results = (await response.json()).filter(
      (result) => result.address?.country_code?.toLowerCase() === "tw"
    );
    if (!Array.isArray(results) || results.length === 0) {
      setSearchStatus("找不到符合的台灣地點，請調整搜尋關鍵字。", "error");
      return;
    }

    displaySearchResults(results, query);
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

function handleLocationSuccess(position) {
  const coordinates = [position.coords.longitude, position.coords.latitude];
  const isFirstLocation = currentLocationMarker === null;
  lastGpsPositionAt = Date.now();
  gpsPositionValid = true;
  currentAccuracyMeters = Number.isFinite(position.coords.accuracy)
    ? position.coords.accuracy
    : null;
  currentSpeedKph = Number.isFinite(position.coords.speed) && position.coords.speed >= 0
    ? position.coords.speed * 3.6
    : null;
  currentGpsHeadingDegrees = Number.isFinite(position.coords.heading) && position.coords.heading >= 0
    ? position.coords.heading
    : null;
  gpsPromptDismissed = false;
  clearTimeout(gpsPromptTimer);
  clearTimeout(gpsStaleTimer);
  gpsStaleTimer = setTimeout(() => {
    if (Date.now() - lastGpsPositionAt >= 15000) {
      gpsPositionValid = false;
      currentSpeedKph = null;
      currentGpsHeadingDegrees = null;
      cameraAlert.hidden = true;
      activeCameraAlert = null;
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
      setSearchStatus("GPS 訊號中斷，測速距離與語音提醒已暫停。", "error");
      planRouteButton.disabled = true;
    }
  }, 15000);
  if (gpsDialog.open) gpsDialog.close();
  const reportedHeading = position.coords.heading;
  if (Number.isFinite(reportedHeading) && reportedHeading >= 0) {
    currentHeadingDegrees = reportedHeading;
  } else if (
    previousGpsCoordinates &&
    distanceBetweenCoordinates(previousGpsCoordinates, coordinates) >= 2
  ) {
    currentHeadingDegrees = bearingBetweenCoordinates(previousGpsCoordinates, coordinates);
  } else if (isNavigating) {
    currentHeadingDegrees = routeBearingAtProgress(navigationProgressMeters);
  } else {
    currentHeadingDegrees = null;
  }
  currentCoordinates = coordinates;
  previousGpsCoordinates = coordinates;

  if (currentLocationMarker === null) {
    const markerElement = document.createElement("div");
    markerElement.className = "current-location-marker";
    const vehicleIcon = document.createElement("img");
    vehicleIcon.src = "./assets/vehicle-icon.png";
    vehicleIcon.alt = "";
    vehicleIcon.setAttribute("aria-hidden", "true");
    markerElement.append(vehicleIcon);
    currentLocationMarker = new maplibregl.Marker({
      element: markerElement
    })
      .setLngLat(coordinates)
      .addTo(map);
  } else {
    currentLocationMarker.setLngLat(coordinates);
  }
  const vehicleIcon = currentLocationMarker.getElement().querySelector("img");
  if (vehicleIcon) {
    vehicleIcon.style.transform = `rotate(${Number.isFinite(currentHeadingDegrees) ? currentHeadingDegrees : 0}deg)`;
  }
  planRouteButton.disabled = !endPoint || !gpsPositionValid;

  if (isFirstLocation) {
    setEndpoint("start", {
      coordinates,
      label: "GPS 目前位置"
    });
  }

  if (isFirstLocation) {
    map.flyTo({ center: coordinates, zoom: 16, essential: true });
  }

  if (isNavigating) updateNavigationGuidance(coordinates);
  if (!isNavigating && isFirstLocation) setSearchStatus("GPS 定位已啟用");
}

function showGpsDialog(message = "RouteTW 需要 GPS 定位目前位置，才能自動規劃路線與導航。") {
  if (gpsPromptDismissed) return;
  gpsDialogMessage.textContent = message;
  if (!gpsDialog.open) gpsDialog.showModal();
}

function handleLocationError(error) {
  gpsPositionValid = false;
  currentSpeedKph = null;
  currentGpsHeadingDegrees = null;
  clearTimeout(gpsStaleTimer);
  cameraAlert.hidden = true;
  activeCameraAlert = null;
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  planRouteButton.disabled = true;
  if (error.code === error.PERMISSION_DENIED) {
    if (locationWatchId !== null) {
      navigator.geolocation.clearWatch(locationWatchId);
      locationWatchId = null;
    }
    setSearchStatus("定位權限遭拒絕，請在瀏覽器設定中允許 RouteTW 使用位置。", "error");
    showGpsDialog("請在瀏覽器中允許 RouteTW 使用 GPS，才能自動規劃路線與導航。");
  } else if (error.code === error.POSITION_UNAVAILABLE) {
    setSearchStatus("目前無法取得位置資訊，正在繼續嘗試。", "error");
    showGpsDialog();
  } else if (error.code === error.TIMEOUT) {
    setSearchStatus("取得位置逾時，正在繼續嘗試。", "error");
    showGpsDialog();
  } else {
    setSearchStatus("定位暫時無法使用。", "error");
    showGpsDialog();
  }
}

let gpsPromptTimer = null;
let gpsPromptDismissed = false;

function startLocationTracking() {
  if (!navigator.geolocation) {
    setSearchStatus("此瀏覽器不支援定位功能。", "error");
    showGpsDialog("此瀏覽器不支援 GPS 定位，請使用支援定位功能的瀏覽器。");
    return false;
  }

  if (locationWatchId !== null) return true;

  setSearchStatus("正在取得 GPS 目前位置…");
  locationWatchId = navigator.geolocation.watchPosition(
    handleLocationSuccess,
    handleLocationError,
    {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 0
    }
  );
  clearTimeout(gpsPromptTimer);
  gpsPromptTimer = setTimeout(() => {
    if (!currentCoordinates) showGpsDialog();
  }, 15000);
  return true;
}

document.querySelector("#gps-dismiss").addEventListener("click", () => {
  gpsPromptDismissed = true;
  gpsDialog.close();
});

document.querySelector("#gps-retry").addEventListener("click", () => {
  gpsPromptDismissed = false;
  gpsDialog.close();
  if (locationWatchId !== null) {
    navigator.geolocation.clearWatch(locationWatchId);
    locationWatchId = null;
  }
  startLocationTracking();
});

startLocationTracking();
