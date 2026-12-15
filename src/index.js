import * as itowns from 'itowns';
import GuiTools from 'itowns-gui-tools';
import * as itownsDebug from 'itowns-debug';
import * as THREE from 'three';
import { setupShading, createLitMaterial } from './shading.js';
import { buildTreeInstances } from './trees.js';
import { addRoofTint, loadRoofTint, setRoofTintStrength, getRoofTintStrength } from './roofTint.js';

var scaler, tile, meshes = [];
// Get our `<div id="viewerId">` element. When creating a `View`, a canvas will
// be appended to this element.
const viewerDiv = document.getElementById('viewerDiv');

// Define an initial camera position
var placement = {
    coord: new itowns.Coordinates('EPSG:4326', 4.855978, 45.761056), 
    range: 3000,
    tilt: 45,
}
// Create an empty Globe View
const view = new itowns.GlobeView(viewerDiv, placement);

// Debug UI: dat.gui layer panel + tile debug overlay
const menuGlobe = new GuiTools('menuDiv', view);

// Sun/ambient lighting, haze and post-processing (AO, sky, grading).
setupShading(view, menuGlobe.gui);

// Declare your data source configuration. In this context, those are the
// parameters used in the WMTS requests.
const orthoConfig = {
    'url': 'https://data.geopf.fr/wmts',
    'crs': 'EPSG:3857',
    'format': 'image/jpeg',
    'name': 'ORTHOIMAGERY.ORTHOPHOTOS',
    'tileMatrixSet': 'PM',
};

// Instantiate the WMTS source of your imagery layer.
const imagerySource = new itowns.WMTSSource(orthoConfig);

// Create your imagery layer
const imageryLayer = new itowns.ColorLayer('imagery', {
    source: imagerySource,
});

// Add it to source view!
view.addLayer(imageryLayer).then(menuGlobe.addLayerGUI.bind(menuGlobe));


// Add two elevation layers.
// These will deform iTowns globe geometry to represent terrain elevation.
function addElevationLayerFromConfig(config) {
    config.source = new itowns.WMTSSource(config.source);
    var layer = new itowns.ElevationLayer(config.id, config);
    view.addLayer(layer);
}
itowns.Fetcher.json('./layers/JSONLayers/IGN_MNT_HIGHRES.json').then(addElevationLayerFromConfig);
itowns.Fetcher.json('./layers/JSONLayers/WORLD_DTM.json').then(addElevationLayerFromConfig);

function colorBuildings(properties) {
    if (properties.usage_1 === 'Résidentiel') {
        return '#FDFDFF';
    } else if (properties.usage_1 === 'Annexe') {
        return '#C6C5B9';
    } else if (properties.usage_1 === 'Commercial et services') {
        return '#62929E';
    } else if (properties.usage_1 === 'Religieux') {
        return '#393D3F';
    } else if (properties.usage_1 === 'Sportif') {
        return '#546A7B';
    }

    return '#555555';
}

function altitudeBuildings(properties) {
    return properties.altitude_minimale_sol;
}

function extrudeBuildings(properties) {
    return properties.hauteur;
}

function acceptFeature(properties) {
    return !!properties.hauteur;
}

function acceptTree(properties) {
    return !!properties.hauteurtotale_m;
}

function colorTree(properties) {
    // Darker/deeper green for taller trees, capped at 25m.
    var height = Math.min(properties.hauteurtotale_m || 5, 25);
    var lightness = 55 - (height / 25) * 30;
    return `hsl(110, 55%, ${lightness}%)`;
}

function radiusTree(properties) {
    var crownDiameter = properties.diametrecouronne_m || 3;
    return Math.min(Math.max(crownDiameter, 2), 12);
}

function altitudeLine(properties, ctx) {
    var result;
    var z = 0;
    if (ctx.coordinates) {
        result = itowns.DEMUtils.getTerrainObjectAt(view.tileLayer, ctx.coordinates, 0, tile);
        if (!result) {
            result = itowns.DEMUtils.getTerrainObjectAt(view.tileLayer, ctx.coordinates, 0);
        }
        if (result) {
            tile = [result.tile];
            z = result.coord.z;
        }
        return z + 5;
    }
}

scaler = function update(/* dt */) {
    var i;
    var mesh;
    if (meshes.length) {
        view.notifyChange();
    }
    for (i = 0; i < meshes.length; i++) {
        mesh = meshes[i];
        if (mesh) {
            mesh.scale.z = Math.min(
                1.0, mesh.scale.z + 0.1);
            mesh.updateMatrixWorld();
        }
    }
    meshes = meshes.filter(function filter(m) { return m.scale.z < 1; });
};

