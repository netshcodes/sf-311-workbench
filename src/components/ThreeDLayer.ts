import * as maplibregl from "maplibre-gl";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { Incident } from "@/domain/types";

export interface Incident3DLayer extends maplibregl.CustomLayerInterface {
  setIncidents: (incidents: Incident[]) => void;
}

export function createIncident3DLayer(): Incident3DLayer {
  const camera = new THREE.Camera();
  const scene = new THREE.Scene();

  // Soft daylight lighting to match the light Positron civic map
  scene.add(new THREE.AmbientLight(0xffffff, 0.9));
  const sun = new THREE.DirectionalLight(0xffffff, 1.1);
  sun.position.set(40, -70, 120).normalize();
  scene.add(sun);

  const markerGroup = new THREE.Group();
  scene.add(markerGroup);

  let renderer: THREE.WebGLRenderer | null = null;
  let mapRef: maplibregl.Map | null = null;
  let currentIncidents: Incident[] = [];

  // Cached GLB templates (null until loaded)
  let truckTemplate: THREE.Object3D | null = null;
  let beaconTemplate: THREE.Object3D | null = null;

  const loader = new GLTFLoader();
  loader.load(
    "/models/dispatch-truck.glb",
    (gltf) => {
      truckTemplate = gltf.scene;
      rebuildMarkers();
    },
    undefined,
    () => {
      // Fallback geometry will be used until the GLB is exported
    },
  );
  loader.load(
    "/models/sla-beacon.glb",
    (gltf) => {
      beaconTemplate = gltf.scene;
      rebuildMarkers();
    },
    undefined,
    () => {},
  );

  // Clean architectural fallbacks if GLB isn't exported yet
  function makeFallbackMesh(kind: "truck" | "beacon"): THREE.Object3D {
    if (kind === "truck") {
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(6, 12, 5),
        new THREE.MeshStandardMaterial({ color: 0x0f2b5b, roughness: 0.4 }),
      );
      mesh.position.z = 2.5;
      return mesh;
    }
    const mesh = new THREE.Mesh(
      new THREE.ConeGeometry(5, 14, 6),
      new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.35 }),
    );
    mesh.rotation.x = Math.PI / 2;
    mesh.position.z = 7;
    return mesh;
  }

  function rebuildMarkers() {
    markerGroup.clear();
    const now = Date.now();

    // Render 3D models for high-signal incidents (Dispatched + top 40 SLA breaches) to stay 60fps
    const highSignal = currentIncidents
      .filter(
        (inc) =>
          inc.triageStatus === "DISPATCHED" ||
          (new Date(inc.slaDueAt).getTime() < now &&
            inc.triageStatus !== "RESOLVED"),
      )
      .slice(0, 40);

    for (const inc of highSignal) {
      const isDispatched = inc.triageStatus === "DISPATCHED";
      const merc = maplibregl.MercatorCoordinate.fromLngLat(
        [inc.lng, inc.lat],
        0,
      );
      const scale = merc.meterInMercatorCoordinateUnits() * 3.5;

      const obj = isDispatched
        ? truckTemplate
          ? truckTemplate.clone()
          : makeFallbackMesh("truck")
        : beaconTemplate
          ? beaconTemplate.clone()
          : makeFallbackMesh("beacon");

      // MapLibre Z-up: rotate GLTF (Y-up) onto the map plane
      if (
        (isDispatched && truckTemplate) ||
        (!isDispatched && beaconTemplate)
      ) {
        obj.rotation.x = Math.PI / 2;
      }

      const wrapper = new THREE.Group();
      wrapper.add(obj);
      wrapper.position.set(merc.x, merc.y, merc.z ?? 0);
      wrapper.scale.set(scale, -scale, scale);
      markerGroup.add(wrapper);
    }

    mapRef?.triggerRepaint();
  }

  return {
    id: "incidents-3d-layer",
    type: "custom",
    renderingMode: "3d",

    onAdd(map, gl) {
      mapRef = map;
      renderer = new THREE.WebGLRenderer({
        canvas: map.getCanvas(),
        context: gl,
        antialias: true,
      });
      renderer.autoClear = false;
      rebuildMarkers();
    },

    render(_gl, options) {
      if (!renderer) return;
      camera.projectionMatrix = new THREE.Matrix4().fromArray(
        options.defaultProjectionData.mainMatrix,
      );
      renderer.resetState();
      renderer.render(scene, camera);
    },

    setIncidents(incidents: Incident[]) {
      currentIncidents = incidents;
      rebuildMarkers();
    },
  };
}
