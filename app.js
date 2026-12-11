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
