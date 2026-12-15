import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createLitMaterial } from './shading.js';

// Alignment trees drawn as low-poly silhouettes chosen from the tree's genus
// (field `genre` of the Métropole de Lyon data), with a per-tree colour and a
// soft contact shadow on the ground.
//
// Every crown geometry is built in a unit frame: radius 1, from z = 0 (base of
// the crown) to z = 1 (top), z up. Instances scale it to the tree's crown
// radius and crown height. Each crown stays around 100-250 triangles.

// --- Crown shapes ---------------------------------------------------------

// Revolve a (radius, height) profile around the vertical axis.
function latheCrown(profile, segments = 8) {
    const points = profile.map(([r, h]) => new THREE.Vector2(r, h));
    const geometry = new THREE.LatheGeometry(points, segments);
    geometry.rotateX(Math.PI / 2); // lathe axis Y -> Z (up in the tile frame)
    return geometry;
}

// A few overlapping blobs: irregular, airy crowns (ash, oak, cherry...).
function clusterCrown() {
    const blobs = [
        [0, 0, 0.55, 0.62],
        [0.42, 0.18, 0.42, 0.5],
        [-0.38, 0.25, 0.4, 0.48],
        [0.05, -0.42, 0.38, 0.5],
    ].map(([x, y, z, r]) => {
        const g = new THREE.IcosahedronGeometry(r, 1);
        g.translate(x, y, z);
        return g;
    });
    const geometry = mergeGeometries(blobs);
    // Normalise into the unit frame.
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    const radius = Math.max(-box.min.x, box.max.x, -box.min.y, box.max.y);
    geometry.translate(0, 0, -box.min.z);
    geometry.scale(1 / radius, 1 / radius, 1 / (box.max.z - box.min.z));
    return geometry;
}

// `heightRatio` caps the crown height relative to its radius, `radiusRatio`
// caps the radius relative to the crown height: that is what makes a cone
// pointed, a parasol flat or a fastigiate tree narrow, whatever the data says.
const SHAPES = {
    round: { // plane tree, maple, hackberry, elm...
        geometry: latheCrown([[0, 0], [0.62, 0.04], [0.93, 0.2], [1, 0.45], [0.92, 0.7], [0.62, 0.92], [0, 1]]),
        hsl: [0.27, 0.42, 0.3],
    },
    ovoid: { // lime, sweetgum, hornbeam, birch...: egg shape, narrower top
        geometry: latheCrown([[0, 0], [0.7, 0.07], [0.98, 0.28], [0.95, 0.5], [0.74, 0.73], [0.38, 0.92], [0, 1]]),
        hsl: [0.21, 0.45, 0.34],
        heightRatio: 2.4,
    },
    parasol: { // pagoda tree, honey locust, silk tree...: flat, spreading
        geometry: latheCrown([[0, 0], [0.86, 0.04], [1, 0.3], [0.88, 0.62], [0.5, 0.9], [0, 1]]),
        hsl: [0.22, 0.38, 0.36],
        heightRatio: 0.85,
    },
    cone: { // cedar, metasequoia, ornamental pear...: pointed
        geometry: latheCrown([[0, 0], [1, 0.07], [0.78, 0.32], [0.48, 0.62], [0.2, 0.86], [0, 1]]),
        hsl: [0.36, 0.4, 0.22],
        radiusRatio: 0.45,
    },
    columnar: { // fastigiate varieties: narrow and tall
        geometry: latheCrown([[0, 0], [0.8, 0.05], [1, 0.28], [0.96, 0.6], [0.55, 0.88], [0, 1]], 7),
        hsl: [0.28, 0.4, 0.28],
        radiusRatio: 0.24,
    },
    cluster: { // ash, oak, cherry, apple...: irregular
        geometry: clusterCrown(),
        hsl: [0.25, 0.4, 0.31],
    },
};

