import * as itowns from 'itowns';
import * as THREE from 'three';

// Rendering look for the view: sun + ambient lighting on 3D features,
// distance haze, and one full-screen post-processing pass (screen-space
// ambient occlusion and outlines from the depth buffer, light colour
// grading). The sky
// itself is drawn by iTowns' GlobeView atmosphere.
//
// Colour-space convention: iTowns' terrain shader writes its (sRGB) texture
// colours as-is, while three's built-in materials convert linear -> sRGB only
// when drawing straight to the screen. To get the same result whether the
// scene is drawn to the screen or to the post-processing render target, the
// renderer outputs "linear" (no conversion anywhere) and the lit materials
// made with `createLitMaterial` apply the sRGB transfer themselves.

// Haze colour, stored without sRGB -> linear conversion: it is written to the
// screen as-is, like the terrain colours (see the convention above).
const HAZE_COLOR = new THREE.Color().setHex(0xd6e4ef, THREE.LinearSRGBColorSpace);

export function createLitMaterial(parameters) {
    const material = new THREE.MeshLambertMaterial(parameters);
    material.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
            '#include <colorspace_fragment>',
            'gl_FragColor = sRGBTransferOETF( gl_FragColor );');
    };
    material.customProgramCacheKey = () => 'lit-srgb';
    return material;
}

const postVertexShader = /* glsl */`
varying vec2 vUv;
void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const postFragmentShader = /* glsl */`
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform vec2 resolution;
uniform float logDepthFar;   // log2(camera.far + 1)
uniform float projScale;     // pixels per metre at 1 m distance
uniform float aoRadius;      // metres
uniform float aoStrength;
uniform float contrast;
uniform float saturation;
uniform float outlineStrength;
uniform float outlineFade;   // metres: outlines fade out beyond this distance
varying vec2 vUv;

// Logarithmic depth buffer (iTowns default): d = log2(1 + w) / log2(far + 1)
float viewDepth(vec2 uv) {
    float d = texture2D(tDepth, uv).x;
    return exp2(d * logDepthFar) - 1.0;
}