view.addFrameRequester(itowns.MAIN_LOOP_EVENTS.BEFORE_RENDER, scaler);

// Distance culling for feature layers. A FeatureGeometryLayer loads data on
// every visible tile whose level equals zoom.min; with a grazing (horizontal)
// camera those tiles extend to the horizon, so thousands of far features get
// fetched, meshed and drawn. This wraps layer.update so tiles farther than
// `layer.maxDistance` (camera to nearest point of the tile's bounding sphere)
// neither load nor display their features. The layer's object3d is cleared
// on every camera move (FeatureGeometryLayer.preUpdate) and re-filled by
// update() for each tile, so skipping far tiles also hides what they loaded.
const tileCenter = new THREE.Vector3();
function limitFeatureDistance(layer, maxDistance) {
    const originalUpdate = layer.update;
    layer.maxDistance = maxDistance;
    layer.update = function updateWithinDistance(context, l, node) {
        if (node.parent && node.boundingSphere) {
            tileCenter.copy(node.boundingSphere.center).applyMatrix4(node.matrixWorld);
            const distance = context.camera.camera3D.position.distanceTo(tileCenter) - node.boundingSphere.radius;
            if (distance > layer.maxDistance) {
                return;
            }
        }
        return originalUpdate.call(this, context, l, node);
    };
}

function addDistanceGUI(layer, max) {
    menuGlobe.gui.add(layer, 'maxDistance', 200, max, 100)
        .name(`${layer.id} max dist (m)`)
        .onChange(() => view.notifyChange(view.tileLayer));
}

var lyonExtent = {
    west: 4.568,
    east: 5.18,
    south: 45.437,
    north: 46.03,
};

var wfsBuildingSource = new itowns.WFSSource({
    url: 'https://data.geopf.fr/wfs/ows?',
    version: '2.0.0',
    typeName: 'BDTOPO_V3:batiment',
    crs: 'EPSG:4326',
    ipr: 'IGN',
    format: 'application/json',
    extent: lyonExtent,
});

// Lit material shared by all building meshes. itowns' default is an unlit
// MeshBasicMaterial, which makes roofs and walls the same flat colour;
// flatShading derives face normals in the shader, so the extruded geometry
// needs no normal attribute.
// Roofs are also tinted with the colour of the park impact zone they are in
// (see roofTint.js).
const buildingMaterial = addRoofTint(createLitMaterial({ vertexColors: true, flatShading: true }));

var wfsBuildingLayer = new itowns.FeatureGeometryLayer('WFS Building',{
    batchId: function (property, featureId) { return featureId; },
    onMeshCreated: function scaleZ(mesh) {
        mesh.traverse((obj) => {
            if (obj.isMesh) {
                obj.material = buildingMaterial;
            }
        });
        mesh.children.forEach(c => {
            c.scale.z = 0.01;
            meshes.push(c);
        })
    },
    filter: acceptFeature,
    source: wfsBuildingSource,
    zoom: { min: 14 },
    style: { fill: {
        color: colorBuildings,
        base_altitude: altitudeBuildings,
        extrusion_height: extrudeBuildings } }
});

limitFeatureDistance(wfsBuildingLayer, 2500);
addDistanceGUI(wfsBuildingLayer, 8000);
view.addLayer(wfsBuildingLayer).then( (layer) => itownsDebug.GeometryDebug.createGeometryDebugUI(menuGlobe.gui, view, layer));

// Vegetation layer: alignment trees from Métropole de Lyon's WFS.
var wfsTreesSource = new itowns.WFSSource({
    url: 'https://download.data.grandlyon.com/wfs/grandlyon?',
    version: '2.0.0',
    typeName: 'metropole-de-lyon:abr_arbres_alignement.abrarbre',
    crs: 'EPSG:4326',
    ipr: 'Métropole de Lyon',
    format: 'application/json',
    extent: lyonExtent,
});

var wfsTreesLayer = new itowns.FeatureGeometryLayer('WFS Trees', {
    filter: acceptTree,
    source: wfsTreesSource,
    zoom: { min: 16 },
    onMeshCreated: buildTreeInstances,
    style: {
        point: {
            base_altitude: altitudeLine,
            color: colorTree,
            radius: radiusTree,
        }
    },
});

