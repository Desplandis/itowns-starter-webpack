import * as THREE from 'three';

// Tints building roofs with the colour of the park impact zone (isochrone)
// they stand in.
//
// The isochrone polygons are drawn once into a canvas covering their extent
// in longitude/latitude. The building shader converts each fragment's world
// (EPSG:4978, geocentric) position to longitude/latitude, samples that
// canvas, and blends the zone colour into horizontal faces only (walls keep
// their colour). Switching park only redraws the canvas: no building mesh is
// rebuilt.

const EARTH_RADIUS = 6378137; // EPSG:3857 sphere
const MAX_TEXTURE_SIZE = 4096;

const uniforms = {
    isoMap: { value: null },
    isoBounds: { value: new THREE.Vector4(0, 0, 1, 1) }, // lonMin, latMin, lonMax, latMax (radians)
    isoStrength: { value: 0 }, // 0 until a zone is loaded
};

// Inject the tint into a material made by createLitMaterial (MeshLambert).
export function addRoofTint(material) {
    const previous = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
        previous?.(shader, renderer);
        Object.assign(shader.uniforms, uniforms);

        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', `#include <common>
varying vec3 vIsoWorld;
varying vec3 vIsoUpView;`)
            .replace('#include <project_vertex>', `#include <project_vertex>
vec4 isoWorld = modelMatrix * vec4(transformed, 1.0);
vIsoWorld = isoWorld.xyz;
// Local vertical (geocentric up), in view space like the shading normal.
vIsoUpView = normalize((viewMatrix * vec4(normalize(isoWorld.xyz), 0.0)).xyz);`);

        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>
uniform sampler2D isoMap;
uniform vec4 isoBounds;
uniform float isoStrength;
varying vec3 vIsoWorld;
varying vec3 vIsoUpView;`)
            .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
if (isoStrength > 0.0) {
    // Geocentric -> geodetic (WGS84, ground-level approximation).
    float isoP = length(vIsoWorld.xy);
    vec2 isoLonLat = vec2(atan(vIsoWorld.y, vIsoWorld.x), atan(vIsoWorld.z, isoP * (1.0 - 0.00669437999014)));
    vec2 isoUv = (isoLonLat - isoBounds.xy) / (isoBounds.zw - isoBounds.xy);
    if (all(greaterThanEqual(isoUv, vec2(0.0))) && all(lessThanEqual(isoUv, vec2(1.0)))) {
        vec4 iso = texture2D(isoMap, isoUv);
        // 1 on roofs (facing up), 0 on walls.
        float isoRoof = smoothstep(0.6, 0.85, abs(dot(normal, normalize(vIsoUpView))));
        diffuseColor.rgb = mix(diffuseColor.rgb, iso.rgb, iso.a * isoStrength * isoRoof);
    }
}`);
    };
    material.customProgramCacheKey = () => 'lit-srgb-roof-tint';
    material.needsUpdate = true;
    return material;
}

// --- Isochrone raster -------------------------------------------------------

function mercatorToLonLat([x, y]) {
    return [x / EARTH_RADIUS, 2 * Math.atan(Math.exp(y / EARTH_RADIUS)) - Math.PI / 2];
}

function polygonsOf(geometry) {
    if (geometry.type === 'Polygon') {
        return [geometry.coordinates];
    }
    if (geometry.type === 'MultiPolygon') {
        return geometry.coordinates;
    }
    return [];
}

function rasterize(geojson) {
    // Larger travel times first, so nearer zones are painted on top.
    const features = geojson.features
        .filter(f => f.geometry)
        .sort((a, b) => (b.properties.iso_cat_merged || 0) - (a.properties.iso_cat_merged || 0))
        .map(f => ({
            color: f.properties.color || '#3388ff',
            polygons: polygonsOf(f.geometry).map(rings => rings.map(ring => ring.map(mercatorToLonLat))),
        }));

    let lonMin = Infinity;
    let latMin = Infinity;
    let lonMax = -Infinity;
    let latMax = -Infinity;
    features.forEach(f => f.polygons.forEach(rings => rings[0].forEach(([lon, lat]) => {
        lonMin = Math.min(lonMin, lon);
        lonMax = Math.max(lonMax, lon);
        latMin = Math.min(latMin, lat);
        latMax = Math.max(latMax, lat);
    })));
    if (!features.length || lonMin === Infinity) {
        return null;
    }

    // Keep pixels roughly square on the ground.
    const groundRatio = ((lonMax - lonMin) * Math.cos((latMin + latMax) / 2)) / (latMax - latMin);
    const width = groundRatio >= 1 ? MAX_TEXTURE_SIZE : Math.max(64, Math.round(MAX_TEXTURE_SIZE * groundRatio));
    const height = groundRatio >= 1 ? Math.max(64, Math.round(MAX_TEXTURE_SIZE / groundRatio)) : MAX_TEXTURE_SIZE;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    const sx = width / (lonMax - lonMin);
    const sy = height / (latMax - latMin);

    features.forEach((f) => {
        ctx.fillStyle = f.color;
        ctx.beginPath();
        f.polygons.forEach(rings => rings.forEach((ring) => {
            ring.forEach(([lon, lat], i) => {
                const px = (lon - lonMin) * sx;
                const py = (latMax - lat) * sy;
                if (i === 0) {
                    ctx.moveTo(px, py);
                } else {
                    ctx.lineTo(px, py);
                }
            });
            ctx.closePath();
        }));
        ctx.fill('evenodd'); // inner rings are holes
    });

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace; // decoded to linear when sampled
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    return { texture, bounds: [lonMin, latMin, lonMax, latMax] };
}

let request = 0;
let strength = 0.75;
let loaded = false;

// Load the isochrones of a park and use them for the roof tint.
export async function loadRoofTint(url, view) {
    const id = ++request;
    const geojson = await (await fetch(url)).json();
    if (id !== request) {
        return; // another park was selected meanwhile
    }
    const raster = rasterize(geojson);
    uniforms.isoMap.value?.dispose();
    uniforms.isoMap.value = raster ? raster.texture : null;
    if (raster) {
        uniforms.isoBounds.value.set(...raster.bounds);
    }
    loaded = !!raster;
    uniforms.isoStrength.value = loaded ? strength : 0;
    view.notifyChange();
}

export function setRoofTintStrength(value, view) {
    strength = value;
    uniforms.isoStrength.value = loaded ? strength : 0;
    view.notifyChange();
}

export function getRoofTintStrength() {
    return strength;
}
