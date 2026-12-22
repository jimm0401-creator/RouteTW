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
const searchResults = document.querySelector("#search-results");
const searchResultsHeading = document.querySelector("#search-results-heading");
const searchResultsList = document.querySelector("#search-results-list");
const searchDialog = document.querySelector("#search-dialog");
const gpsDialog = document.querySelector("#gps-dialog");
const gpsDialogMessage = document.querySelector("#gps-dialog-message");
const appStatus = document.querySelector("#app-status");
const routeOptionsList = document.querySelector("#route-options-list");
const searchLauncher = document.querySelector("#open-search");
let activeSearchController = null;
let lastNominatimRequestStartedAt = 0;
let currentLocationMarker = null;
let locationWatchId = null;
let currentCoordinates = null;
let previousGpsCoordinates = null;
let currentHeadingDegrees = null;
let startPoint = null;
let endPoint = null;
let routeMarkers = { start: null, end: null };
let selectingEndpoint = null;
let routeRequestController = null;
let endpointValidationController = null;
let plannedRoute = null;
let isNavigating = false;
let navigationProgressMeters = 0;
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
const startNavigationButton = document.querySelector("#start-navigation");
const navigationGuidance = document.querySelector("#navigation-guidance");
const guidanceArrow = document.querySelector("#guidance-arrow");
const guidanceDistance = document.querySelector("#guidance-distance");
const guidanceName = document.querySelector("#guidance-name");
const guidanceRemainingDistance = document.querySelector("#guidance-remaining-distance");
const guidanceRemainingTime = document.querySelector("#guidance-remaining-time");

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

function clearRouteDisplay() {
  const source = map.getSource(routeSourceId);
  if (source) {
    source.setData({
      type: "FeatureCollection",
      features: []
    });
  }
  plannedRoute = null;
  isNavigating = false;
  navigationProgressMeters = 0;
  routeSummary.hidden = true;
  routeOptionsList.replaceChildren();
  startNavigationButton.hidden = true;
  navigationGuidance.hidden = true;
  navigationBar.hidden = false;
  searchLauncher.hidden = false;
  routePanel.hidden = false;
  searchStatusElement.hidden = true;
  searchResultsElement.hidden = true;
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
  planRouteButton.disabled = !startPoint || !endPoint;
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

function displaySearchResults(results, query) {
  const rankedResults = results
    .map((result, index) => ({ result, index, exact: isExactSearchMatch(result, query) }))
    .sort((left, right) => Number(right.exact) - Number(left.exact) || left.index - right.index);
  const exactCount = rankedResults.filter((item) => item.exact).length;
  searchResultsHeading.textContent = exactCount
    ? `找到 ${results.length} 筆結果，其中 ${exactCount} 筆完全符合「${query}」`
    : `找到 ${results.length} 筆相近結果，未找到完全相同的名稱或地址`;
  searchResultsList.replaceChildren();

  rankedResults.forEach(({ result, exact }) => {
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
    copy.append(name, address);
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
      map.flyTo({ center: coordinates, zoom: 15, essential: true });
      setSearchStatus(`已設定目的地：${label}`);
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
  plannedRoute = { data, maneuvers };
  navigationProgressMeters = 0;
  isNavigating = false;
  navigationGuidance.hidden = true;
  startNavigationButton.hidden = false;
  const coordinates = data.geometry.coordinates;
  const bounds = coordinates.reduce(
    (result, coordinate) => result.extend(coordinate),
    new maplibregl.LngLatBounds(coordinates[0], coordinates[0])
  );
  map.fitBounds(bounds, { padding: { top: 110, right: 70, bottom: 300, left: 70 }, maxZoom: 15 });
}

function displayRouteOptions(routes) {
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
    }
    traversedMeters += segmentLength;
  }

  return closestProgress;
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
  const projectedProgress = projectOntoRoute(coordinates, route.geometry.coordinates);
  navigationProgressMeters = Math.max(navigationProgressMeters, projectedProgress);
  const remainingMeters = Math.max(0, route.distance - navigationProgressMeters);
  const remainingSeconds = route.distance > 0
    ? route.duration * remainingMeters / route.distance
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
  map.jumpTo({ center: coordinates });
}

function stopNavigation() {
  isNavigating = false;
  navigationGuidance.hidden = true;
  startNavigationButton.hidden = !plannedRoute;
  navigationBar.hidden = false;
  routePanel.hidden = false;
  searchLauncher.hidden = false;
  searchStatusElement.hidden = true;
  searchResultsElement.hidden = true;
}

startNavigationButton.addEventListener("click", () => {
  if (!plannedRoute) return;
  if (!currentCoordinates || locationWatchId === null) {
    setSearchStatus("請先取得 GPS 目前位置，再開始導航。", "error");
    return;
  }

  isNavigating = true;
  navigationProgressMeters = 0;
  navigationGuidance.hidden = false;
  startNavigationButton.hidden = true;
  setSearchStatus("導航已開始，請依照畫面上的轉彎指示行駛。");
  navigationBar.hidden = true;
  searchLauncher.hidden = true;
  routePanel.hidden = true;
  searchStatusElement.hidden = true;
  searchResultsElement.hidden = true;
  updateNavigationGuidance(currentCoordinates);
});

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

planRouteButton.addEventListener("click", async () => {
  if (!endPoint || planRouteButton.disabled) return;
  if (!currentCoordinates) {
    setSearchStatus("請先取得 GPS 目前位置，才能規劃路線。", "error");
    return;
  }

  setEndpoint("start", {
    coordinates: currentCoordinates,
    label: "GPS 目前位置"
  });
  routeRequestController?.abort();
  const controller = new AbortController();
  routeRequestController = controller;
  const requestedStart = startPoint;
  const requestedEnd = endPoint;
  planRouteButton.disabled = true;
  planRouteButton.setAttribute("aria-busy", "true");
  setSearchStatus("正在確認起點範圍並規劃最快陸路…");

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
    setSearchStatus(`已提供 ${routes.length} 條路線，請選擇後開始導航。`);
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
  gpsPromptDismissed = false;
  clearTimeout(gpsPromptTimer);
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
  }
  currentCoordinates = coordinates;
  previousGpsCoordinates = coordinates;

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
      timeout: 60000,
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
