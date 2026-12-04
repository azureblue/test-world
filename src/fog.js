import { rgb } from "./settings.js";

/**
 * The fog for one camera state: the Fog block (shaders/README.md) and the clear colour.
 */
class FogState {
    /** the Fog block, all of it (8 floats in std140), written with one bufferSubData */
    uniformData;
    /** @type {number[]} the fog colour: empty space beyond the loaded chunks is as far as it gets */
    clearColor;

    /**
     * fog amount = min + (max - min) * smoothstep(start, 1, distance² / fogDistance²)
     * @param {number} fogDistance
     * @param {number[]} color
     * @param {number} start
     * @param {number} min
     * @param {number} max
     */
    constructor(fogDistance, color, start, min, max) {
        // std140: fog_inv_dist_sq fills the slot after the vec3 fog_color, the rest follows without padding:
        // [fog_color.rgb, fog_inv_dist_sq, fog_scale, fog_bias, fog_min, fog_range];
        // scale and bias turn smoothstep(start, 1, x) into smoothstep(0, 1, x * scale + bias), no division in shaders
        const scale = 1 / (1 - start);
        this.uniformData = new Float32Array([...color, 1 / (fogDistance * fogDistance), scale, -start * scale, min, max - min]);
        this.clearColor = color;
    }

    /**
     * @param {number[]} color the fog's colour (and the clear colour)
     */
    setColor(color) {
        this.uniformData.set(color, 0);
        this.clearColor = color;
    }
}

/**
 * Fog above and under water, from settings.sky and settings.water.
 */
export class Fog {
    /** @type {FogState} */
    aboveWater;
    /** @type {FogState} */
    underWater;

    /**
     * @param {typeof import("./settings.js").Settings.sky} sky
     * @param {typeof import("./settings.js").Settings.water} water
     * @param {number} autoDistance in blocks: the fog distance when sky.fogDistance is 0
     */
    constructor(sky, water, autoDistance) {
        const fogDistance = sky.fogDistance > 0 ? sky.fogDistance : autoDistance;
        this.aboveWater = new FogState(fogDistance, rgb(sky.horizonColor), sky.fogStart, 0, 1);

        // Seen from above, the water surface (alpha a = water.opacity, set by the water shader, the colour not
        // premultiplied, blended with ONE, ONE_MINUS_SRC_ALPHA) gives tex.rgb + (1 - a) * scene, i.e. the scene mixed by
        // a towards tex.rgb / a: that is the water colour.
        const alpha = water.opacity;
        const waterColor = rgb(water.textureColor).map(v => v / alpha);
        const under = water.underwater;
        this.#underWaterColor = waterColor.map(v => v * under.colorScale);
        this.underWater = new FogState(under.fogDistance, this.#underWaterColor, under.fogStart, under.fogMin, under.fogMax);
    }

    /** the water fog's colour by day */
    #underWaterColor;

    /**
     * The colours for the sun's height (sun.js): above water the sky's at the horizon, under water the water's by the
     * sky light's brightness.
     * @param {number[]} horizon
     * @param {number} brightness 0..1
     */
    setSky(horizon, brightness) {
        this.aboveWater.setColor(horizon);
        for (let i = 0; i < 3; i++)
            this.#underWaterLit[i] = this.#underWaterColor[i] * brightness;
        this.underWater.setColor(this.#underWaterLit);
    }

    /** setSky's under water colour (reused: it runs every frame with a day length) */
    #underWaterLit = [0, 0, 0];

    /**
     * @param {boolean} inWater
     * @returns {FogState}
     */
    get(inWater) {
        return inWater ? this.underWater : this.aboveWater;
    }
}