void main() {
    vec4 color = texture2D(tColor, vUv);
    float rawDepth = texture2D(tDepth, vUv).x;

    if (rawDepth >= 1.0) {
        // Background (sky / space): nothing to occlude.
        gl_FragColor = color;
        return;
    }

    // Ambient occlusion: for pairs of opposite samples, compare the average
    // of 1/w (which is linear on screen for a plane) with the centre. A
    // positive difference means a concave crease (wall/ground contact,
    // street canyon). Pairs crossing a depth discontinuity are ignored to
    // avoid dark halos around silhouettes.
    float w0 = exp2(rawDepth * logDepthFar) - 1.0;
    float radiusPx = clamp(aoRadius * projScale / w0, 1.0, 16.0);
    vec2 texel = 1.0 / resolution;
    float occlusion = 0.0;
    float weightSum = 0.0;
    const int DIRS = 4;
    for (int i = 0; i < DIRS; i++) {
        float a = 3.14159265 * (float(i) + 0.5) / float(DIRS);
        vec2 dir = vec2(cos(a), sin(a));
        for (int s = 1; s <= 2; s++) {
            vec2 offset = dir * radiusPx * (float(s) * 0.5) * texel;
            float wa = viewDepth(vUv + offset);
            float wb = viewDepth(vUv - offset);
            float planeW = 2.0 / (1.0 / wa + 1.0 / wb);
            float crease = (w0 - planeW) / aoRadius;
            float jump = max(abs(wa - w0), abs(wb - w0));
            float weight = 1.0 - smoothstep(aoRadius, 3.0 * aoRadius, jump);
            occlusion += clamp(crease, 0.0, 1.0) * weight;
            weightSum += 1.0;
        }
    }
    float ao = 1.0 - aoStrength * clamp(occlusion / weightSum * 2.5, 0.0, 1.0);
    vec3 rgb = color.rgb * ao;

    // Outlines, from the 4 direct neighbours:
    // - silhouettes: a neighbour noticeably farther away (relative jump), so
    //   only the front object gets the line;
    // - creases (roof edges, wall corners): 1/w is linear on screen across a
    //   plane, so its discrete second derivative is ~0 on faces and peaks on
    //   edges.
    if (outlineStrength > 0.0) {
        vec2 tx = vec2(texel.x, 0.0);
        vec2 ty = vec2(0.0, texel.y);
        float wl = viewDepth(vUv - tx);
        float wr = viewDepth(vUv + tx);
        float wd = viewDepth(vUv - ty);
        float wu = viewDepth(vUv + ty);
        float jump = (max(max(wl, wr), max(wd, wu)) - w0) / w0;
        float silhouette = smoothstep(0.03, 0.08, jump);
        float inv0 = 1.0 / w0;
        float curvature = (abs(1.0 / wl + 1.0 / wr - 2.0 * inv0) + abs(1.0 / wd + 1.0 / wu - 2.0 * inv0)) * w0;
        float crease = smoothstep(0.004, 0.012, curvature) * (1.0 - silhouette);
        float fade = 1.0 - smoothstep(outlineFade * 0.4, outlineFade, w0);
        rgb *= 1.0 - outlineStrength * fade * max(silhouette, 0.6 * crease);
    }

    // Light grading.
    float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
    rgb = mix(vec3(luma), rgb, saturation);
    rgb = (rgb - 0.5) * contrast + 0.5;

    gl_FragColor = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}`;

export function setupShading(view, gui) {
    const renderer = view.mainLoop.gfxEngine.renderer;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;

    const settings = {
        postProcessing: true,
        aoStrength: 0.4,
        aoRadius: 4,
        contrast: 1.06,
        saturation: 1.1,
        outlineStrength: 0.5,
        outlineFade: 3000,
        haze: true,
        sunAzimuth: 215,
        sunElevation: 40,
        sunIntensity: 0.75,
        ambientIntensity: 0.32,
    };

    // --- Lights -----------------------------------------------------------
    // Physically based light units: a Lambert surface reaches its full colour
    // with an irradiance of PI.
    const ambient = new THREE.AmbientLight(0xffffff);
    const sun = new THREE.DirectionalLight(0xfff4e0);
    view.scene.add(ambient, sun, sun.target);

    const center = new itowns.Coordinates('EPSG:4326', 4.855978, 45.761056, 0);
    const centerWorld = center.as(view.referenceCrs).toVector3();
    const up = centerWorld.clone().normalize();
    const lon = THREE.MathUtils.degToRad(center.longitude);
    const east = new THREE.Vector3(-Math.sin(lon), Math.cos(lon), 0);
    const north = new THREE.Vector3().crossVectors(up, east);

    function updateLights() {
        const az = THREE.MathUtils.degToRad(settings.sunAzimuth);
        const el = THREE.MathUtils.degToRad(settings.sunElevation);
        const dir = new THREE.Vector3()
            .addScaledVector(east, Math.cos(el) * Math.sin(az))
            .addScaledVector(north, Math.cos(el) * Math.cos(az))
            .addScaledVector(up, Math.sin(el));
        sun.position.copy(centerWorld).addScaledVector(dir, 10000);
        sun.target.position.copy(centerWorld);
        sun.updateMatrixWorld();
        sun.target.updateMatrixWorld();
        sun.intensity = settings.sunIntensity * Math.PI;
        ambient.intensity = settings.ambientIntensity * Math.PI;
        view.notifyChange();
    }
    updateLights();

    // --- Haze (scene fog, supported by both terrain and lit materials) ----
    const fog = new THREE.Fog(HAZE_COLOR, 1, 2);
    const cameraCoord = new itowns.Coordinates(view.referenceCrs, 0, 0, 0);
    const cameraGeo = new itowns.Coordinates('EPSG:4326', 0, 0, 0);
    let altitude = 1000;

    view.addFrameRequester(itowns.MAIN_LOOP_EVENTS.BEFORE_RENDER, () => {
        const p = view.camera3D.position;
        cameraCoord.setFromValues(p.x, p.y, p.z);
        altitude = Math.max(cameraCoord.as('EPSG:4326', cameraGeo).altitude, 10);
        // Push the haze away as the camera climbs so the top-down view stays
        // clear, and bring it in for low, grazing views.
        fog.near = Math.max(1500, altitude * 3);
        fog.far = fog.near * 10;
        view.scene.fog = settings.haze && altitude < 60000 ? fog : null;
    });

    // --- Post-processing pass ---------------------------------------------
    const size = new THREE.Vector2();
    const depthTexture = new THREE.DepthTexture(1, 1, THREE.FloatType);
    const target = new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.UnsignedByteType,
        depthTexture,
        depthBuffer: true,
    });

    const postMaterial = new THREE.ShaderMaterial({
        vertexShader: postVertexShader,
        fragmentShader: postFragmentShader,
        uniforms: {
            tColor: { value: target.texture },
            tDepth: { value: depthTexture },
            resolution: { value: new THREE.Vector2() },
            logDepthFar: { value: 1 },
            projScale: { value: 1 },
            aoRadius: { value: settings.aoRadius },
            aoStrength: { value: settings.aoStrength },
            contrast: { value: settings.contrast },
            saturation: { value: settings.saturation },
            outlineStrength: { value: settings.outlineStrength },
            outlineFade: { value: settings.outlineFade },
        },
        depthTest: false,
        depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMaterial);
    quad.frustumCulled = false;
    const postScene = new THREE.Scene();
    postScene.add(quad);
    const postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const engine = view.mainLoop.gfxEngine;
    view.render = function render() {
        const camera = view.camera3D;
        if (!settings.postProcessing) {
            engine.renderView(view);
            return;
        }
        renderer.getDrawingBufferSize(size);
        if (target.width !== size.x || target.height !== size.y) {
            target.setSize(size.x, size.y);
        }

        renderer.setRenderTarget(target);
        renderer.clear();
        renderer.render(view.scene, camera);
        renderer.setRenderTarget(null);

        const u = postMaterial.uniforms;
        u.resolution.value.copy(size);
        u.logDepthFar.value = Math.log2(camera.far + 1);
        u.projScale.value = size.y / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
        u.aoRadius.value = settings.aoRadius;
        u.aoStrength.value = settings.aoStrength;
        u.contrast.value = settings.contrast;
        u.saturation.value = settings.saturation;
        u.outlineStrength.value = settings.outlineStrength;
        u.outlineFade.value = settings.outlineFade;

        renderer.clear();
        renderer.render(postScene, postCamera);
        if (view.tileLayer) {
            engine.label2dRenderer.render(view.tileLayer.object3d, camera);
        }
    };

    // --- GUI --------------------------------------------------------------
    const folder = gui.addFolder('Shading');
    const redraw = () => view.notifyChange();
    folder.add(settings, 'postProcessing').name('Post-processing').onChange(redraw);
    folder.add(settings, 'aoStrength', 0, 1, 0.05).name('AO strength').onChange(redraw);
    folder.add(settings, 'aoRadius', 1, 30, 0.5).name('AO radius (m)').onChange(redraw);
    folder.add(settings, 'contrast', 0.8, 1.4, 0.01).name('Contrast').onChange(redraw);
    folder.add(settings, 'saturation', 0, 2, 0.05).name('Saturation').onChange(redraw);
    folder.add(settings, 'outlineStrength', 0, 1, 0.05).name('Outlines').onChange(redraw);
    folder.add(settings, 'outlineFade', 500, 10000, 100).name('Outline fade (m)').onChange(redraw);
    folder.add(settings, 'haze').name('Haze').onChange(redraw);
    folder.add(settings, 'sunAzimuth', 0, 360, 1).name('Sun azimuth (°)').onChange(updateLights);
    folder.add(settings, 'sunElevation', 5, 90, 1).name('Sun elevation (°)').onChange(updateLights);
    folder.add(settings, 'sunIntensity', 0, 2, 0.05).name('Sun intensity').onChange(updateLights);
    folder.add(settings, 'ambientIntensity', 0, 2, 0.05).name('Ambient intensity').onChange(updateLights);

    return settings;
}