const GENUS_SHAPE = {
    Platanus: 'round', Acer: 'round', Celtis: 'round', Ulmus: 'round', Zelkova: 'round',
    Morus: 'round', Aesculus: 'round', Fagus: 'round', Catalpa: 'round', Paulownia: 'round',
    Pterocarya: 'round', Cedrela: 'round', Parrotia: 'round',
    Tilia: 'ovoid', Liquidambar: 'ovoid', Carpinus: 'ovoid', Ostrya: 'ovoid', Alnus: 'ovoid',
    Betula: 'ovoid', Corylus: 'ovoid', Ginkgo: 'ovoid', Liriodendron: 'ovoid', Populus: 'ovoid',
    Magnolia: 'ovoid',
    Sophora: 'parasol', Styphnolobium: 'parasol', Gleditsia: 'parasol', Albizzia: 'parasol',
    Albizia: 'parasol', Koelreuteria: 'parasol', Robinia: 'parasol', Melia: 'parasol',
    Evodia: 'parasol', Cercis: 'parasol', Lagerstroemia: 'parasol',
    Pirus: 'cone', Pyrus: 'cone', Cedrus: 'cone', Metasequoia: 'cone', Calocedrus: 'cone',
    Cupressus: 'cone', Pinus: 'cone', Taxodium: 'cone', Picea: 'cone', Abies: 'cone',
    Fraxinus: 'cluster', Quercus: 'cluster', Prunus: 'cluster', Malus: 'cluster',
    Salix: 'cluster', Crataegus: 'cluster', Amelanchier: 'cluster', Sambucus: 'cluster',
};

// Genus-specific hue/saturation/lightness overrides on top of the shape's.
const GENUS_HSL = {
    Celtis: [0.3, 0.4, 0.24],      // dark green
    Tilia: [0.19, 0.48, 0.38],     // light, yellowish
    Gleditsia: [0.18, 0.5, 0.4],   // light, airy
    Ginkgo: [0.17, 0.5, 0.38],
    Cedrus: [0.42, 0.25, 0.25],    // blue-green
    Pinus: [0.38, 0.35, 0.2],
    Prunus: [0.24, 0.32, 0.3],
    Malus: [0.24, 0.32, 0.32],
};

const FASTIGIATE = /fastig|italica|columna|columella|pyramid|obelisk|capital|chanticleer|upright|erecta|stricta/i;

function shapeOf(properties) {
    if (FASTIGIATE.test(properties.variete || '') || FASTIGIATE.test(properties.essence || '')) {
        return 'columnar';
    }
    return GENUS_SHAPE[properties.genre] || 'round';
}

// --- Shared resources -------------------------------------------------------

const trunkGeometry = new THREE.CylinderGeometry(1, 1, 1, 6, 1, true);
trunkGeometry.rotateX(Math.PI / 2);
trunkGeometry.translate(0, 0, 0.5); // base at z = 0
const trunkMaterial = createLitMaterial({ color: 0x6b4a2f });
const crownMaterial = createLitMaterial({ color: 0xffffff }); // tinted per instance

function radialShadowTexture() {
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, '#fff');
    gradient.addColorStop(0.5, '#aaa');
    gradient.addColorStop(1, '#000');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
    return new THREE.CanvasTexture(canvas);
}
const shadowGeometry = new THREE.CircleGeometry(1, 16);
const shadowMaterial = new THREE.MeshBasicMaterial({
    color: 0x000000,
    alphaMap: radialShadowTexture(),
    transparent: true,
    opacity: 0.45,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
});

// Deterministic pseudo-random numbers from the tree's id, so a tree keeps its
// rotation and tint when its tile is reloaded.
function hash(seed, salt) {
    let h = (seed * 374761393 + salt * 668265263) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// --- Builder ----------------------------------------------------------------

const matrix = new THREE.Matrix4();
const position = new THREE.Vector3();
const scale = new THREE.Vector3();
const rotation = new THREE.Quaternion();
const identity = new THREE.Quaternion();
const zAxis = new THREE.Vector3(0, 0, 1);
const color = new THREE.Color();

function finalize(mesh) {
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) {
        mesh.instanceColor.needsUpdate = true;
    }
    mesh.computeBoundingSphere();
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    return mesh;
}

