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
let destinationMarker = null;
let activeSearchController = null;
let lastSearchStartedAt = 0;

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
    destinationMarker?.remove();
    destinationMarker = new maplibregl.Marker({ color: "#2878e8" })
      .setLngLat(coordinates)
      .addTo(map);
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
