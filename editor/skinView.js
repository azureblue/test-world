// The texture editor's view of an animal (an animal's texture edited): its model's boxes with the texture as it's
// painted, standing still (nothing turned), dragged to turn around it, the wheel zooming. Drawn by a ray a pixel
// (orthographic, at half the canvas's resolution: the texels big anyway), each box's faces mapped as entity.vert does.
import { boxFaces, textureSize } from "../src/entities/entityTexture.js";

/** a face's shading (boxFaces' order: up, down, right +x, front +y, left -x, back -y), as the game's by the sun */
const SHADE = [1, 0.5, 0.7, 0.8, 0.6, 0.6];

export class SkinView {
    #canvas;
    #yaw = -0.7;
    #pitch = 0.35;
    #zoom = 1;
    /** @type {Array<import("../src/entities/entityTexture.js").EntityBox> | null} */
    #model = null;
    /** @type {ImageData | null} */
    #image = null;

    /** @param {HTMLCanvasElement} canvas */
    constructor(canvas) {
        this.#canvas = canvas;
        let drag = null;
        canvas.addEventListener("pointerdown", (e) => {
            drag = { x: e.clientX, y: e.clientY };
            canvas.setPointerCapture(e.pointerId);
        });
        canvas.addEventListener("pointerup", () => drag = null);
        canvas.addEventListener("pointermove", (e) => {
            if (drag === null)
                return;
            this.#yaw -= (e.clientX - drag.x) * 0.01;
            this.#pitch = Math.max(-1.5, Math.min(1.5, this.#pitch + (e.clientY - drag.y) * 0.01));
            drag = { x: e.clientX, y: e.clientY };
            this.draw();
        });
        canvas.addEventListener("wheel", (e) => {
            e.preventDefault();
            this.#zoom = Math.max(0.3, Math.min(5, this.#zoom * Math.exp(-e.deltaY * 0.001)));
            this.draw();
        }, { passive: false });
        new ResizeObserver(() => this.draw()).observe(canvas);
    }

    /**
     * @param {Array<import("../src/entities/entityTexture.js").EntityBox>} model
     * @param {ImageData} image its texture (its patches painted, or not)
     */
    show(model, image) {
        this.#model = model;
        this.#image = image;
        this.draw();
    }

    draw() {
        const canvas = this.#canvas, W = Math.max(1, canvas.clientWidth >> 1), H = Math.max(1, canvas.clientHeight >> 1);
        if (canvas.width !== W || canvas.height !== H) {
            canvas.width = W;
            canvas.height = H;
        }
        const model = this.#model, tex = this.#image;
        if (model === null || tex === null || canvas.hidden)
            return;
        // the boxes' bounds: their middle in the view's middle, all of them in about 80% of it
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (const b of model)
            for (let k = 0; k < 3; k++) {
                lo[k] = Math.min(lo[k], b.from[k]);
                hi[k] = Math.max(hi[k], b.from[k] + b.size[k]);
            }
        const c = lo.map((v, k) => (v + hi[k]) / 2);
        const scale = this.#zoom * 0.8 * Math.min(W, H) / Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
        // towards the camera (yaw 0: from the right, +x), the screen's right and up (the model's z up)
        const cp = Math.cos(this.#pitch), sp = Math.sin(this.#pitch), cy = Math.cos(this.#yaw), sy = Math.sin(this.#yaw);
        const cam = [cp * cy, cp * sy, sp], d = cam.map(v => -v), R = [-sy, cy, 0];
        const U = [R[1] * d[2] - R[2] * d[1], R[2] * d[0] - R[0] * d[2], R[0] * d[1] - R[1] * d[0]];
        // per box: its bounds, its faces' rectangles in the texture
        const boxes = model.map(b => ({ b, lo: b.from, hi: b.from.map((v, k) => v + b.size[k]), faces: boxFaces(textureSize(b)) }));
        const out = new ImageData(W, H), o = out.data, t = tex.data, TW = tex.width;
        const p = [0, 0, 0];
        for (let py = 0; py < H; py++)
            for (let px = 0; px < W; px++) {
                const sx = (px + 0.5 - W / 2) / scale, sz = -(py + 0.5 - H / 2) / scale;
                for (let k = 0; k < 3; k++)
                    p[k] = c[k] + sx * R[k] + sz * U[k] + cam[k] * 1000;
                // the nearest box face it enters whose texel isn't transparent
                let best = Infinity, colour = -1, shade = 0;
                for (const { b, lo, hi, faces } of boxes) {
                    let near = -Infinity, far = Infinity, axis = -1;
                    for (let k = 0; k < 3; k++) {
                        if (Math.abs(d[k]) < 1e-9) {
                            if (p[k] < lo[k] || p[k] > hi[k])
                                near = Infinity;
                            continue;
                        }
                        const t1 = (lo[k] - p[k]) / d[k], t2 = (hi[k] - p[k]) / d[k];
                        if (Math.min(t1, t2) > near) {
                            near = Math.min(t1, t2);
                            axis = k;
                        }
                        far = Math.min(far, Math.max(t1, t2));
                    }
                    if (axis < 0 || near > far || near >= best)
                        continue;
                    // the face entered (its normal against the ray), the point on it in the unit cube
                    const positive = d[axis] < 0;
                    const face = axis === 2 ? (positive ? 0 : 1) : axis === 0 ? (positive ? 2 : 4) : (positive ? 3 : 5);
                    const q = [0, 1, 2].map(k => Math.min(1, Math.max(0, (p[k] + d[k] * near - lo[k]) / (hi[k] - lo[k]))));
                    // s to the right, t down, as entity.vert lays the faces out
                    const [s, tt] = face === 0 || face === 1 ? [q[0], q[1]] : face === 2 ? [q[1], 1 - q[2]]
                        : face === 3 ? [1 - q[0], 1 - q[2]] : face === 4 ? [1 - q[1], 1 - q[2]] : [q[0], 1 - q[2]];
                    const [u, v, fw, fh] = faces[face];
                    const tx = b.uv[0] + u + Math.min(fw - 1, Math.floor(s * fw)), ty = b.uv[1] + v + Math.min(fh - 1, Math.floor(tt * fh));
                    const i = (ty * TW + tx) * 4;
                    if (tx < 0 || ty < 0 || tx >= TW || ty >= tex.height || t[i + 3] < 128)
                        continue;
                    best = near;
                    colour = i;
                    shade = SHADE[face];
                }
                if (colour >= 0) {
                    const j = (py * W + px) * 4;
                    o[j] = t[colour] * shade;
                    o[j + 1] = t[colour + 1] * shade;
                    o[j + 2] = t[colour + 2] * shade;
                    o[j + 3] = 255;
                }
            }
        canvas.getContext("2d").putImageData(out, 0, 0);
    }
}