// style.point.model.object (itowns' built-in point->3D-model instancing)
// ignores style.point.base_altitude: pointsToInstancedMeshes() in itowns'
// Feature2Mesh.js positions instances from the raw, un-draped feature
// vertices. So itowns builds its normal point sprite (correctly draped on the
// terrain by the layer's base_altitude) and we replace it here with our own
// instanced trees placed at those positions.
export function buildTreeInstances(featureMesh) {
    const pointMeshes = [];
    featureMesh.traverse((obj) => {
        if (obj.isPoints && obj.feature) {
            pointMeshes.push(obj);
        }
    });

    pointMeshes.forEach((obj) => {
        const positions = obj.geometry.attributes.position.array;
        const geometries = obj.feature.geometries;
        const count = geometries.length;

        // Group trees by crown shape: one InstancedMesh per shape and tile.
        const byShape = {};
        for (let i = 0; i < count; i++) {
            const shape = shapeOf(geometries[i].properties);
            (byShape[shape] = byShape[shape] || []).push(i);
        }

        const trunks = new THREE.InstancedMesh(trunkGeometry, trunkMaterial, count);
        const shadows = new THREE.InstancedMesh(shadowGeometry, shadowMaterial, count);
        const crowns = [];
        let n = 0;

        Object.entries(byShape).forEach(([shapeName, indices]) => {
            const shape = SHAPES[shapeName];
            const mesh = new THREE.InstancedMesh(shape.geometry, crownMaterial, indices.length);

            indices.forEach((i, k) => {
                const p = geometries[i].properties;
                const seed = p.gid || p.identifiant || i;
                const gx = positions[i * 3];
                const gy = positions[i * 3 + 1];
                const gz = positions[i * 3 + 2] - 2;

                const total = p.hauteurtotale_m || 10;
                const crownBase = Math.min(Math.max((p.hauteurfut_m || total * 0.3) * 0.85, 1), total * 0.7);
                let crownHeight = Math.max(total - crownBase, 1.5);
                let radius = (p.rayoncouronne_m || (p.diametrecouronne_m ? p.diametrecouronne_m / 2 : 2.5));
                radius *= 0.92 + 0.16 * hash(seed, 1);
                if (shape.radiusRatio) {
                    radius = Math.min(radius, crownHeight * shape.radiusRatio);
                }
                if (shape.heightRatio) {
                    crownHeight = Math.min(crownHeight, radius * shape.heightRatio);
                }

                // Crown.
                rotation.setFromAxisAngle(zAxis, hash(seed, 2) * Math.PI * 2);
                position.set(gx, gy, gz + crownBase);
                scale.set(radius, radius, crownHeight);
                matrix.compose(position, rotation, scale);
                mesh.setMatrixAt(k, matrix);

                const [h, s, l] = GENUS_HSL[p.genre] || shape.hsl;
                color.setHSL(
                    h + (hash(seed, 3) - 0.5) * 0.04,
                    THREE.MathUtils.clamp(s + (hash(seed, 4) - 0.5) * 0.14, 0, 1),
                    THREE.MathUtils.clamp(l + (hash(seed, 5) - 0.5) * 0.1, 0, 1));
                mesh.setColorAt(k, color);

                // Trunk: real girth from the circumference, a bit exaggerated
                // so it stays visible, and hidden inside the crown at the top.
                const trunkRadius = Math.max(((p.circonference_cm || 60) / (2 * Math.PI * 100)) * 1.3, 0.15);
                position.set(gx, gy, gz);
                scale.set(trunkRadius, trunkRadius, crownBase + crownHeight * 0.3);
                matrix.compose(position, identity, scale);
                trunks.setMatrixAt(n, matrix);

                // Contact shadow on the ground.
                position.set(gx, gy, gz + 0.2);
                scale.setScalar(radius * 1.15);
                matrix.compose(position, identity, scale);
                shadows.setMatrixAt(n, matrix);
                n++;
            });
            crowns.push(finalize(mesh));
        });

        const parent = obj.parent;
        parent.remove(obj);
        obj.geometry.dispose();
        parent.add(finalize(shadows), finalize(trunks), ...crowns);
    });
}