view.addLayer(wfsTreesLayer).then( (layer) => itownsDebug.GeometryDebug.createGeometryDebugUI(menuGlobe.gui, view, layer));

// parks layer: Lyon's public parks from Métropole de Lyon's WFS.
const parksSource = new itowns.FileSource({
    url: './layers/GeoJSON/parks.geojson',
    crs: 'EPSG:4326',
    format: 'application/json',
});

const parksLayer = new itowns.ColorLayer('parks', {
    name: 'parks',
    transparent: true,
    source: parksSource,
    style: {
        fill: {
            color: 'green',
            opacity: 0.5,
        },
        stroke: {
            color: 'white',
        },
    },
});

view.addLayer(parksLayer).then(menuGlobe.addLayerGUI.bind(menuGlobe));


// Parks with precomputed impact zones. `file` is the suffix of the
// isochrones_<file>.geojson / isolines_<file>.geojson pair.
const impactZones = [
    { label: 'All parks', file: 'parks_3857' },
    { label: "Parc de la Tête d'Or", file: 'tete_dor' },
    { label: "Parc de l'Europe", file: 'europe' },
    { label: 'Parc de l\'Hippodrome', file: 'hippodrome' },
    { label: 'Parc René Dumont', file: 'rene_dumont' },
    { label: 'Parc Étienne Gagnaire', file: 'etienne_gagnaire' },
];

function createIsochronesLayer(file) {
    return new itowns.ColorLayer('isochrones', {
        name: 'isochrones',
        transparent: true,
        source: new itowns.FileSource({
            url: `./layers/GeoJSON/isochrones_${file}.geojson`,
            crs: 'EPSG:3857',
            format: 'application/json',
        }),
        // Soft tinted zones with a thin border in the zone's own colour
        // (rather than an opaque fill with a white outline).
        style: {
            fill: {
                color: properties => properties.color || 'blue',
                opacity: 0.28,
            },
            stroke: {
                color: properties => properties.color || 'blue',
                opacity: 0.85,
                width: 2,
            },
        },
    });
}

function createIsolinesLayer(file) {
    return new itowns.ColorLayer('isolines', {
        name: 'isolines',
        transparent: true,
        source: new itowns.FileSource({
            url: `./layers/GeoJSON/isolines_${file}.geojson`,
            crs: 'EPSG:3857',
            format: 'application/json',
        }),
        // Street segments coloured by travel-time category. Category 0
        // (black, no travel time class) is hidden.
        style: {
            stroke: {
                color: properties => properties.color || 'white',
                opacity: properties => (properties.iso_cat_merged ? 0.95 : 0),
                width: 3,
            },
        },
    });
}

// The impact zones are shown on building roofs; the flat zones on the ground
// are off by default (the "Ground isochrones" checkbox brings them back).
const impactDisplay = { groundIsochrones: false, roofTint: getRoofTintStrength() };

function showImpactZone(file) {
    ['isochrones', 'isolines'].forEach((id) => {
        if (view.getLayerById(id)) {
            view.removeLayer(id);
            menuGlobe.removeLayersGUI(id);
        }
    });
    const isochronesLayer = createIsochronesLayer(file);
    isochronesLayer.visible = impactDisplay.groundIsochrones;
    view.addLayer(isochronesLayer).then(menuGlobe.addLayerGUI.bind(menuGlobe));
    view.addLayer(createIsolinesLayer(file)).then(menuGlobe.addLayerGUI.bind(menuGlobe));
    loadRoofTint(`./layers/GeoJSON/isochrones_${file}.geojson`, view);
}

// Park selector in the dat.gui panel.
const parkOptions = {};
impactZones.forEach((zone) => { parkOptions[zone.label] = zone.file; });
const parkSelection = { park: 'tete_dor' };
menuGlobe.gui.add(parkSelection, 'park', parkOptions).name('Park impact zone').onChange(showImpactZone);
menuGlobe.gui.add(impactDisplay, 'roofTint', 0, 1, 0.05).name('Roof tint')
    .onChange(value => setRoofTintStrength(value, view));
menuGlobe.gui.add(impactDisplay, 'groundIsochrones').name('Ground isochrones').onChange((visible) => {
    const layer = view.getLayerById('isochrones');
    if (layer) {
        layer.visible = visible;
        view.notifyChange(layer);
    }
});

showImpactZone(parkSelection.park);

itownsDebug.createTileDebugUI(menuGlobe.gui, view);
